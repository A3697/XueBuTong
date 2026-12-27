'use strict';
const {randomUUID}=require('node:crypto');
const {setTimeout:sleep}=require('node:timers/promises');
const {uidOf}=require('./controller.cjs');
const {runState}=require('./star-monitor.cjs');
const nameKey=value=>typeof value==='string'?value.normalize('NFC').trim().replace(/\s+/gu,' '):'';
const key=course=>String(course.course_id)+':'+String(course.clazz_id);
function courseRows(value){
 if(!Array.isArray(value)||value.some(c=>!c||!nameKey(c.name)||!/^\d{1,32}$/.test(c.course_id)||!/^\d{1,32}$/.test(c.clazz_id)))throw Error('未取得完整课程列表，请重试。');
 return [...new Map(value.map(c=>[key(c),{course_id:String(c.course_id),clazz_id:String(c.clazz_id),name:nameKey(c.name)}])).values()];
}
function commonNames(rows){
 if(!rows.length)return [];
 const sets=rows.map(courses=>new Set(courses.map(c=>c.name)));
 return [...sets[0]].filter(name=>sets.every(set=>set.has(name))).sort((a,b)=>a.localeCompare(b,'zh-CN'));
}
const queueRows=value=>{
 const rows=Array.isArray(value)?value:value?.items;
 if(!Array.isArray(rows))throw Error('队列读取失败，未继续添加。');
 return rows;
};
async function readRun(request){
 const run=await request('GET','/api/run');
 if(typeof run?.running!=='boolean')throw Error('任务状态读取失败。');
 return run;
}
function currentRun(raw){
 const run=runState(raw);
 return run.stopping?'stopping':run.paused?'paused':run.running?'running':'idle';
}
const addedKey=({course_id,clazz_id})=>({course_id,clazz_id});
const isTask=q=>!q.pending_removal&&(q.mode||'task')==='task'&&String(q.chapter_id??0)==='0';
// Flat queues report zero chapters even when task points are still pending.
const terminal=q=>q.course_ended===true||['done','course_ended'].includes(q.status)||
 q.status==='ready'&&q.todo_chapters===0&&!(q.lazy===false&&q.task_count>0);
