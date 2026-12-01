'use strict';
const {setTimeout:delay}=require('node:timers/promises');
const POLL_MS=15000,STALL_MS=600000,VIDEO_STALL_MS=180000,REFRESH_GRACE_MS=120000;
// Poll only local projections. A fresh timestamp, socket heartbeat or repeated
// log line is not task progress and must not hide a frozen worker.
function fingerprint(run,progress){
 const q=progress?.queue||{},v=progress?.video||{};
 return JSON.stringify([run.active_index,run.task_index,run.task_done,run.task_total,
  q.task_done,q.task_total,q.course_done,q.course_total,q.restore_ready,
  v.active,v.queue_index,v.chapter_id,v.task_index,v.current_seconds]);
}
function executionEvidence(run,progress){
 const q=progress?.queue||{},v=progress?.video||{};
 return {position:[run?.active_index,run?.task_index],done:[run?.task_done,q.task_done,q.course_done],
  videoKey:v.active&&v.chapter_id?JSON.stringify([v.queue_index,v.chapter_id,v.task_index]):null,videoSeconds:v.current_seconds};
}
function advanced(before,after){
 const positioned=value=>value.position.every(n=>Number.isInteger(n)&&n>=0);
 if(positioned(before)&&positioned(after)&&(after.position[0]>before.position[0]
     ||after.position[0]===before.position[0]&&after.position[1]>before.position[1]))return true;
 if(after.done.some((value,index)=>Number.isFinite(value)&&Number.isFinite(before.done[index])&&value>before.done[index]))return true;
 if(after.videoKey&&before.videoKey&&after.videoKey!==before.videoKey)return true;
 return !!after.videoKey&&Number.isFinite(after.videoSeconds)&&after.videoSeconds>(Number.isFinite(before.videoSeconds)?before.videoSeconds:0);
}
class TaskWatchdog{
 constructor(controller,{now=Date.now,sleep=ms=>delay(ms,undefined,{ref:false}),setTimer=setInterval,clearTimer=clearInterval}={}){
  this.controller=controller;this.now=now;this.sleep=sleep;this.clearTimer=clearTimer;
  this.states=new Map();this.epochs=new Map();this.recoveries=new Map();this.unresolved=new Map();
  this.timer=setTimer(()=>{void this.tick();},POLL_MS);this.timer?.unref?.();
 }
 state(r){let s=this.states.get(r.uid);if(!s||s.runtime!==r){s={runtime:r,changedAt:this.now(),signature:null,active:false,held:false,refreshedAt:null,pending:false,eventKeys:new Set(),answerProgress:new Map(),answerHighWater:new Map(),progress:null,wait:null};this.states.set(r.uid,s);}return s;}
 cancel(uid){
  const epoch=(this.epochs.get(uid)||0)+1;this.epochs.set(uid,epoch);
  const owner=this.recoveries.get(uid);if(owner){owner.cancelEpoch=epoch;const abort=owner.startCancellation;if(abort&&this.controller.startCancellations?.get(uid)===abort)abort.abort(Error('看门狗恢复已取消'));}
  const s=this.states.get(uid);if(s){s.held=true;s.active=false;s.refreshedAt=null;s.wait=null;}
 }
 arm(uid,{preserveBudget=false}={}){this.cancel(uid);this.epochs.set(uid,(this.epochs.get(uid)||0)+1);if(!preserveBudget)this.unresolved.delete(uid);const s=this.states.get(uid);if(s){s.held=false;s.active=false;s.changedAt=this.now();s.refreshedAt=null;s.eventKeys.clear();}}
 progress(s){s.changedAt=this.now();s.refreshedAt=null;}
 observe(r,event){
  const s=this.state(r),p=event.payload||{};
  if(['integration.recovery-cancel','integration.risk-blocked','integration.session-displaced'].includes(event.type)){this.cancel(r.uid);return;}
  if(event.type==='run.state'){
   if(p.running&&!p.paused&&!p.stopping){s.active=true;s.wasStopped=false;}
   else{s.wasStopped=true;if(!this.recoveries.has(r.uid)){s.active=false;this.progress(s);}}
  }
  if(event.type==='run.done'&&!this.recoveries.has(r.uid)){s.active=false;s.wasStopped=true;s.refreshedAt=null;}
  if(event.type==='task.event'&&['manual','blocked','waiting_verification'].includes(p.status)){this.cancel(r.uid);return;}
  if(event.type==='integration.task-wait'){
   if(s.held||!s.active||typeof p.batch_id!=='string'||!p.batch_id||p.batch_id.length>128
       ||!Number.isInteger(p.seconds)||p.seconds<0||p.seconds>9999)return;
   if(Number.isInteger(p.queue_index)&&Number.isInteger(s.run?.active_index)&&p.queue_index!==s.run.active_index)return;
   const key=JSON.stringify([p.batch_id,p.queue_index]);
   if(p.seconds===0){if(s.wait?.key===key){s.wait=null;this.progress(s);}return;}
   // Repeated notifications cannot move the deadline of an existing wait.
   if(s.wait?.key===key)return;
   s.wait={key,until:this.now()+p.seconds*1000};this.progress(s);return;
  }
  if(event.type==='integration.answer-progress'){
   if(s.held||!s.active||typeof p.batch_id!=='string'||!p.batch_id||p.batch_id.length>128
       ||!Number.isInteger(p.completed)||p.completed<=0||!Number.isInteger(p.total)||p.completed>p.total)return;
   if(Number.isInteger(p.queue_index)&&Number.isInteger(s.run?.active_index)&&p.queue_index!==s.run.active_index)return;
   if(Number.isInteger(p.task_index)&&Number.isInteger(s.run?.task_index)&&p.task_index!==s.run.task_index)return;
   if(p.completed<=(s.answerProgress.get(p.batch_id)||0))return;
   s.answerProgress.set(p.batch_id,p.completed);if(s.answerProgress.size>128)s.answerProgress.delete(s.answerProgress.keys().next().value);
   // A process restart creates a new random batch id. Repeating question 1
   // must not exceed the old task's completed-question high-water mark.
   const answerKey=JSON.stringify([p.queue_index??s.run?.active_index,p.chapter_id||'',p.task_index??null]);
   s.answerHighWater.set(answerKey,Math.max(s.answerHighWater.get(answerKey)||0,p.completed));
   if(s.answerHighWater.size>128)s.answerHighWater.delete(s.answerHighWater.keys().next().value);
   const unresolved=this.unresolved.get(r.uid);if(unresolved&&p.completed>(unresolved.answers.get(answerKey)||0))this.unresolved.delete(r.uid);
   this.progress(s);return;
  }
  let key;
  if(event.type==='task.event'&&Number.isInteger(p.index))key=JSON.stringify([event.type,p.queue_index,p.chapter_id,p.index,p.status]);
  if(event.type==='queue.item'&&Number.isInteger(p.index))key=JSON.stringify([event.type,p.index,p.item?.status??p.status,p.item?.current_chapter??p.current_chapter]);
  // Messages and heartbeat timestamps can change forever without executing a
  // single task. Repeated status cycles also count at most once between real
  // projection changes.
  if(key&&!s.eventKeys.has(key)){s.eventKeys.add(key);if(s.eventKeys.size>4000)s.eventKeys.delete(s.eventKeys.values().next().value);this.progress(s);}
 }
 eligible(r){return !!r&&this.controller.runtimes.get(r.uid)===r&&r.enhanced!==false&&r.loggedIn&&r.state==='running'&&!r.stopping&&!r.exited&&!r.identityChanged&&!r.sessionDisplaced&&!this.controller.automaticRelogin.jobs.has(r.uid);}
 async read(r){
  const values=await Promise.allSettled([this.controller.request(r,'GET','/api/run',undefined,8000),this.controller.request(r,'GET','/api/integration/monitor-progress',undefined,8000)]);
  return {run:values[0].status==='fulfilled'?values[0].value:null,progress:values[1].status==='fulfilled'?values[1].value:null};
 }
 applyRead(s,{run,progress}){
  if(!run&&s.active)run=s.run;
  if(run){
   if(typeof run.running!=='boolean')return false;
   if(!run.running||run.paused||run.stopping){s.active=false;this.progress(s);return false;}
   s.run=run;
   if(progress?.queue&&progress?.video)s.progress=progress;
   const unresolved=this.unresolved.get(s.runtime.uid);if(unresolved&&advanced(unresolved.evidence,executionEvidence(run,s.progress)))this.unresolved.delete(s.runtime.uid);
   const signature=fingerprint(run,s.progress);
   if(!s.active||signature!==s.signature){s.signature=signature;this.progress(s);s.eventKeys.clear();}
   s.active=true;s.video=s.progress?.video?.active===true;
  }
  return s.active;
 }
 async tick(){
  await Promise.allSettled([...this.controller.runtimes.values()].map(r=>this.inspect(r)));
  for(const [uid,s]of this.states)if(this.controller.runtimes.get(uid)!==s.runtime&&!this.recoveries.has(uid))this.states.delete(uid);
 }
 async inspect(r){
  const s=this.state(r),epoch=this.epochs.get(r.uid)||0;if(s.pending||s.held||this.recoveries.has(r.uid)||!this.eligible(r))return;
  s.pending=true;
  try{
   const reading=await this.read(r);
   if(!this.eligible(r)||s.held||(this.epochs.get(r.uid)||0)!==epoch)return;
   if(!this.applyRead(s,reading))return;
   if(s.wait){
    if(this.now()<s.wait.until)return;
    if(!s.wait.expired){s.changedAt=Math.max(s.changedAt,s.wait.until);s.refreshedAt=null;s.wait.expired=true;}
   }
   if(!s.active||this.now()-s.changedAt<(s.video?VIDEO_STALL_MS:STALL_MS))return;
   if(this.unresolved.has(r.uid)){
    s.held=true;this.controller.appendLog(r.uid,'ERROR','此任务重启后仍无实际执行进展，已暂停自动恢复，避免反复登录；请检查任务后手动继续。');return;
   }
   if(s.refreshedAt===null){
    s.refreshedAt=this.now();
    this.controller.appendLog(r.uid,'WARN','任务持续无进展，正在刷新本地任务状态和控制页面；两分钟后仍无进展将重启此账号。');
    // Refresh the observer first; never append a course or restart a task on
    // an uncertain response. The backend worker remains the sole executor.
    r.socket?.close();
    try{await this.controller.onRefreshHtml?.({uid:r.uid});}catch{}
    return;
   }
   if(this.now()-s.refreshedAt<REFRESH_GRACE_MS)return;
   await this.restart(r,s);
  }finally{s.pending=false;}
 }
 async restart(r,s){
  const uid=r.uid,epoch=this.epochs.get(uid)||0,owner={};
  const current=()=>this.recoveries.get(uid)===owner&&(this.epochs.get(uid)||0)===epoch;
  if(!this.eligible(r)||s.held||this.recoveries.has(uid))return;
  this.recoveries.set(uid,owner);
  try{
   let remaining=this.controller.automaticRelogin.remaining(uid);
   if(remaining)this.controller.appendLog(uid,'WARN','看门狗等待两分钟重新登录冷却结束。');
   while(remaining&&current()&&this.eligible(r)&&!s.held){await this.sleep(remaining);remaining=this.controller.automaticRelogin.remaining(uid);}
   if(!current()||!this.eligible(r)||s.held)return;
   const reading=await this.read(r);
   if(!current()||!this.eligible(r)||s.held||!this.applyRead(s,reading)
       ||s.refreshedAt===null||this.now()-s.refreshedAt<REFRESH_GRACE_MS)return;
   // Reserve via the very same persistent limiter used by risk recovery.
   // Manual stop invalidates this owner even while the process is exiting.
   this.controller.automaticRelogin.reserve(uid);
   this.unresolved.set(uid,{evidence:executionEvidence(s.run,s.progress),answers:new Map(s.answerHighWater)});
   this.controller.appendLog(uid,'WARN','刷新后任务仍无进展，正在重启此账号；保留队列及已确认进度。');
   await this.controller.stopRuntime(uid);
   if(!current())return;
   const starting=this.controller.start({uid});
   owner.startCancellation=this.controller.startCancellations?.get(uid);
   await starting;
   owner.startCancellation=null;
   if(!current())return;
   const next=this.controller.runtimes.get(uid);
   const valid=()=>current()&&this.eligible(next)&&this.controller.runtimes.get(uid)===next;
   const deadline=this.now()+180000;let restored;
   while(valid()){
    const progress=await this.controller.request(next,'GET','/api/integration/monitor-progress');
    if(!valid())return;
    if(progress?.queue?.restore_ready===true){restored=progress.queue;break;}
    if(this.now()>=deadline)throw Error('restore_timeout');
    await this.sleep(1000);
   }
   if(!valid())return;
   if(restored?.task_counts_complete===true&&Number.isFinite(restored.task_total)
       &&Number.isFinite(restored.task_done)&&restored.task_done>=restored.task_total){
    this.controller.appendLog(uid,'INFO','原队列已无待执行任务，无需重新启动。');return;
   }
   const run=await this.controller.request(next,'GET','/api/run');
   if(!valid()||run?.running||run?.paused||run?.stopping)return;
   if(run?.running!==false)throw Error('invalid_run_state');
   const options=await this.controller.request(next,'GET','/api/integration/run-options');
   if(!valid())return;
   // Recovery must never replay confirmed tasks even if a previous manual run
   // deliberately ignored progress. This does not overwrite the saved option.
   owner.startedRuntime=next;
   await this.controller.request(next,'POST','/api/run/start',{...options,ignore_progress:false},30000);
   if(!valid())return;
   const resumed=await this.controller.request(next,'GET','/api/run');
   if(!valid())return;
   if(resumed?.running!==true||resumed.paused||resumed.stopping)throw Error('resume_unconfirmed');
   const resumedState=this.state(next);resumedState.held=false;resumedState.active=false;this.progress(resumedState);
   this.controller.appendLog(uid,'INFO','看门狗已重启账号并继续原队列，已确认完成的进度继续跳过。');
  }catch{if(current()){const currentRuntime=this.controller.runtimes.get(uid);if(currentRuntime)this.state(currentRuntime).held=true;this.controller.appendLog(uid,'ERROR','看门狗恢复未能确认成功，已停止自动重复恢复；请查看账号任务状态。');}}
  finally{
   // A manual stop may reach the backend before an already-sent automatic
   // start. Reconcile that race after the start response, only for this exact
   // runtime and cancellation. A newer explicit start/resume supersedes it.
   if(owner.cancelEpoch===(this.epochs.get(uid)||0)&&owner.startedRuntime
       &&this.controller.runtimes.get(uid)===owner.startedRuntime&&!owner.startedRuntime.stopping){
    try{await this.controller.request(owner.startedRuntime,'POST','/api/run/stop',undefined,30000);}catch{}
   }
   if(this.recoveries.get(uid)===owner)this.recoveries.delete(uid);
  }
 }
 dispose(){this.clearTimer(this.timer);for(const uid of new Set([...this.states.keys(),...this.recoveries.keys()]))this.cancel(uid);this.states.clear();}
}
module.exports={TaskWatchdog,fingerprint,POLL_MS,STALL_MS,VIDEO_STALL_MS,REFRESH_GRACE_MS};
