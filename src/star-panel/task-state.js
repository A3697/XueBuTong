(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;root.FusionTaskState=api;})(globalThis,()=>{
 'use strict';
 const done=new Set(['done','ok','server_done','local_done']);
 const quiz=new Set(['work','workid','quiz','homework','discussion','survey','image','attachment']);
 const resources=new Set(['image_resource','attachment_resource']);
 const incomplete=new Set(['running','paused','stopping','partial','failed','cancelled','stopped','waiting_face','face_required','unsupported','course_ended','unverified','manual']);
 const chapterPriority=['running','paused','stopping','failed','manual','partial','unverified'];
 function status(task={},live){
  if(resources.has(task.task_type||task.type))return 'resource';
  const raw=live?.status||task.status||'',observed=['pending','ready','loading'].includes(raw)?'':raw;
  if(incomplete.has(observed))return observed;
  if(observed==='server_done'||live?.status==='ok')return observed;
  const isQuiz=quiz.has(task.task_type||task.type);
  if(task.server_done===true)return 'server_done';
  const pendingMedia=['video','audio'].includes(task.task_type||task.type)&&task.finished===false&&
    (task.is_job===true||task.extra?.is_job===true);
  if(task.finished===true||(!pendingMedia&&(task.isPassed===true||task.extra?.isPassed===true)))return 'done';
  const local=task.local_done===true||['skipped','local_done'].includes(observed);
  if(task.completion_verified===true||task.extra?.completion_verified===true)return local?'local_done':'done';
  if(task.done===true||local||['done','ok'].includes(observed))return isQuiz?'unverified':local?'local_done':observed||'done';
  return observed||'pending';
 }
 // Reopening a panel receives the run snapshot but not past task events.
 // Use its exact course/chapter/task identity without inventing completion.
 function inactiveCourse(run,queueIndex){
  return run?.running===false||Number.isInteger(queueIndex)&&Number.isInteger(run?.active_index)&&run.active_index>=0&&queueIndex!==run.active_index;
 }
 const transient=new Set(['running','paused','stopping']);
 function conflictsWithRun(task,run){
  const name=task?.name||task?.title;
  return !!(name&&run.task_name&&String(name).trim()!==String(run.task_name).trim());
 }
 function displayStatus(task,live,{current,currentChapter,chapter,index,run={},queueIndex}){
  const inactive=inactiveCourse(run,queueIndex)||!!currentChapter&&String(currentChapter)!==String(chapter);
  const isCurrent=!inactive&&current?.chapter===String(chapter)&&current.index===index;
  // The runner is sequential. Once another task is known to be active, a
  // missed terminal event must not keep an older task running forever. Drop
  // only that obsolete marker, then use its persisted failure/completion data.
  if(inactive||current&&!isCurrent||!current&&conflictsWithRun(task,run)){
   if(transient.has(live?.status))live=undefined;
   if(transient.has(task?.status))task={...task,status:''};
  }
  const value=status(task,live);
  if(done.has(value)||value==='resource')return value;
  if(isCurrent){
   return run.stopping?'stopping':run.paused?'paused':'running';
  }
  return value==='running'&&!run.running?'pending':value;
 }
 // Loaded task results are newer than the catalogue snapshot fetched on enqueue.
 function chapter(item,getStatus=task=>status(task),inactive=false){
  const kids=item.tasks||[],states=kids.map((task,i)=>getStatus(task,task.index??i,item.id)).filter(value=>value!=='resource');
  if(states.length){
   const remaining=states.filter(s=>!done.has(s)).length;
   for(const status of chapterPriority)if(states.includes(status))return {status,remaining};
   return {status:remaining?'pending':'done',remaining};
  }
  if(!inactive&&item.state==='running')return {status:'running'};
  if(item.state==='failed')return {status:'failed'};
  if(item.state==='partial')return {status:'partial'};
  if(item.state==='manual')return {status:'manual'};
  if(item.catalog_state==='done'||item.finished===true)return {status:'done',remaining:0};
  if(item.catalog_state==='empty'||!item.has_points)return {status:'empty',remaining:0};
  const value=item.catalog_unfinished??(Number(item.jobcount)-Number(item.finishcount));
  return {status:'pending',remaining:Number.isFinite(Number(value))&&Number(value)>0?Number(value):null};
 }
 // The chapter tree and the flat task list are read separately. Only fill
 // holes in the active chapter. Its existing results remain authoritative.
 function fillChapterTasks(tree,chapter,tasks){
  if(!chapter||chapter==='homework'||!tree?.length||!tasks?.length)return tree;
  const id=String(chapter),node=tree.find(c=>String(c.id)===id);
  if(!node)return tree;
  const original=node.tasks||[],rows=new Map(original.map((t,i)=>[t.index??i,t]));
  const local=tasks.filter(t=>String(t.chapter_id)===id);
  // Older flat responses can number tasks across chapters. If the tree
  // already contains the exact sequence, larger offsets are not new rows.
  // Compare positions and types, never collapse repeated names.
  if(tasks.length>local.length&&local.length===original.length&&local.every((t,i)=>{
   const existing=rows.get(i);
   return existing&&t.name&&existing.name===t.name&&(existing.task_type||existing.type)===(t.task_type||t.type);
  }))return tree;
  for(const t of local){
   if(!Number.isInteger(t.index)||t.index<0||rows.has(t.index))continue;
   rows.set(t.index,t);
  }
  if(rows.size<=original.length)return tree;
  const merged=Array.from(rows).sort(([a],[b])=>a-b).map(([,t])=>t);
  return tree.map(c=>c===node?{...node,tasks:merged}:c);
 }
 // A truncated list must not turn the first task into a full progress ring.
 // A complete tree wins over an identically named task from the previous run.
 function chapterTaskCount(node,current,run){
  const rows=node?.tasks||[];
  if(current?.pendingTask&&current.chapter===String(node?.id)&&run?.task_index===current.index)return run.task_total;
  if(!current||!rows.length||rows.length>=(Number(node.jobcount)||0)||current.index!==run?.task_index)return rows.length;
  const row=rows.find((t,i)=>(t.index??i)===current.index);
  return row?.name&&row.name===run.task_name&&run.task_total>rows.length?run.task_total:rows.length;
 }
 // While both local detail reads lag, show only the exact task confirmed
 // by the running event or the current media report. Never cache the row.
 function pendingRow(node,current,run,queueIndex,event,video,item){
  const {chapter,index}=current,name=run.task_name;
  if(!node||node.is_container||node.has_points===false||item?.mode==='homework'||item?.pending_removal||
     item?.current_chapter&&String(item.current_chapter)!==chapter||
     !Number.isInteger(queueIndex)||queueIndex<0||run.task_index!==index||!Number.isInteger(run.task_total)||
     run.task_total<=index||run.task_total<=(node.tasks?.length||0)||typeof name!=='string'||!name.trim())return;
  if(event){
   if(event.name!==name||event.queue_index!=null&&event.queue_index!==queueIndex)return;
  }else if(video?.active!==true||video.completed||video.queue_index!==queueIndex||
           String(video.chapter_id)!==chapter||video.task_index!==index||video.name!==name)return;
  return {chapter_id:chapter,index,name,task_type:'详情加载中'};
 }
 function displayTasks(node,current){
  const rows=node.tasks||[],pending=current?.pendingTask;
  if(!pending||String(node.id)!==pending.chapter_id||rows.some((t,i)=>(t.index??i)===pending.index))return rows;
  const projected=rows.map((t,i)=>Number.isInteger(t.index)?t:{...t,index:i});
  return projected.concat(pending).sort((a,b)=>a.index-b.index);
 }
 function active({run={},queueIndex,currentChapter,live=[],tree,progress,queue}){
  if(!run.running||run.active_index!==queueIndex)return null;
  const latest=live.filter(t=>t.status==='running'&&String(t.chapter_id)===String(currentChapter)).at(-1);
  const index=latest?.index??run.task_index;
  if(!currentChapter||!Number.isInteger(index)||index<0)return null;
  const event=live.find(t=>String(t.chapter_id)===String(currentChapter)&&t.index===index);
  if(event&&event.status!=='running')return null;
  const current={chapter:String(currentChapter),index,key:queueIndex+':'+currentChapter+':'+index};
  // Queue and run snapshots may straddle a chapter change. Task indices
  // restart at zero, so only fall back to the run if the row agrees.
  if(tree?.length&&currentChapter!=='homework'){
   const chapter=tree.find(c=>String(c.id)===String(currentChapter));
   const task=chapter?.tasks?.find((t,i)=>(t.index??i)===index);
   if(!task){
    const pendingTask=pendingRow(chapter,current,run,queueIndex,event,progress?.video,queue?.[queueIndex]);
    if(pendingTask)return {...current,pendingTask};
   }
   if(latest)return current;
   if(!task||conflictsWithRun(task,run))return null;
   const value=status(task);
   if(done.has(value)||value==='resource')return null;
  }
  return current;
 }
 function course(chapters,getStatus){
  if(!chapters?.length)return null;
  const leaves=chapters.filter(item=>!item.is_container),states=leaves.map(item=>chapter(item,getStatus));
  if(!leaves.some(item=>(item.tasks||[]).length||item.has_points))return null;
  if(states.every(item=>['done','empty'].includes(item.status)))return {known:true,complete:true,remaining:0,source:'loaded_tasks'};
  const observed=leaves.map((item,i)=>({item,state:states[i]})).filter(({item,state})=>(item.tasks||[]).length||['partial','failed'].includes(state.status));
  if(observed.some(({state})=>!['done','empty','unverified'].includes(state.status))){
   const remaining=states.every(state=>Number.isFinite(state.remaining))?states.reduce((sum,state)=>sum+state.remaining,0):null;
   return {known:true,complete:false,remaining,source:'loaded_tasks'};
  }
  if(observed.some(({state})=>state.status==='unverified'))return {known:false,complete:null,source:'loaded_tasks'};
  return null;
 }
 // Expansion ownership changes only when the current subsection changes. A user
 // can still inspect another subsection until execution advances again.
 function fold(expanded,previous,current,chapters,getStatus){
  const key=current?.chapter||'';
  if(key&&key!==previous){expanded.clear();expanded.add(key);}
  else if(!key&&previous){const item=(chapters||[]).find(c=>String(c.id)===previous);if(!item||['done','empty'].includes(chapter(item,getStatus).status))expanded.delete(previous);}
  return key||previous&&expanded.has(previous)&&previous||'';
 }
 function queue(value){return Array.isArray(value)?value:Array.isArray(value?.items)?value.items:null;}
 // Queue status describes the entire course. Homework may still be waiting
 // behind an active runner, even when a task snapshot contains an empty list.
 function homeworkStatus(item={},detail={}){
  const failure=reason=>{
   const message=String(reason||'作业列表未成功加载，请重新加载此课程。').slice(0,600);
   return {state:/安全验证|验证码|人脸/.test(message)?'verification':'failed',message};
  };
  const state=detail?.homework_state??item?.homework_state;
  const rows=Array.isArray(detail?.tasks)?detail.tasks:null;
  const loading={state:'loading',message:'正在加载作业列表…'};
  if(state==='stopped')return {state,message:'作业列表读取已停止，点击重新加载。'};
  if(detail?.error)return failure(detail.error);
  if(state==='waiting')return {state,message:item?.mode==='both'
   ?'作业列表尚未加载，执行到作业阶段后显示。'
   :'作业列表尚未加载，当前队列运行结束后自动读取。手动停止会取消排队读取。'};
  if(state==='loading')return loading;
  if(item?.status==='waiting_face')return {state:'verification',message:'等待人脸验证，作业列表尚未加载完成。'};
  if(state==='failed')return failure(item?.error);
  if(!state&&item?.status==='loading')return loading;
  if(rows?.length)return {state:'ready',message:''};
  if(item?.error||item?.status==='failed')return failure(item.error);
  if(!rows)return failure();
  // Older backends have no homework_state. Only a confirmed completed load
  // may turn their empty response into an empty homework list.
  if(state==='empty'||(!state&&(item?.status==='done'||item?.mode==='homework'&&item.status==='ready'))){
   return {state:'empty',message:'当前课程没有待执行的作业。'};
  }
  if(state==='ready')return failure('作业明细暂未取得，请重新加载此课程。');
  return {state:'idle',message:item?.mode==='both'?'作业列表尚未加载，执行到作业阶段后显示。':'作业列表尚未加载，请稍后重新加载此课程。'};
 }
 function playbackHint(video,autoEnabled){
  if(!video||!Number.isFinite(video.beisu)||video.beisu<1)return autoEnabled?'自动 1× / 2× · 等待视频开始':'手动倍速 · 下一视频生效';
  const reasons={school_allowed:'学校允许倍速',video_allowed:'视频允许倍速',non_job_video_allowed:'非任务点视频允许倍速',school_disallowed:'学校未开放倍速',video_disallowed:'该视频未开放倍速',institution_below_2x:'平台倍率上限不足 2×',audio_maximum_2x:'音频允许的最高倍速',audio_unrestricted:'音频允许的最高倍速',audio_disallowed:'该音频未开放倍速',legacy_audio_has_no_rate_menu:'音频播放器不支持倍速'};
  const mode=video.auto_enabled?'自动：'+(reasons[video.decision_reason]||'许可未确认，使用 1×'):'手动';
  const pending=typeof autoEnabled==='boolean'&&video.auto_enabled!==autoEnabled?'；下一视频'+(autoEnabled?'自动 1× / 2×':'使用手动倍速'):'';
  return (video.active?'本':'上一')+(video.media_kind==='audio'?'音频':'视频')+' '+video.beisu+'× · '+mode+pending;
 }
 return {done,status,displayStatus,inactiveCourse,chapter,fillChapterTasks,displayTasks,chapterTaskCount,active,course,fold,queue,homeworkStatus,playbackHint};
});