const runResult=(runStatus,issue='')=>({runStatus,issue,started:['started','running','queued'].includes(runStatus)});
class StarCourseBatch {
 constructor({controller,modes,getPreferences,delay=sleep,clock=Date.now}){Object.assign(this,{controller,modes,getPreferences,delay,clock});this.session=null;}
 begin({uids}){
  if(this.session)throw Error('请先完成或关闭当前批量添加窗口。');
  if(!Array.isArray(uids)||!uids.length||uids.length>200||new Set(uids).size!==uids.length)throw Error('请选择 1～200 个账号。');
  const rows=new Map();
  for(const uid of uids){uidOf(uid);if(!Object.hasOwn(this.controller.data.profiles,uid)||!this.controller.getSettings({uid}).starEligible)throw Error('所选账号的学习通登录配置不完整。');rows.set(uid,{revision:this.controller.base(uid).revision});}
  this.session={id:randomUUID(),rows,closed:false};return {id:this.session.id};
 }
 get(id){const s=this.session;if(!s||s.id!==id||s.closed)throw Error('批量操作已结束，请重新扫描。');return s;}
 check(s,uid,row){
  if(s.closed||this.session!==s)throw Error('批量操作已取消。');
  if(!Object.hasOwn(this.controller.data.profiles,uid)||this.controller.base(uid).revision!==row.revision)throw Error('账号配置已更改，请重新扫描。');
  if(row.runtime&&(this.controller.runtimes.get(uid)!==row.runtime||!row.runtime.loggedIn||row.runtime.stopping||row.runtime.exited||row.runtime.identityChanged))throw Error('账号会话已改变，请重新扫描。');
 }
 async operation(id,uid,work){
  const s=this.get(id),row=s.rows.get(uid);if(!row)throw Error('账号不在本次选择范围内。');
  if(row.pending)throw Error('此账号正在处理，请稍候。');
  this.check(s,uid,row);
  row.pending=Promise.resolve().then(()=>work(s,row));
  try{return await row.pending;}finally{row.pending=null;}
 }
 scan({id,uid}){return this.operation(id,uid,async(s,row)=>{
  if(row.courses)return {count:row.courses.length,common:this.common(s)};
  const current=this.controller.runtimes.get(uid);
  if(current){
   if(!current.loggedIn||current.stopping||current.exited||current.appliedRevision!==row.revision)throw Error('账号正在启动或有配置待重启，请处理后重新扫描。');
   row.runtime=current;
  }else{
   if(this.controller.pendingStarts.has(uid))throw Error('账号正在启动，请稍后重试。');
   row.owned=true;
   await this.modes.start({uid,catalogOnly:true});
   row.runtime=this.controller.runtimes.get(uid);
  }
  this.check(s,uid,row);
  const data=await this.controller.request(row.runtime,'GET','/api/batch-courses/names',undefined,30000);
  this.check(s,uid,row);row.courses=courseRows(data.courses);
  return {count:row.courses.length,common:this.common(s)};
 });}
 common(s){return [...s.rows.values()].every(row=>row.courses)?commonNames([...s.rows.values()].map(row=>row.courses)):null;}
 // One listener per runtime, independent of the selection dialog's lifetime.
 async follow(r,revision,intent,added,request) {
  const uid=r.uid,controller=this.controller;
  let job=r.batchContinuation;
  if(job&&!job.valid()){job.cancel();job=null;}
  if(job?.pending)await job.pending;
  job=r.batchContinuation;
  if(!job){
   job={items:new Map()};
   job.valid=()=>r.batchContinuation===job&&controller.runtimes.get(uid)===r&&r.loggedIn&&
    !r.exited&&!r.stopping&&!r.sessionDisplaced&&!r.identityChanged&&!r.abort?.signal.aborted&&
    (r.recoveryIntent||0)===intent&&Object.hasOwn(controller.data.profiles,uid)&&controller.base(uid).revision===revision;
   job.cancel=()=>{
    r.abort?.signal.removeEventListener('abort',job.cancel);
    if(r.batchContinuation===job){delete r.onBatchRunEvent;delete r.batchContinuation;}
   };
   job.flush=()=>job.pending??=this.continueAdded(r,job,request)
    .catch(async()=>{
     let state='unknown';
     if(job.valid())try{state=currentRun(await readRun(request));}catch{}
     return runResult(state,'未确认接续结果，请打开控制面板检查。');
    })
    .then(result=>{
     if(job.valid())controller.appendLog(uid,result.issue?'WARN':'INFO',
      '批量新增 '+job.items.size+' 门。'+(result.issue||(result.started?'已自动接续。':'没有仍需接续的新增任务。')));
     return result;
    }).finally(job.cancel);
   r.batchContinuation=job;
   r.abort?.signal.addEventListener('abort',job.cancel,{once:true});
   r.onBatchRunEvent=event=>{
    const run=event.type==='snapshot'?event.payload?.run:event.type==='run.state'?event.payload:null;
    if(!job.valid()||run?.stopping||run?.paused||['integration.recovery-cancel','integration.recovery-resume',
       'integration.risk-blocked','integration.session-displaced'].includes(event.type))return job.cancel();
    if(event.type==='run.done'||run?.running===false)return job.flush();
   };
  }
  for(const item of added)job.items.set(key(item),item);
  // A very short run may have ended between the original read and subscribing.
  const run=await readRun(request);
  if(job.pending)return job.pending;
  if(!job.valid()||run.stopping||run.paused){
   job.cancel();
   return runResult(currentRun(run),'已保留队列，任务状态有变，未自动接续。');
  }
  return run.running?runResult('queued'):job.flush();
 }
 async continueAdded(r,job,request){
  const until=this.clock()+90000;
  while(job.valid()){
   const raw=await readRun(request);
   if(raw.stopping||raw.paused||!job.valid())return runResult(currentRun(raw),'任务状态有变，未自动接续。');
   if(this.clock()>=until)return runResult(currentRun(raw),'队列仍在准备，请稍后打开控制面板继续。');
   if(!raw.running&&!r.monitor?.command){
    const queue=queueRows(await request('GET','/api/queue'));
    const selected=queue.filter(q=>isTask(q)&&job.items.has(key(q))&&!terminal(q));
    if(!selected.length)return runResult('finished');
    if(!queue.some(q=>!q.pending_removal&&q.status==='loading')&&job.valid()&&!r.monitor?.command){
     const response=await request('POST','/api/batch-courses/continue',{items:selected.map(addedKey)},30000);
     if(response.state==='started'){
      const state=currentRun(await readRun(request));
      if(state==='running')return runResult('started');
      const remaining=queueRows(await request('GET','/api/queue')).some(q=>isTask(q)&&job.items.has(key(q))&&!terminal(q));
      return remaining?runResult(state,'未确认自动接续，请打开控制面板检查。'):runResult('finished');
     }
     if(response.state==='empty')return runResult('idle','没有可接续的新增任务，请打开控制面板检查。');
     if(!['loading','busy'].includes(response.state))return runResult('idle','未自动接续，请打开控制面板检查。');
    }
   }
   await this.delay(500);
  }
  return runResult('unknown','任务状态有变，未自动接续。');
 }
 async startSelected(r,revision,intent,request,check,before,added){
  const uid=r.uid,run=await readRun(request);check();
  const state=currentRun(run);
  if(['stopping','paused'].includes(state)||['stopping','paused'].includes(before)){
   r.batchContinuation?.cancel();
   return runResult(state,'保留原暂停或停止操作，请按需从控制面板继续。');
  }
  if(before==='running'||state==='running'||r.batchContinuation){
   // If the run ended during the completion lookup there may be no new
   // courses at all. A normal start here would rerun the entire old queue.
   return added.length?this.follow(r,revision,intent,added,request):runResult(state);
  }
  if(r.catalogOnly){await request('POST','/api/batch-courses/activate');r.catalogOnly=false;}
  const until=this.clock()+90000;
  while(true){
   check();const queue=queueRows(await request('GET','/api/queue'));check();
   if(!queue.some(q=>!q.pending_removal&&q.status==='loading'))break;
   if(this.clock()>=until)return runResult('idle','课程仍在准备，请稍后打开控制面板继续。');
   await this.delay(500);
  }
  const options=r.enhanced===false?await this.controller.getNativeRunOptions(uid):await request('GET','/api/integration/run-options');
  const latest=await readRun(request);check();
  if(latest.running||r.monitor?.command)return runResult(currentRun(latest),'任务状态已变化，请打开控制面板检查。');
  r.startupSetup?.cancel();this.controller.armRecovery(uid);
  await request('POST','/api/run/start',{...options,ignore_progress:false},30000);
  const actual=currentRun(await readRun(request));
  if(actual==='running')return runResult('started');
  if(actual==='idle'&&added.length){
   const queue=queueRows(await request('GET','/api/queue'));
   if(added.every(item=>queue.some(q=>isTask(q)&&key(q)===key(item)&&terminal(q))))return runResult('finished');
  }
  return runResult(actual,'未确认启动，请打开控制面板检查。');
 }
 apply({id,uid,names}){return this.operation(id,uid,async(s,row)=>{
  const common=this.common(s);
  if(!common||!Array.isArray(names)||!names.length||names.some(n=>typeof n!=='string'||!common.includes(n))||new Set(names).size!==names.length)throw Error('请从全部所选账号的共有课程中选择。');
  const selection=JSON.stringify([...names].sort());
  if(s.selection&&s.selection!==selection)throw Error('本批次已开始添加，不能更改课程选择。');
  s.selection=selection;
  if(row.result)return row.result;
  const r=row.runtime,request=(method,url,body,timeout)=>this.controller.request(r,method,url,body,timeout);
  const intent=r.recoveryIntent||0;
  const check=()=>{this.check(s,uid,row);if((r.recoveryIntent||0)!==intent)throw Error('任务状态已被其他操作更改，已停止本次自动开始；已添加项目保留。');};
  const result={added:0,completed:0,existing:0,unknown:[],failed:[],uncertain:[],...runResult('none')};
  const added=[];
  const before=currentRun(await readRun(request));
  let queue=queueRows(await request('GET','/api/queue'));
  try{
   for(const course of row.courses.filter(c=>names.includes(c.name))){
    check();
    const existing=queue.find(q=>isTask(q)&&key(q)===key(course));
    if(existing&&terminal(existing)){result.completed++;continue;}
    let completion;
    try{completion=await request('GET','/api/batch-courses/completion?'+new URLSearchParams(addedKey(course)),undefined,30000);}
    catch{check();result.unknown.push(course.name);continue;}
    check();
    if(completion?.task?.known!==true||typeof completion.task.complete!=='boolean'){result.unknown.push(course.name);continue;}
    if(completion.task.complete){result.completed++;continue;}
    if(existing){result.existing++;continue;}
    const body={...addedKey(course),mode:'task'};
    // A lost reply is not proof of failure. Re-read the queue before counting
    // this addition, and never discard a backend that may have saved it.
    row.keep=true;
    try{
     let restored=false;
     if(r.enhanced!==false&&queue.some(q=>q.pending_removal&&key(q)===key(course)))restored=(await request('POST','/api/integration/queue/readd-removed',body,30000)).restored===true;
     check();if(!restored)await request('POST','/api/queue',body,30000);
    }catch(error){
     try{queue=queueRows(await request('GET','/api/queue'));}
     catch{result.uncertain.push(course.name);throw error;}
     if(!queue.some(q=>isTask(q)&&key(q)===key(course))){result.failed.push(course.name);continue;}
    }
    added.push(addedKey(course));result.added++;
    check();queue=queueRows(await request('GET','/api/queue'));
   }
   check();
   if(result.added||result.existing){
    row.keep=true;
    Object.assign(result,await this.startSelected(r,row.revision,intent,request,check,before,added));
   }
  }catch(error){
   if(!row.keep)throw error;
   let state='unknown';
   if(this.controller.runtimes.get(uid)===r&&!r.exited&&!r.stopping){
    try{state=currentRun(await readRun(request));}catch{}
   }
   Object.assign(result,runResult(state,'部分操作未完成，已添加的课程保留。请打开控制面板核对并按需继续。'));
  }
  row.result=result;
  this.controller.appendLog(uid,result.issue?'WARN':'INFO',`批量添加课程：新增 ${result.added}，已完成 ${result.completed}，已在队列 ${result.existing}，进度未确认 ${result.unknown.length}，添加失败 ${result.failed.length}，添加结果未确认 ${result.uncertain.length}。${result.issue}`);
  return result;
 });}
 async close({id}){
  const s=this.session;if(!s||s.id!==id)return {closed:true};s.closed=true;
  // Abort only discovery backends created by this dialog. Existing sessions and
  // accounts already committed by the user are never closed as modal cleanup.
  for(const [uid,row]of s.rows)if(row.owned&&!row.keep){
   const r=this.controller.runtimes.get(uid);
   if((r===row.runtime||!row.runtime&&r?.catalogOnly)&&r?.catalogOnly)await this.modes.stop({uid});
   else if(!row.runtime&&this.controller.pendingStarts.has(uid))await this.modes.stop({uid});
  }
  await Promise.allSettled([...s.rows.values()].map(row=>row.pending));
  if(this.session===s)this.session=null;
  return {closed:true};
 }
}
module.exports={StarCourseBatch,nameKey,courseRows,commonNames};
