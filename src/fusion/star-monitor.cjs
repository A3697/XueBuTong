'use strict';
const {uidOf}=require('./controller.cjs');
const queueItems=value=>Array.isArray(value)?value:Array.isArray(value?.items)?value.items:null;
const queueKey=item=>[item?.course_id??item?.course?.course_id,item?.clazz_id??item?.course?.clazz_id,item?.chapter_id||'0',item?.mode||'task'].join(':');
const transient=status=>['running','paused','stopping'].includes(status);
function activeChapter(s,index){
 for(const task of s.live.values())if(task.queue_index===index&&transient(task.status)&&task.chapter_id)return String(task.chapter_id);
 return String(s.queue[index]?.current_chapter||'');
}
function expireProgress(s){
 s.progressEpoch=(s.progressEpoch||0)+1;s.lastProgressRead=0;
}
// A local /queue read may be the first evidence of a chapter handoff when
// socket events were missed. Task counts and indices can be identical.
function reconcileChapter(s,index,previous,next){
 const chapter=String(next?.current_chapter||''),before=String(previous?.current_chapter||'');
 if(!previous||!chapter||chapter===before||queueKey(previous)!==queueKey(next))return;
 const detail=s.details.get(index);
 if(detail)detail.stale=true;
 for(const [key,task] of s.live){
  if(task.queue_index===index&&transient(task.status)&&task.chapter_id!=='homework'&&String(task.chapter_id)!==chapter)s.live.delete(key);
 }
 if(index===s.run.active_index)expireProgress(s);
}
// Keep only the observed task indices for each queued chapter. Never restore
// a deferred event, a media sample or the result of a previous attempt.
const chapterKey = (owner, chapter) => JSON.stringify([owner, chapter]);
function chapterPosition(s, owner, chapter, item) {
  const history = s.chapterHistory ??= new Map();
  const key = chapterKey(owner, chapter);
  const saved = history.get(key) || { owner, chapter, retired:new Set() };
  // Media reports lack a class ID. Keep this address separate from the
  // exact class key used for results, queue selection and task events.
  saved.mediaAddress = JSON.stringify([item.course_id ?? item.course?.course_id, item.mode || 'task', chapter]);
  history.delete(key);
  history.set(key, saved);
  if (history.size > 256) history.delete(history.keys().next().value);
  return saved;
}
function pruneChapterHistory(s, items) {
  if (!s.chapterHistory?.size && !s.earlyVideos?.length) return;
  const owners = new Set(items.filter(item => item && !item.pending_removal).map(queueKey));
  for (const [key, entry] of s.chapterHistory || []) {
    if (owners.has(entry.owner)) continue;
    // A later enqueue can reuse the same task addresses. Retain only
    // indices that need confirmation, never results or deferred events.
    const removed = s.removedTasks ??= new Map();
    const indices = removed.get(key) || new Set();
    for (const index of entry.retired) indices.add(index);
    if (entry.current !== undefined) indices.add(entry.current);
    while (indices.size > 4000) indices.delete(indices.values().next().value);
    removed.delete(key);
    removed.set(key, indices);
    if (removed.size > 256) removed.delete(removed.keys().next().value);
    const displaced = s.removedMedia ??= new Map();
    displaced.delete(entry.mediaAddress);
    displaced.set(entry.mediaAddress, indices);
    if (displaced.size > 256) displaced.delete(displaced.keys().next().value);
    s.chapterHistory.delete(key);
  }
  if (s.position && !owners.has(s.position.owner)) {
    s.position = null;
    s.completedVideo = undefined;
    s.deferredTask = s.currentVideo = s.playingVideoTask = undefined;
  }
  if (s.earlyVideos?.length) s.earlyVideos = s.earlyVideos.filter(({owner,video}) => {
    const item = items[video.queue_index];
    return item && !item.pending_removal && queueKey(item) === owner &&
      String(item.current_chapter) === String(video.chapter_id);
  });
}
// An early event may be genuine. Hold a conflicting reused address only
// after a new run or when the runner's current row is also active.
function fromRemovedQueue(s, position, chapter, index) {
  if (!position || position.current === undefined ||
      (chapter === position.chapter && index === position.current) ||
      !s.removedTasks?.get(chapterKey(position.owner, chapter))?.has(index)) return false;
  const key = s.run.active_index + ":" + position.chapter + ":" + position.current;
  return position.restarted || s.live.get(key)?.status === "running";
}
function replaceQueue(s,items){
 const previous=s.queue;
 const moved=s.live.size&&previous.some((item,i)=>queueKey(item)!==queueKey(items[i]));
 const positions=moved?new Map(items.map((item,i)=>[queueKey(item),i])):null;
 previous.forEach((item,i)=>{
  const next=items[moved?positions.get(queueKey(item)):i];
  if(item?.current_chapter!==next?.current_chapter)reconcileChapter(s,i,item,next);
 });
 s.queue=items;
 pruneChapterHistory(s,items);
 if(s.lastActiveKey&&!items.some(item=>item&&!item.pending_removal&&queueKey(item)===s.lastActiveKey))s.lastActiveKey=undefined;
 if(!moved)return;
 const live=new Map();
 for(const task of s.live.values()){
  const index=positions.get(queueKey(previous[task.queue_index]));
  if(index!==undefined&&!items[index].pending_removal)live.set(index+':'+String(task.chapter_id||'')+':'+task.index,{...task,queue_index:index});
 }
 s.live=live;
}
// The upstream stop-request flag can remain true after its worker has exited.
const runState=value=>value?.running===false?{...value,paused:false,stopping:false}:value||{};
// Only retire tasks we have actually seen the worker leave. A video
// report may also arrive ahead of its task event and runner snapshot.
function sameChapter(s,owner,chapter){
 return s.run.running&&owner===s.run.active_index&&chapter&&chapter!=='homework'&&
  String(chapter)===String(s.runChapter)&&s.queue[owner]&&queueKey(s.queue[owner])===s.runKey;
}
function retiredVideo(s,video){
 const pos=s.position,chapter=String(video?.chapter_id||'');
 if(!pos||!chapter||!sameChapter(s,video.queue_index,pos.chapter))return false;
 if(fromRemovedQueue(s,pos,chapter,video.task_index))return true;
 // A different class can reuse the same queue slot and task addresses.
 // Keep the confirmed row's sample until a real task/runner change.
 if(chapter===pos.chapter&&pos.current!==undefined&&video.task_index!==pos.current&&
    s.removedMedia?.get(pos.mediaAddress)?.has(video.task_index)&&
    (s.currentVideo?.task_index===pos.current||s.live.get(video.queue_index+':'+chapter+':'+pos.current)?.status==='running'))return true;
 return chapter===pos.chapter?pos.retired.has(video.task_index):s.chapterHistory.has(chapterKey(pos.owner,chapter));
}
function noteTask(s,index,runner=false){
 const pos=s.position;
 if(!pos||!Number.isInteger(index)||index<0)return;
 if(runner)s.removedTasks?.get(chapterKey(pos.owner,pos.chapter))?.delete(index);
 if(index===pos.current)return;
 const pending=s.deferredTask;
 s.deferredTask=null;
 if(runner&&pending?.event.index===index){
  const {key,event,before}=pending;
  if(sameChapter(s,event.queue_index,event.chapter_id)&&s.live.get(key)===before&&
     (!event.name||event.name===s.run.task_name))s.live.set(key,event);
 }
 if(pos.current!==undefined)pos.retired.add(pos.current);
 pos.retired.delete(index); // A runner snapshot can confirm a retry.
 if(pos.retired.size>4000)pos.retired.delete(pos.retired.values().next().value);
 pos.resumed=false;
 if(s.currentVideo?.task_index!==index)s.currentVideo=undefined;
 pos.current=index;
}
// A runner update may be the only event delivered between two tasks. Retire
// just the previous runner's marker; an early event for the next task wins.
function replaceRun(s,next){
 const previous=s.run,index=previous.active_index,previousChapter=s.runChapter;
 const active=s.queue[next.active_index],chapterNow=active?.current_chapter,course=queueKey(active);
 const changed=!previous.running||!next.running||s.runKey!==course||previousChapter!==chapterNow;
 if(changed){s.playingVideoTask=undefined;s.currentVideo=undefined;s.deferredTask=null;}
 const currentId=String(chapterNow||'');
 const switched=s.position?.owner!==course||s.position.chapter!==currentId;
 if(next.running&&active&&!active.pending_removal&&currentId&&currentId!=='homework'&&switched){
  s.position=chapterPosition(s,course,currentId,active);
  s.position.resumed=false;
  s.position.restarted=false;
 }
 if(next.running&&Number.isInteger(next.active_index)&&active&&!active.pending_removal)s.lastActiveKey=course;
 if(previous.running===false&&next.running){
  // Keep the final checkpoint historical until this run sends its own report.
  s.beforeRunVideo=s.progress?.video;
  s.beforeRunReceipt=terminalVideo(s,s.beforeRunVideo);
  // Keep retired positions across a restart. When resuming in place, a
  // later task may start again before its runner update, even after a retry.
  if(s.position){
   s.position.restarted=true;
   s.position.resumed=!switched&&next.task_index===s.position.current;
  }
  // Preserve a confirmed retry, never a missing end event from another task.
  const key=next.active_index+':'+chapterNow+':'+next.task_index,prior=s.live.get(key);
  discardActive(s,prior&&(!prior.name||prior.name===next.task_name)?key:undefined);
 }
 s.run=next;s.runKey=course;s.runChapter=chapterNow;
 if(next.running&&currentId&&currentId!=='homework'&&(switched||changed||next.task_index!==previous.task_index))noteTask(s,next.task_index,true);
 // A report for the new chapter/run may beat its runner snapshot. Adopt
 // only a fresh, exact match; a repeated pre-stop checkpoint stays history.
 // Re-reading the unchanged runner is not a handoff. In particular, an
 // old report for that runner must not replace the next task's first sample.
 const handoff=changed||index!==next.active_index||previous.task_index!==next.task_index||
  previous.task_name!==next.task_name;
 if(handoff&&next.running)s.completedVideo=undefined;
 if(s.earlyVideos?.length&&next.running&&handoff){
  const match=s.earlyVideos.find(({owner,video})=>
   owner===course&&video.queue_index===next.active_index&&String(video.chapter_id)===currentId&&
   video.task_index===next.task_index&&video.name===next.task_name);
  if(match){
   s.currentVideo=match.video;
   s.beforeRunVideo=undefined;
   s.playingVideoTask=videoTask(s,match.video);
  }
  s.earlyVideos=null;
 }else if(previous.running&&!next.running)s.earlyVideos=null;
 if(!previous.running||!next.running||index!==next.active_index||!s.live.size)return;
 const reset=next.task_index===-1&&next.task_total===0&&!next.task_name&&!next.paused&&!next.stopping;
 if(!previous.task_name||(!reset&&(!next.task_name||!Number.isInteger(next.task_index)||next.task_index<0)))return;
 if(previous.task_index===next.task_index&&previous.task_name===next.task_name)return;
 const item=s.queue[index],detail=s.details.get(index);
 const chapter=item?.mode==='homework'?'homework':previousChapter||item?.current_chapter||detail?.value?.currentChapter;
 if(!chapter)return;
 const key=index+':'+chapter+':'+previous.task_index,task=s.live.get(key);
 if(!task||!transient(task.status)||task.name&&task.name!==previous.task_name)return;
 s.live.delete(key);
 if(detail)detail.stale=true;
 expireProgress(s);
}
// The worker is sequential. Re-read local results only when a missing terminal
// event left another task active. Never infer its result from the handoff.
function discardActive(s,keep){
 for(const [key,task] of s.live){
  if(key===keep||!transient(task.status))continue;
  s.live.delete(key);
  const detail=s.details.get(task.queue_index);
  if(detail)detail.stale=true;
 }
}
// The video executor can finish before the task result arrives. Keep the
// exact observed event, since a retry can reuse every task identifier.
function videoTask(s,video){
 if(!video||video.media_kind&&video.media_kind!=='video'||!video.name||video.name!==s.run.task_name||
    !Number.isInteger(video.task_index)||video.task_index<0||video.task_index!==s.run.task_index||
    !sameChapter(s,video.queue_index,video.chapter_id)||
    String(s.queue[video.queue_index].current_chapter)!==String(video.chapter_id))return;
 const task=s.live.get(video.queue_index+':'+video.chapter_id+':'+video.task_index);
 if(task?.status==='running'&&(!task.name||task.name===video.name))return task;
}
// A terminal task does not imply 100% playback. Prefer the matching media
// receipt if one was actually observed, otherwise preserve the last seconds.
function terminalVideo(s,video){
 if(!video?.active)return;
 const task=s.live.get(video.queue_index+':'+video.chapter_id+':'+video.task_index);
 if(!task||!['ok','done','server_done','local_done','failed','cancelled','stopped','skipped'].includes(task.status)||
    (task.name&&task.name!==video.name))return;
 const end=s.completedVideo;
 const exact=end&&end.queue_index===video.queue_index&&String(end.chapter_id)===String(video.chapter_id)&&
  end.task_index===video.task_index&&end.name===video.name&&(end.media_kind||'video')===(video.media_kind||'video');
 return exact?end:{...video,active:false};
}
function otherCourse(s,video){
 const owner=s.run.active_index,index=video?.queue_index;
 return Number.isInteger(owner)&&owner>=0&&Number.isInteger(index)&&index>=0&&index!==owner;
}
// Several reports may precede the same runner update. Keep a bounded set of
// distinct candidates until the next handoff, and invalidate terminal ones.
function rememberEarlyVideo(s,video,item,fresh,retired){
 if(!video){s.earlyVideos=null;return;}
 const entries=s.earlyVideos||[];
 const rest=entries.filter(({video:v})=>v.queue_index!==video.queue_index||
  String(v.chapter_id)!==String(video.chapter_id)||v.task_index!==video.task_index);
 if((fresh||rest.length!==entries.length)&&video.active===true&&video.completed===false&&
    video.name&&Number.isInteger(video.task_index)&&video.task_index>=0&&
    item&&!item.pending_removal&&String(item.current_chapter)===String(video.chapter_id)&&
    (retired||video.task_index!==s.run.task_index||!sameChapter(s,video.queue_index,video.chapter_id))){
  rest.unshift({owner:queueKey(item),video});
  if(rest.length>4)rest.pop();
 }
 s.earlyVideos=rest.length?rest:null;
}
// HTTP snapshots and socket events share the backend's per-runtime sequence.
// Seconds and totals may legitimately decrease on a new video or queue change.
function acceptProgress(s,next,before){
 if(!next||typeof next!=='object')return false;
 const current=s.progress?.revision;
 if(Number.isSafeInteger(next.revision)){
  if(Number.isSafeInteger(current)&&next.revision<=current)return false;
 }else if(Number.isSafeInteger(current)||s.progress!==before)return false;
 // Queue revisions are authoritative even when they repeat an old video.
 // Preserve the current sample for display only, never the old queue totals.
 const video=next.video,item=s.queue[video?.queue_index],prior=s.progress?.video;
 // The progress revision also advances for queue-only changes.
 const fresh=video&&(!prior||['queue_index','chapter_id','task_index','name','current_seconds'].some(k=>video[k]!==prior[k]));
 const retired=retiredVideo(s,video);
 rememberEarlyVideo(s,video,item,fresh,retired);
 if(!retired&&!otherCourse(s,video)){
  const task=videoTask(s,video);
  if(video?.active===false&&video.completed===true&&sameChapter(s,video.queue_index,video.chapter_id)&&
     video.task_index===s.position?.current)s.completedVideo=video;
  if(video?.active===true&&video.completed===false)s.playingVideoTask=task;
  else if(video?.completed!==true||task!==s.playingVideoTask)s.playingVideoTask=undefined;
  s.currentVideo=video?.active&&video.completed!==true&&sameChapter(s,video.queue_index,video.chapter_id)?video:undefined;
 }
 s.progress=next;return true;
}
// A failed detail request is not evidence of an empty homework catalogue.
async function readHomework(request){
 try{
  const result=await request();
  if(Array.isArray(result?.tasks))return result;
 }catch{}
 return {tasks:[],homework_state:'failed',error:'读取作业列表失败，请刷新监控重试。'};
}
class StarMonitor {
 constructor(controller){this.controller=controller;controller.onMonitorEvent=(r,event)=>this.observe(r,event);}
 state(r){return r.monitor??={queue:[],run:{},live:new Map(),details:new Map(),revision:0,received:false,lastLocalRead:0,visit:{state:'idle'},pending:null};}
 observe(r,event){
  const s=this.state(r),p=event.payload||{};let changed=true;
  if(['waiting','starting'].includes(r.startupSetup?.state)&&
    (event.type==='integration.recovery-cancel'||event.type==='integration.risk-blocked'||
     r.startupSetup.state==='waiting'&&event.type==='run.state'&&(p.running||p.paused||p.stopping)))r.startupSetup.cancel();
  if(event.type==='snapshot'){
   discardActive(s);s.details.clear();
   const items=queueItems(p.queue);if(items!==null){replaceQueue(s,items);s.received=true;}else s.received=false;
   replaceRun(s,runState(p.run));
  }
  else if(event.type==='queue.changed'){const items=queueItems(p);if(items!==null)replaceQueue(s,items);else s.received=false;s.details.clear();}
  else if(event.type==='queue.item'){if(Number.isInteger(p.index)){
   const previous=s.queue[p.index],next={...previous,...(p.item||p)};s.queue[p.index]=next;
   reconcileChapter(s,p.index,previous,next);
   if(next.pending_removal||queueKey(previous)!==queueKey(next)||
      (s.earlyVideos?.length&&previous?.current_chapter!==next.current_chapter))pruneChapterHistory(s,s.queue);
   if(s.lastActiveKey===queueKey(previous)&&(next.pending_removal||queueKey(next)!==s.lastActiveKey))s.lastActiveKey=undefined;
   if(queueKey(previous)!==queueKey(next)){s.details.delete(p.index);for(const key of s.live.keys())if(key.startsWith(p.index+':'))s.live.delete(key);}
   else{
    const entry=s.details.get(p.index);if(entry)entry.stale=true;
    // The platform renumbers pending homework after submitted rows disappear.
    if(['waiting','loading'].includes(next.homework_state)){
     for(const key of s.live.keys())if(key.startsWith(p.index+':homework:'))s.live.delete(key);
    }
   }
  }}
  else if(event.type==='run.state')replaceRun(s,runState(p));
  else if(event.type==='run.done'){s.earlyVideos=null;s.run={...s.run,running:false,paused:false,stopping:false};}
  else if(event.type==='integration.progress'){
   changed=acceptProgress(s,p,s.progress);
   if(changed)s.lastProgressRead=Date.now();
  }
  else if(event.type==='task.event'){
   const other=s.run.running&&s.run.active_index>=0&&p.queue_index!==s.run.active_index;
   if(other&&transient(p.status))return;
   const key=p.queue_index+':'+String(p.chapter_id||'')+':'+p.index;
   if(transient(p.status)){
    const position=s.position,current=String(s.queue[p.queue_index]?.current_chapter||''),cid=String(p.chapter_id||'');
    const reused=fromRemovedQueue(s,position,cid,p.index);
    if(position?.owner===queueKey(s.queue[p.queue_index])&&current&&cid!==current&&
       (reused||cid===position.chapter||s.chapterHistory.has(chapterKey(position.owner,cid))))return;
    if(position&&sameChapter(s,p.queue_index,p.chapter_id)){
     const forward=position?.resumed&&p.status==='running'&&p.index>position.current;
     if(reused||(!forward&&position.retired.has(p.index))||(position.current!==p.index&&['done','ok','server_done'].includes(s.live.get(key)?.status))){
      // The same task can also be retried. Wait for a confirming runner
      // change before replacing its previous result or the active marker.
      if(p.status==='running')s.deferredTask={key,event:p,before:s.live.get(key)};
      return;
     }
     noteTask(s,p.index);
    }
    discardActive(s,key);
    const chapter=String(p.chapter_id||''),entry=s.details.get(p.queue_index);
    const item=s.queue[p.queue_index],expected=entry?.promise?item?.current_chapter:entry?.value?.currentChapter;
    if(entry&&chapter&&chapter!==String(expected||'')&&item?.mode!=='homework')entry.stale=true;
   }
   if(!transient(p.status)&&s.earlyVideos?.length){
    s.earlyVideos=s.earlyVideos.filter(({video})=>video.queue_index!==p.queue_index||
     String(video.chapter_id)!==String(p.chapter_id)||video.task_index!==p.index);
   }
   const ended=s.completedVideo;
   if(ended&&p.status==='running'&&ended.queue_index===p.queue_index&&
      String(ended.chapter_id)===String(p.chapter_id)&&ended.task_index===p.index)s.completedVideo=undefined;
   s.live.set(key,p);
   if(s.live.size>4000)s.live.delete(s.live.keys().next().value);
  }
  else changed=false;
  // A media report can precede the corresponding queue count change.
  // A response already in flight must not restore a stale five-second cache.
  if(['snapshot','task.event','run.done'].includes(event.type))expireProgress(s);
  if(changed){s.revision++;s.lastEventAt=Date.now();}
  r.onBatchRunEvent?.(event);
 }
 runtime(uid){uidOf(uid);const r=this.controller.runtimes.get(uid);if(!r?.port||!r.loggedIn||r.stopping||r.exited)throw Error('星蝉尚未登录或已停止。');return r;}
 async snapshot({uid,queueIndex,selectedKey,force=false,knownRevision,knownIndex},attempt=0){
  const r=this.runtime(uid),s=this.state(r);
  const retry=()=>{if(attempt>=2)throw Error('任务状态正在变化，请稍后重试。');return this.snapshot({uid,queueIndex,selectedKey},attempt+1);};
  // Reconcile local state even while the socket is open: a missed terminal
  // event must not leave the task controls disabled. This does not scan courses.
  if(force||!s.received||Date.now()-s.lastLocalRead>5000){
   if(!s.pending){
    const revision=s.revision;
    s.pending=Promise.all([this.controller.request(r,'GET','/api/queue'),this.controller.request(r,'GET','/api/run')]).then(([queue,rawRun])=>{
     if(s.revision!==revision)return;
     const items=queueItems(queue),run=runState(rawRun);
     if(items===null)throw Error('队列返回格式无效，已保留现有列表。');
     const changed=JSON.stringify(s.queue)!==JSON.stringify(items)||JSON.stringify(s.run)!==JSON.stringify(run);
     replaceQueue(s,items);replaceRun(s,run);s.received=true;s.lastLocalRead=Date.now();
     if(changed)s.revision++;
    }).finally(()=>s.pending=null);
   }
   await s.pending;
  }
  if(r.enhanced!==false&&(!s.progress||Date.now()-(s.lastProgressRead||0)>5000)){
   const before=s.progress,epoch=s.progressEpoch;
   try{
    const progress=await this.controller.request(r,'GET','/api/integration/monitor-progress');
    if(acceptProgress(s,progress,before))s.revision++;
    if(epoch===s.progressEpoch)s.lastProgressRead=Date.now();
   }catch{}
  }
  // An idle runner resets its index. Keep the last executed course by identity
  // across local polls and reorders, below any explicit user selection.
  const last=!s.run.running&&s.lastActiveKey?s.queue.findIndex(item=>item&&!item.pending_removal&&queueKey(item)===s.lastActiveKey):-1;
  const active=last>=0?last:Number.isInteger(s.run.active_index)&&s.run.active_index>=0?s.run.active_index:0;
  const visible=index=>Number.isInteger(index)&&index>=0&&s.queue[index]&&!s.queue[index].pending_removal;
  // Indices are addresses for the current API call, not stable selections.
  const target=selectedKey?s.queue.findIndex(item=>item&&!item.pending_removal&&queueKey(item)===selectedKey):queueIndex;
  const index=visible(target)?target:visible(active)?active:s.queue.findIndex(item=>item&&!item.pending_removal);
  let detail={tasks:[],homeworks:[],chapters:[],tree:[],course:'',currentChapter:'',mode:'task'};
  if(index>=0){
   const item=s.queue[index],key=queueKey(item),homeworkOnly=item?.mode==='homework',combined=r.enhanced!==false&&item?.mode==='both';
   const stateKey=homeworkOnly||combined?[item.status,item.homework_state,item.error,item.task_count].join(':'):'';
   const signature=key+':'+stateKey+':'+(index===active?[s.run.task_total,item.current_chapter].join(':'):'');
   let entry=s.details.get(index);
   if(entry?.recheckAt&&Date.now()>=entry.recheckAt)entry.stale=true;
   if(!force&&knownRevision===s.revision&&knownIndex===index&&entry&&!entry.stale&&!entry.promise&&entry.signature===signature&&entry.key===key)return {uid,revision:s.revision,queueIndex:index,notModified:true};
   if(!entry||entry.stale||entry.signature!==signature||force){
    const recheckingChapter=entry?.missingChapter;
    entry={key,signature,stale:false,promise:null,value:entry?.key===key?entry.value:undefined};s.details.set(index,entry);while(s.details.size>4){const oldest=s.details.keys().next().value;if(oldest===index)break;s.details.delete(oldest);}
    const getTasks=()=>this.controller.request(r,'GET','/api/queue/'+index+'/tasks');
    entry.promise=Promise.all([
     homeworkOnly?readHomework(getTasks):getTasks(),
     homeworkOnly?{}:this.controller.request(r,'GET','/api/queue/'+index+'/chapters'),
     combined?readHomework(()=>this.controller.request(r,'GET','/api/integration/queue/'+index+'/homeworks')):{tasks:[]}
    ]).then(([tasks,tree,homeworks])=>{
     const catalog=homeworkOnly?tasks:combined?homeworks:null;
     const homeworkDetail=catalog?{homework_state:catalog.homework_state,error:catalog.error}:null;
     // A load can finish without a socket notification. Only re-read local
     // detail for unresolved lists, never rescan a course from the monitor.
     if(catalog&&!catalog.tasks.length&&!['empty','stopped'].includes(catalog.homework_state))entry.recheckAt=Date.now()+5000;
     // A second monitor may still hold the previous detail revision if only
     // this request detected the end of a load.
     if(catalog&&entry.value&&s.details.get(index)===entry&&!entry.stale){
      const previous=entry.value;
      const previousRows=homeworkOnly?previous.tasks:previous.homeworks;
      if(JSON.stringify(previous.homeworkDetail)!==JSON.stringify(homeworkDetail)||
         JSON.stringify(previousRows)!==JSON.stringify(catalog.tasks))s.revision++;
     }
     if(item?.mode==='homework')tasks={...tasks,tasks:(tasks.tasks||[]).map(t=>({...t,chapter_id:'homework'}))};
     const old=homeworkOnly?{}:{...entry.value?.taskRows},order=new Map((tasks.chapters||[]).map((c,i)=>[String(c.id),i]));
     for(const t of tasks.tasks||[])old[String(t.chapter_id||'')+':'+t.index]={...t,_order:order.get(String(t.chapter_id))??999};
     const executing=!homeworkOnly&&s.run.running&&s.run.active_index===index;
     const currentChapter=(executing&&activeChapter(s,index))||String(tasks.current_chapter||item.current_chapter||'');
     let chapters=Array.isArray(tree.chapters)?tree.chapters:[];
     // The two local projections can straddle a handoff. Never copy rows
     // by task index alone: every chapter starts numbering at zero.
     if(executing&&currentChapter&&currentChapter!=='homework'){
      const node=chapters.find(c=>String(c.id)===currentChapter);
      if(!node?.tasks?.length||node.tasks.length<s.run.task_total){
       const rows=(tasks.tasks||[]).filter(t=>String(t.chapter_id)===currentChapter);
       if(node&&!node.tasks?.length&&rows.length)chapters=chapters.map(c=>c===node?{...c,tasks:rows}:c);
       const known=new Set((node?.tasks||[]).map((t,i)=>t.index??i));
       for(const row of rows)known.add(row.index);
       if(s.run.task_total>0&&((!node&&chapters.length)||known.size<s.run.task_total)){
        entry.missingChapter=true;entry.recheckAt=Date.now()+5000;
       }
      }
     }
     if(recheckingChapter&&!entry.missingChapter&&s.details.get(index)===entry&&!entry.stale)s.revision++;
     entry.value={homeworkDetail,tasks:tasks.tasks||[],homeworks:homeworks.tasks||[],mode:item?.mode||'task',chapters:tasks.chapters||[],tree:chapters,course:tree.course||tasks.course||item?.label||item?.name||'',unfinishCount:tree.unfinish_count,currentChapter,taskRows:old};return entry.value;
    }).finally(()=>entry.promise=null);
   }
   if(entry.promise)try{await entry.promise;}catch(error){if(s.details.get(index)!==entry)return retry();s.details.delete(index);throw error;}
   if(s.details.get(index)!==entry||queueKey(s.queue[index])!==key||entry.stale)return retry();
   detail=entry.value||detail;
  }
  // Project a late report as history after a stop or handoff. Compare to the
  // worker, not to a different course the user has pinned in the monitor.
  let progress=s.progress||null;
  const video=progress?.video,oldTask=retiredVideo(s,video),foreign=otherCourse(s,video);
  if(video?.active||oldTask||foreign){
   const owner=s.run.active_index,chapter=activeChapter(s,owner);
   const otherChapter=chapter&&video.chapter_id&&String(chapter)!==String(video.chapter_id);
   const current=s.currentVideo;
   if(s.run.running===false||video===s.beforeRunVideo||foreign||otherChapter||oldTask){
    // The next course may report before its runner. A terminal task must
    // never return to playing even if its media end event was missed.
    const task=current&&s.live.get(owner+':'+chapter+':'+current.task_index);
    const keep=(oldTask||foreign)&&current&&(!task||transient(task.status))&&current.queue_index===owner&&current.task_index===s.position?.current&&
     String(current.chapter_id)===chapter&&sameChapter(s,owner,chapter);
    progress={...progress,video:keep?current:{...video,active:false}};
   }
  }
  // Evaluate the reported task only when the projection did not choose
  // another task's valid sample. Keep the receipt through stop and restart.
  if(video?.active&&(!progress.video.active||progress.video===video)){
   const history=video===s.beforeRunVideo?s.beforeRunReceipt:terminalVideo(s,video);
   if(history)progress={...progress,video:history};
  }
  const live=[...s.live.values()].filter(t=>t.queue_index===index);
  if(video?.active===false&&video.completed===true&&!s.run.paused&&!s.run.stopping&&
     s.playingVideoTask&&videoTask(s,video)===s.playingVideoTask){
   const row=live.indexOf(s.playingVideoTask);
   if(row>=0)live[row]={...live[row],awaitingVideoResult:true};
  }
  return {uid,enhanced:r.enhanced!==false,revision:s.revision,queue:s.queue,queueKeys:s.queue.map(queueKey),run:s.run,queueIndex:index,...detail,progress,live,visit:s.visit};
 }
 async action({uid,action,queueIndex,selectedKey},automatic){
  const r=this.runtime(uid),s=this.state(r);
  if(!automatic&&['start','pause','resume','stop'].includes(action))r.startupSetup?.cancel();
  if(action==='visitEmpty'){
   if(s.visit.state==='running')return {accepted:true,alreadyRunning:true};
   const snapshot=await this.snapshot({uid,queueIndex,selectedKey,force:true});if(snapshot.queueIndex<0)throw Error('此账号队列为空，请先在控制面板添加课程。');
   if(selectedKey&&queueKey(s.queue[snapshot.queueIndex])!==selectedKey)throw Error('所选课程已移除，请重新选择后再补空章节。');
   if(snapshot.mode==='homework')return {accepted:true,skipped:true,reason:'homework_only'};
   s.visit={state:'running',queueIndex:snapshot.queueIndex};s.revision++;
   this.controller.request(r,'POST','/api/queue/'+snapshot.queueIndex+'/visit-chapters',undefined,3600000).then(result=>{s.visit={state:'done',...result};this.controller.appendLog(uid,'INFO','补空章节完成：'+JSON.stringify(result));}).catch(()=>{s.visit={state:'failed'};this.controller.appendLog(uid,'ERROR','补空章节操作未完成，请查看控制面板日志。');}).finally(()=>{s.details.delete(snapshot.queueIndex);s.revision++;});
   return {accepted:true};
  }
  if(['pause','stop'].includes(action))this.controller.cancelAutomaticRelogin?.(uid);
  if(!['start','pause','resume','stop'].includes(action))throw Error('任务操作无效。');
  if(s.command)throw Error('上一个任务操作仍在处理，请稍候。');
  s.command=true;
  try{
   if(r.enhanced!==false&&['pause','stop'].includes(action))await this.controller.request(r,'POST','/api/integration/recovery/cancel');
   let body;if(action==='start'){
    body=r.enhanced===false?await this.controller.getNativeRunOptions(uid):await this.controller.request(r,'GET','/api/integration/run-options');
   }
   if(automatic&&(!automatic.current()||r.startupSetup!==automatic.startup))return {accepted:false,cancelled:true};
   if(!automatic&&r.enhanced!==false&&['start','resume'].includes(action)){
    if(this.controller.armRecovery)this.controller.armRecovery(uid);else this.controller.watchdog?.arm(uid);
   }
   await this.controller.request(r,'POST','/api/run/'+action,body,30000);
   const revision=s.revision,run=runState(await this.controller.request(r,'GET','/api/run'));
   if(s.revision===revision){replaceRun(s,run);s.revision++;}return {accepted:true,run:s.run};
  }finally{s.command=false;}
 }
}
module.exports={StarMonitor,runState};
