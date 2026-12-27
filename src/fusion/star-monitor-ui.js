(()=>{
 'use strict';
 const el=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e;};
 const statuses={resource:'无需处理',manual:'待人工',pending:'待执行',done:'已完成',ok:'已完成',server_done:'平台已完成',skipped:'已跳过',local_done:'本地完成',unverified:'待确认',failed:'失败',running:'执行中',paused:'已暂停',stopping:'正在停止',waiting_face:'待人脸',stopped:'已中断',cancelled:'已中断',partial:'未完成',empty:'无任务点'};
 const isFailed=value=>value==='failed';
 const modes={task:'任务点',homework:'作业',both:'任务点与作业'};
 const types={image_resource:'图片资料',attachment_resource:'下载附件',image:'图片任务',attachment:'附件任务',discussion:'讨论',survey:'问卷',read:'阅读',book:'图书',video:'视频',work:'章节测试',workid:'章节测试',homework:'作业',live:'直播',document:'文档',audio:'音频',unknown:'其他任务'};
 function mount({host,uid,bridge,onError,onSnapshot}){
  const root=el('section','fusion-star-tasks'),run=el('div','fusion-task-run'),info=el('span','fusion-task-run-info','未在执行');
  const progressGroup=el('div','fusion-monitor-progress');
  function progressRow(label,kind){const row=el('div','fusion-progress-row'),heading=el('div','fusion-progress-heading'),title=el('strong','',label),detail=el('span','fusion-progress-detail'),track=el('div','fusion-task-progress'),fill=el('span','fusion-progress-fill');heading.append(title,detail);track.setAttribute('role','progressbar');track.setAttribute('aria-label',label);track.setAttribute('aria-valuemin','0');track.setAttribute('aria-valuemax','100');track.dataset.progressKind=kind;track.append(fill);row.append(heading,track);progressGroup.append(row);return {row,title,detail,track,fill};}
  const videoProgress=progressRow('当前视频','video'),queueProgress=progressRow('全队列总进度','queue');
  const actions=el('div','fusion-task-run-buttons');let data=null,busy=false,onlyFailed=false,pinned=false,selectedIndex,selectedKey,requestRevision=0,followed=-1,signature='',rendered='',alive=true;const expanded=new Set();
  const action=async kind=>{
   if(busy)return;
   if(kind==='visitEmpty'&&pinned&&selectedIndex!==data?.queueIndex){
    const error=Error('所选课程正在加载，请稍候再补空章节。');
    onError?.(error);throw error;
   }
   busy=true;renderRun();
   try{
    if(kind==='start')pinned=false;
    await bridge.starTaskAction({uid,action:kind,queueIndex:data?.queueIndex,selectedKey:data?.queueKeys?.[data.queueIndex]});
    await refresh(true);
   }finally{busy=false;renderRun();}
  };
  const btn=(text,kind)=>{const b=el('button','fusion-button'+(kind==='start'?' fusion-primary-button':''),text);b.type='button';b.onclick=()=>action(kind).catch(onError);b.setAttribute('aria-label',text+'当前账号');return b;};
  const start=btn('开始刷课','start'),pause=btn('暂停','pause'),resume=btn('继续','resume'),stop=btn('停止','stop');actions.append(start,pause,resume,stop);run.append(info,actions);
  const course=el('select','fusion-task-course');course.setAttribute('aria-label','监控课程');course.onchange=()=>{pinned=true;refresh(true,Number(course.value)).catch(onError);};
  const taskHeading=el('div','fusion-task-heading'),followActions=el('div','fusion-log-actions'),followToggle=el('button','fusion-mini-button','跟随：开');
  followToggle.type='button';followToggle.setAttribute('aria-label','跟随当前任务');followToggle.setAttribute('aria-pressed','true');followToggle.title='翻看超过 10 条任务后关闭跟随；少量翻看时暂缓滚动，松开后恢复。';followActions.append(followToggle);
  const summary=el('p','fusion-task-summary'),scroll=el('div','fusion-task-scroll');scroll.tabIndex=0;scroll.setAttribute('aria-label','账号任务列表');const table=el('table','fusion-task-table'),head=el('thead'),hr=el('tr');
  for(const name of ['章节','任务','类型','状态'])hr.append(el('th','',name));head.append(hr);const body=el('tbody');table.append(head,body);scroll.append(table);taskHeading.append(summary,followActions);root.append(progressGroup,run,course,taskHeading,scroll);host.append(root);
  const taskFollower=window.FusionScrollFollow.attach({scroll,rows:()=>body.querySelectorAll('tr'),limit:10,target:()=>body.querySelector('[data-current-task="true"]')||body.querySelector('[data-current="true"]')||body.querySelector('[data-status="running"]')||body.querySelector('[data-status="pending"]'),onChange:enabled=>{followToggle.textContent=enabled?'跟随：开':'跟随：关';followToggle.setAttribute('aria-pressed',String(enabled));}});followToggle.onclick=()=>taskFollower.set(!taskFollower.enabled);
  // A monitor card can render while hidden or still skipped by
  // content-visibility:auto. Unchanged snapshots will not render it again.
  const taskSizeObserver=new ResizeObserver(()=>{
   if(alive&&current&&!onlyFailed&&taskFollower.enabled)taskFollower.update();
  });
  taskSizeObserver.observe(scroll);
  // A synchronous card move may reset scrollTop without changing the card's
  // size. Wait one frame for content-visibility before asking for alignment.
  let followFrame=0;
  function restoreFollow(previousTop){
   // Preserve a manual review even when automatic following is off.
   if(alive&&previousTop>0)scroll.scrollTop=previousTop;
   if(followFrame||!alive||!current||onlyFailed||!taskFollower.enabled||taskFollower.reviewing)return;
   followFrame=requestAnimationFrame(()=>{
    followFrame=0;
    if(alive&&current&&!onlyFailed&&taskFollower.enabled)taskFollower.update();
   });
  }
  // Resolve one consistent task identity per snapshot, shared by the header,
  // chapter status, row highlighting and auto-follow.
  let current=null;
  const events=new Map(),eventKey=(chapter,index)=>String(chapter||'')+':'+index;
  const currentStatus=(task,index,chapter)=>FusionTaskState.displayStatus(task,events.get(eventKey(chapter,index)),{current,currentChapter:data?.currentChapter,chapter,index,run:data?.run,queueIndex:data?.queueIndex});
  let expandedCurrent='';
  function badge(status){return el('span','fusion-task-badge fusion-task-'+(status==='local_done'?'done':status),statuses[status]||status||'待执行');}
  const number=value=>typeof value==='number'&&Number.isFinite(value)&&value>=0;
  const percent=value=>number(value)?Math.min(100,value):null;
  // The backend also provides a two-decimal approximation. Round only for
  // display so e.g. 166 / 804 does not become 20.65% and then 20.7%.
  const ratio=(value,total)=>number(value)&&number(total)&&total>0?percent(value*100/total):null;
  const duration=value=>{const n=Math.floor(value),s=String(n%60).padStart(2,'0'),m=Math.floor(n/60);return m>=60?Math.floor(m/60)+':'+String(m%60).padStart(2,'0')+':'+s:m+':'+s;};
  function drawProgress(view,value,text){const known=value!==null;view.track.dataset.unknown=String(!known);view.detail.textContent=text;view.track.setAttribute('aria-valuetext',text);if(known)view.track.setAttribute('aria-valuenow',String(Math.round(value*10)/10));else view.track.removeAttribute('aria-valuenow');view.fill.style.width=known?value+'%':'0';view.fill.hidden=!known;}
  let mediaKey='';
  function renderProgress(){
   progressGroup.hidden=data?.enhanced===false;if(progressGroup.hidden)return;
   const video=data?.progress?.video||{},queue=data?.progress?.queue||{};
   const videoValue=video.completed===true?100:ratio(video.current_seconds,video.duration_seconds)??percent(video.percent);
   const mediaLabel=(video.active?'当前':video.name?'上次':'当前')+(video.media_kind==='audio'?'音频':'视频');
   videoProgress.title.textContent=mediaLabel;videoProgress.track.setAttribute('aria-label',mediaLabel);
   const time=number(video.current_seconds)&&number(video.duration_seconds)&&video.duration_seconds>0?duration(video.current_seconds)+' / '+duration(video.duration_seconds):'';
   const waiting=number(video.duration_seconds)&&video.duration_seconds>0?'总时长 '+duration(video.duration_seconds)+' · 等待首次进度上报':'时长暂未取得';
   const furthest=time&&number(video.furthest_seconds)&&video.furthest_seconds>video.current_seconds&&video.furthest_seconds<=video.duration_seconds
    ?'最远上报 '+duration(video.furthest_seconds):'';
   const unconfirmed=time&&video.completed===false&&
    (video.current_seconds===video.duration_seconds||video.furthest_seconds===video.duration_seconds);
   const videoText=[unconfirmed?'平台未确认完成':'',video.name||'',video.completed===true?'已完成':'',
    time?(video.completed===true||furthest?'最后上报 ':'')+time:'',furthest,
    videoValue===null?(video.active?waiting:'暂无媒体进度'):Math.round(videoValue*10)/10+'%',
    Number.isFinite(video.beisu)?window.FusionTaskState.playbackHint(video):''].filter(Boolean).join(' · ');
   const retry=unconfirmed&&videoValue<Number(videoProgress.track.getAttribute('aria-valuenow'));
   drawProgress(videoProgress,videoValue,videoText);videoProgress.detail.title=videoText;
   // Preserve smooth forward updates. A new task or retry must never start
   // its first frame with the previous task's bar animating backwards.
   const key=JSON.stringify([video.queue_index,video.chapter_id,video.task_index,video.media_kind,video.name]);
   if(key!==mediaKey||retry){
    mediaKey=key;
    for(const animation of videoProgress.fill.getAnimations?.()||[])if(animation.transitionProperty==='width')animation.cancel();
   }
   let queueValue=null,queueText='队列进度暂未取得';
   if(queue.task_counts_complete===true&&number(queue.task_total)&&queue.task_total>0&&number(queue.task_done)){
    queueValue=ratio(queue.task_done,queue.task_total);queueText='任务 '+Math.min(queue.task_done,queue.task_total)+' / '+queue.task_total;
   }else if(queue.task_counts_complete===false&&number(queue.known_task_total)&&number(queue.task_done)&&number(queue.unknown_course_count)&&queue.unknown_course_count>0){
    const known=queue.known_task_total;
    queueText=(known?'已知任务 '+Math.min(queue.task_done,known)+' / '+known+' · ':'')+queue.unknown_course_count+' 门课程待确认';
   }else if(queue.course_counts_complete!==false&&number(queue.course_total)&&queue.course_total>0&&number(queue.course_done)){
    queueValue=ratio(queue.course_done,queue.course_total);queueText='课程 '+Math.min(queue.course_done,queue.course_total)+' / '+queue.course_total+(queue.task_counts_complete===true?'':'（任务总数尚未取全）');
   }else if(queue.course_total===0)queueText='队列为空';
   if(queueValue!==null)queueText+=' · '+Math.round(queueValue*10)/10+'%';drawProgress(queueProgress,queueValue,queueText);queueProgress.detail.title=queueText;
  }
  function renderRun(){
   const r=data?.run||{};renderProgress();
   let name=r.task_name;
   if(current){
    const event=events.get(eventKey(current.chapter,current.index));
    if(event){
     const chapter=data.tree?.find(c=>String(c.id)===current.chapter);
     const row=chapter?.tasks?.find((t,i)=>(t.index??i)===current.index);
     name=event.name||row?.name||'正在读取任务…';
    }
   }else if(r.running&&r.active_index===data.queueIndex&&data.mode!=='homework'&&data.currentChapter!=='homework'&&data.tree?.length&&(r.task_index>=0||name)){
    name='正在切换任务…';
   }
   info.textContent=r.stopping?'正在停止…':r.running?[(r.paused?'已暂停':'执行中'),r.active_label,name].filter(Boolean).join(' · '):'未在执行';
   start.hidden=!!r.running;pause.hidden=!r.running||!!r.paused;resume.hidden=!r.running||!r.paused;stop.hidden=!r.running;
   for(const b of [start,pause,resume,stop])b.disabled=busy||!data||!!r.stopping;
  }
  function render(){
   const top=scroll.scrollTop;
   try{renderContent();}finally{
    scroll.scrollTop=top;
    // No fallback to the first pending row between two chapter events.
    if(current||!data?.run?.running||data.run.active_index!==data.queueIndex)taskFollower.update();
   }
  }
  function renderContent(){
   if(!data||!alive)return;renderRun();
   expandedCurrent=FusionTaskState.fold(expanded,expandedCurrent,current,data.tree,currentStatus);
   const queue=data.queue||[],hasQueue=queue.some(item=>!item.pending_removal),sig=JSON.stringify([queue,data.queueIndex]);if(sig!==signature){signature=sig;const options=queue.flatMap((q,i)=>{if(q.pending_removal)return [];const o=el('option','',(i+1)+'. '+(q.label||q.name||q.course_name||q.course?.name||q.course_id||'课程')+' · '+(modes[q.mode]||modes.task));o.value=String(i);return [o];});course.replaceChildren(...options);course.value=String(data.queueIndex);course.hidden=!hasQueue;}
   const selected=queue[data.queueIndex],homeworkOnly=data.mode==='homework';
   const homework=hasQueue&&(homeworkOnly||data.mode==='both'&&data.enhanced!==false)
    ?FusionTaskState.homeworkStatus(selected,{...data.homeworkDetail,tasks:homeworkOnly?data.tasks:data.homeworks}):null;
   const showHomework=homework?.state==='ready';
   function note(text,state){
    const tr=el('tr'),td=el('td','fusion-task-empty',text);
    if(state)tr.dataset.homeworkState=state;
    td.colSpan=4;tr.append(td);body.append(tr);shown++;
   }
   const contentSig=JSON.stringify([data.queueIndex,selected,data.course,data.run?.active_index,data.currentChapter,current?.key,current?.pendingTask,data.run?.task_index,data.run?.task_total,data.run?.running,data.run?.paused,data.run?.stopping,data.tree,data.taskRows,data.tasks,data.homeworks,homework,data.mode,data.live,onlyFailed,[...expanded],data.visit]);if(contentSig===rendered)return;rendered=contentSig;body.replaceChildren();let shown=0,failures=0;
   if(!homeworkOnly){
    if(data.tree?.length)for(const c of data.tree)failures+=(c.tasks||[]).filter((t,i)=>isFailed(currentStatus(t,t.index??i,c.id))).length;else failures=Object.values(data.taskRows||{}).filter(t=>isFailed(currentStatus(t,t.index,t.chapter_id))).length;
   }
   const homeworkRows=showHomework?(homeworkOnly?data.tasks:data.homeworks):[];
   failures+=homeworkRows.filter((t,i)=>isFailed(currentStatus(t,t.index??i,'homework'))).length;
   function taskRow(task,index,chapter,label,kid=false){const status=currentStatus(task,index,chapter);if(onlyFailed&&!isFailed(status))return;const tr=el('tr',kid?'fusion-task-child':'');tr.dataset.status=status;tr.dataset.currentTask=String(current?.chapter===String(chapter)&&current.index===index);const type=task.type||task.task_type||'';tr.append(el('td','',label||''),el('td','',task.name||task.title||'任务点'),el('td','',types[type]||type));const td=el('td');td.append(badge(status));tr.append(td);body.append(tr);shown++;}
   if(!homeworkOnly&&data.tree?.length){
    for(const chapter of data.tree){
     const kids=FusionTaskState.displayTasks(chapter,current),isCurrent=current?.chapter===String(chapter.id);
     const stateSummary=isCurrent&&!kids.length
      ?{status:data.run.stopping?'stopping':data.run.paused?'paused':'running'}
      :FusionTaskState.chapter({...chapter,tasks:kids},currentStatus,!isCurrent),status=stateSummary.status;
     const hasFailed=status==='failed'||kids.some((task,i)=>isFailed(currentStatus(task,task.index??i,chapter.id)))
       ||(!kids.length&&(data.live||[]).some(t=>String(t.chapter_id)===String(chapter.id)&&isFailed(t.status)));
     if(onlyFailed&&!hasFailed)continue;
     const tr=el('tr','fusion-task-chapter');tr.dataset.status=status;tr.dataset.current=String(current?.chapter===String(chapter.id));
     const label=el('td','',chapter.label||'—'),nameCell=el('td'),toggle=el('button','fusion-task-expand',(expanded.has(String(chapter.id))?'▾ ':'▸ ')+(chapter.name||'章节'));toggle.type='button';toggle.setAttribute('aria-expanded',String(expanded.has(String(chapter.id))));toggle.onclick=()=>{const id=String(chapter.id);expanded.has(id)?expanded.delete(id):expanded.add(id);rendered='';render();};nameCell.append(toggle);
     const total=isCurrent?FusionTaskState.chapterTaskCount(chapter,current,data.run):kids.length;
     const count=el('td','',total?total+' 个':isCurrent?'读取中':chapter.has_points?'未取到':Number(chapter.clickcount)>0?'访问 '+chapter.clickcount+' 次':'未访问'),state=el('td');const stateBadge=badge(status);if(status==='pending'&&stateSummary.remaining!=null)stateBadge.textContent='待完成 '+stateSummary.remaining;state.append(stateBadge);tr.append(label,nameCell,count,state);body.append(tr);shown++;
     if(expanded.has(String(chapter.id))||onlyFailed){if(kids.length)kids.forEach((t,i)=>taskRow(t,t.index??i,chapter.id,'',true));else if(chapter.has_points){const hint=el('tr'),td=el('td','',isCurrent?'正在读取本章任务点…':'执行到该章时才会获取任务点');td.colSpan=4;hint.append(td);body.append(hint);}}
    }
   }else if(!homeworkOnly){const tasks=Object.values(data.taskRows||{});(tasks.length?tasks:data.tasks||[]).sort((a,b)=>(a._order||0)-(b._order||0)||(a.index||0)-(b.index||0)).forEach((t,i)=>taskRow(t,t.index??i,t.chapter_id,t.chapter||''));}
   homeworkRows.forEach((task,index)=>taskRow(task,task.index??index,'homework','课程作业'));
   if(homework&&!showHomework&&(!onlyFailed||homework.state!=='empty')){
    const prefix=homework.state==='verification'?'作业列表等待验证':homework.state==='failed'?'作业列表加载失败':'';
    const message=prefix&&!homework.message.startsWith(prefix)?prefix+' · '+homework.message:homework.message;
    note(message,homework.state);
   }
   if(!shown)note(onlyFailed?'当前课程没有失败项':hasQueue?'执行到章节后将显示任务点。':'队列为空，请先在控制面板添加课程。');
   summary.textContent=(data.course||'任务列表')+' · '+(modes[data.mode]||modes.task)+(onlyFailed?' · 只看失败':'')+(failures?' · 失败 '+failures:'')+(data.visit?.state==='running'?' · 正在补空章节访问次数':data.visit?.state==='failed'?' · 补空未完成，请查看日志':'');
  }
  async function refresh(force=false,index){
   // Keep the requested course while its response is pending. Polling must not
   // select the previous displayed course, and late responses cannot undo a click.
   if(index!==undefined){selectedIndex=index;selectedKey=pinned?data?.queueKeys?.[index]:undefined;}
   const request=++requestRevision,wanted=index===undefined?(pinned?selectedIndex??data?.queueIndex:undefined):index;
   let next;
   try{next=await bridge.getStarMonitor({uid,...(wanted===undefined?{}:{queueIndex:wanted,selectedKey}),force,knownRevision:data?.revision,knownIndex:data?.queueIndex});}
   catch(error){if(!alive||request!==requestRevision)return;throw error;}
   if(!alive||request!==requestRevision)return;
   if(next.notModified){
    if(scroll.scrollTop===0)restoreFollow();
    return;
   }
   const active=next.run?.active_index;
   if(next.run?.running&&Number.isInteger(active)&&active>=0){
    const executing=next.queueKeys?.[active]??active;
    if(followed!==executing){
     followed=executing;
     if(index===undefined&&pinned){pinned=false;if(next.queueIndex!==active)return refresh(false);}
    }
   }else followed=-1;
   if(pinned){
    const resolved=next.queueKeys?.[next.queueIndex];
    if(next.queue?.[next.queueIndex]?.pending_removal||selectedKey&&resolved!==selectedKey)pinned=false;
    selectedIndex=next.queueIndex;
    selectedKey=resolved;
   }
   if(next.run?.running&&next.run.active_index===next.queueIndex&&next.mode!=='homework'){
    const tree=FusionTaskState.fillChapterTasks(next.tree,next.currentChapter,next.tasks);
    if(tree!==next.tree)next={...next,tree};
   }
   // A completed video alone cannot certify the task result. Leave the
   // snapshot untouched and wait for a real result or a new running event.
   data=next.live?.some(t=>t.awaitingVideoResult)
    ?{...next,live:next.live.map(t=>t.awaitingVideoResult?{...t,status:'unverified'}:t)}:next;
   current=FusionTaskState.active(data);
   events.clear();
   for(const t of data.live||[])events.set(eventKey(t.chapter_id,t.index),t);
   onSnapshot?.(next);render();
  }
  renderRun();
  return {root,refresh,restoreFollow,get scrollTop(){return scroll.scrollTop;},setOnlyFailed(value){onlyFailed=value;rendered='';render();},jumpFailed(){if(!data)return false;for(const c of data.tree||[])if((c.tasks||[]).some((t,i)=>isFailed(currentStatus(t,t.index??i,c.id))))expanded.add(String(c.id));rendered='';render();const row=body.querySelector('[data-status="failed"]');if(!row)return false;scroll.scrollTop=Math.max(0,row.offsetTop-scroll.offsetTop-scroll.clientHeight/2);row.classList.remove('fusion-task-flash');void row.offsetWidth;row.classList.add('fusion-task-flash');return true;},visitEmpty:()=>action('visitEmpty'),get queueIndex(){return data?.queueIndex;},dispose(){alive=false;cancelAnimationFrame(followFrame);taskSizeObserver.disconnect();taskFollower.dispose();root.remove();data=null;}};
 }
 window.FusionStarMonitor={mount};
})();
