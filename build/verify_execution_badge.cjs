'use strict';
// Real Chromium rendering with local fixtures; no platform requests or account changes.
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),assert=require('node:assert/strict');
const source=path.resolve(__dirname,'..'),runtime=process.env.XBT_RUNTIME_ROOT,record=process.env.XBT_QA_ROOT;
if(!runtime||!record)throw Error('Set XBT_RUNTIME_ROOT and XBT_QA_ROOT');
const {chromium}=require(path.join(runtime,'ocs-lab/resources/app/node_modules/playwright-core'));
const report={checks:[],errors:[]};
const run={running:true,paused:false,stopping:false,active_index:0,task_index:0,task_total:2,task_name:'视频甲',active_label:'合成课程'};
const queue=[{course_id:'1',clazz_id:'2',label:'合成课程',status:'running',mode:'task',current_chapter:'37'}];
const tree=[{id:'36',label:'1',name:'已完成章节',has_points:true,tasks:[{name:'之前的视频',type:'video',done:true}]},{id:'37',label:'2',name:'当前章节',has_points:true,state:'running',tasks:[{name:'视频甲',type:'video',done:false},{name:'测验乙',type:'workid',done:false}]}];
const taskData={current_chapter:'37',course:'合成课程',chapters:tree,tasks:tree.flatMap(c=>c.tasks.map((t,index)=>({...t,index,chapter_id:c.id})))};
const server=http.createServer((req,res)=>{
 const url=new URL(req.url,'http://localhost'),name=url.pathname==='/'?'index.html':url.pathname.slice(1);
 if(url.pathname.startsWith('/api/')){
  const value=url.pathname==='/api/queue'?{items:queue}:url.pathname.endsWith('/tasks')?taskData:url.pathname.endsWith('/chapters')?{chapters:tree,course:'合成课程',unfinish_count:2}:url.pathname==='/api/run'?run:{ok:true,logged_in:true,name:'合成用户',items:[],courses:[],categories:[]};
  res.setHeader('Content-Type','application/json');res.end(JSON.stringify(value));return;
 }
 const file=path.resolve(source,'src/star-panel',name),base=path.resolve(source,'src/star-panel');
 if(!file.startsWith(base+path.sep)||!fs.existsSync(file)){res.writeHead(404).end();return;}
 res.setHeader('Content-Type',name.endsWith('.js')?'text/javascript':name.endsWith('.css')?'text/css':'text/html');
 let body=fs.readFileSync(file);if(name==='app.js')body=body.toString()+'\nglobalThis.__qa={S,onEvent,refreshTasks,refreshProgress,get progress(){return progressRead;},get settled(){return _tasksInFlight;}};';res.end(body);
});

async function verifyTaskBoundaries(page,monitor){
 const {StarMonitor}=require('../src/fusion/star-monitor.cjs');
 const uid='synthetic',owner={uid,port:1,loggedIn:true,enhanced:true};
 const bridge=new StarMonitor({runtimes:new Map([[uid,owner]]),async request(_,method,url){
  assert.equal(method,'GET');
  if(url==='/api/queue')return structuredClone({items:queue});
  if(url==='/api/run')return {...run};
  if(url==='/api/integration/monitor-progress')return {revision:1};
  if(url.endsWith('/tasks'))return structuredClone(taskData);
  if(url.endsWith('/chapters'))return structuredClone({chapters:tree});
  throw Error('Unexpected local fixture read '+url);
 }});
 // Both views use the same synthetic course and real display and event logic.
 Object.assign(run,{running:false,active_index:0,task_index:-1,task_name:'',task_total:2,paused:false,stopping:false});
 queue.splice(0,queue.length,{course_id:'1',clazz_id:'2',label:'合成课程',mode:'task',current_chapter:'37',status:'ready'});
 tree.splice(0,tree.length,
  {id:'36',label:'1',name:'目录',has_points:true,finished:'false',tasks:[]},
  {id:'37',label:'2',name:'任务',has_points:true,tasks:[{name:'视频甲',type:'video',done:'false'},{name:'视频乙',type:'video',local_done:'0'}]});
 Object.assign(taskData,{current_chapter:'37',chapters:tree,tasks:tree[1].tasks.map((t,index)=>({...t,index,chapter_id:'37'}))});
 await page.reload();await page.waitForFunction(()=>!!window.__qa);await page.evaluate(()=>__qa.settled);
 await monitor.exposeFunction('readMonitor',request=>bridge.snapshot(request));
 await monitor.evaluate(()=>{
  window.view?.dispose();
  window.view=FusionStarMonitor.mount({host:document.getElementById('host'),uid:'synthetic',bridge:{getStarMonitor:readMonitor}});
 });
 const send=async(type,payload)=>{
  bridge.observe(owner,structuredClone({type,payload}));
  await page.evaluate(async({type,payload})=>{__qa.onEvent(type,payload);await __qa.settled;},{type,payload});
  await monitor.evaluate(()=>view.refresh());
 };
 const inspect=async()=>({
  panel:await page.evaluate(()=>({marked:[...document.querySelectorAll('tr.kid[data-fusion-current-task=true]')].map(t=>t.cells[1].textContent.trim()),
    chapters:[...document.querySelectorAll('tr.chap')].map(t=>t.cells[3].textContent.trim())})),
  monitor:await monitor.evaluate(()=>({marked:[...document.querySelectorAll('tr[data-current-task=true]')].map(t=>t.cells[1].textContent.trim()),
    chapters:[...document.querySelectorAll('tr.fusion-task-chapter')].map(t=>t.cells[3].textContent.trim())}))
 });
 const snapshot=()=>send('snapshot',{session:{logged_in:true},courses:[],queue,run});
 await snapshot();
 const malformed=await inspect();
 tree[1].tasks.forEach(t=>{delete t.done;delete t.local_done;});
 taskData.tasks=tree[1].tasks.map((t,index)=>({...t,index,chapter_id:'37'}));
 const restart=[];
 for(const stop of ['run.done','run.state']){
  Object.assign(run,{running:true,task_index:0,task_name:'视频甲'});
  await snapshot();
  await send('task.event',{queue_index:0,chapter_id:'37',index:0,name:'视频甲',status:'running'});
  await send('integration.progress',{revision:2+restart.length*2,video:{queue_index:0,chapter_id:'37',task_index:0,name:'视频甲',active:true,completed:false,current_seconds:52,duration_seconds:61}});
  const media=()=>monitor.locator('[data-progress-kind=video]').getAttribute('aria-label');
  const before=await inspect(),playing=await media();
  run.running=false;
  await send(stop,stop==='run.state'?run:{});
  const stopped=await inspect();
  Object.assign(run,{running:true,task_index:1,task_name:'视频乙'});
  await send('run.state',run);
  const after=await inspect(),history=await media();
  await send('integration.progress',{revision:3+restart.length*2,video:{queue_index:0,chapter_id:'37',task_index:1,name:'视频乙',active:true,completed:false,current_seconds:0,duration_seconds:100}});
  restart.push({stop,before,stopped,after,playing,history,resumed:await media()});
 }
 report.boundaries={malformed,restart};
 // A new queue revision may repeat the preceding active video unchanged.
 const delayed=[];
 let revision=10;
 const task=(index,name,chapter_id='37')=>send('task.event',{queue_index:0,chapter_id,index,name,status:'running'});
 const progress=(task_index,name,current_seconds=task_index?0:52)=>send('integration.progress',{revision:++revision,
  video:{queue_index:0,chapter_id:'37',task_index,name,active:true,completed:false,current_seconds,duration_seconds:100}});
 const media=()=>monitor.locator('[data-progress-kind=video]').getAttribute('aria-label');
 for(const stop of ['run.done','run.state']){
  Object.assign(run,{running:true,task_index:0,task_name:'视频甲'});
  await send('run.state',run);await task(0,'视频甲');await progress(0,'视频甲');
  run.running=false;await send(stop,stop==='run.state'?run:{});
  Object.assign(run,{running:true,task_index:1,task_name:'视频乙'});
  await send('run.state',run);await task(1,'视频乙');
  await progress(0,'视频甲');
  const history=await media();
  await task(0,'视频甲');await progress(1,'视频乙');
  delayed.push({stop,history,resumed:await media(),...await inspect()});
 }
 // Stopping after a handoff must not erase the earlier positions. Use a
 // separate course per case, then confirm a real retry of the first task.
 const replay=[];
 for(const stop of ['run.done','run.state'])for(const result of ['ok','missing']){
  queue[0].course_id=String(++revision);
  Object.assign(run,{running:true,task_index:0,task_name:'视频甲'});
  await snapshot();await task(0,'视频甲');await progress(0,'视频甲');
  if(result==='ok')await send('task.event',{queue_index:0,chapter_id:'37',index:0,name:'视频甲',status:result});
  Object.assign(run,{task_index:1,task_name:'视频乙'});
  await send('run.state',run);await task(1,'视频乙');await progress(1,'视频乙');
  run.running=false;await send(stop,stop==='run.state'?run:{});
  run.running=true;await send('run.state',run);await task(1,'视频乙');await progress(1,'视频乙',60);
  await task(0,'视频甲');
  const lateTask={...await inspect(),media:await media()};
  await progress(0,'视频甲');
  await send('run.state',run);
  const label=()=>monitor.locator('.fusion-progress-row').first().textContent();
  const lateMedia={...await inspect(),media:await media(),label:await label(),header:await page.locator('#runInfo').innerText()};
  await progress(1,'视频乙',77);
  const nextSample=await label();
  Object.assign(run,{task_index:0,task_name:'视频甲'});
  await send('run.state',run);await progress(0,'视频甲');
  const retry={...await inspect(),media:await media(),label:await label()};
  replay.push({stop,result,lateTask,lateMedia,nextSample,retry});
 }
 report.boundaries.replay=replay;
 for(const row of replay){
  assert.deepEqual([row.lateTask.media,row.lateMedia.media,row.retry.media],['当前视频','当前视频','当前视频']);
  assert.match(row.lateMedia.label,/视频乙.*60%/);
  assert.match(row.nextSample,/视频乙.*77%/);
  assert.match(row.retry.label,/视频甲.*52%/);
  assert.match(row.lateMedia.header,/视频乙/);
  for(const view of ['panel','monitor']){
   assert.deepEqual(row.lateTask[view].marked,['视频乙']);
   assert.deepEqual(row.lateMedia[view].marked,['视频乙']);
   assert.deepEqual(row.retry[view].marked,['视频甲']);
  }
 }
 report.checks.push('both windows retain the resumed task across delayed reports and accept confirmed retries');
 tree.push({id:'38',label:'3',name:'下一章',has_points:true,tasks:[{name:'视频丙',type:'video'}]});
 taskData.tasks=tree.flatMap(c=>c.tasks.map((t,index)=>({...t,index,chapter_id:c.id})));
 queue[0].current_chapter=taskData.current_chapter='38';
 await send('queue.item',{index:0,item:queue[0]});
 Object.assign(run,{task_index:0,task_name:'视频丙',task_total:1});
 await send('run.state',run);await task(0,'视频丙','38');
 await task(0,'视频甲');await send('run.state',run);
 const cross=await inspect();
 // Return to chapter 37 after a detour, with and without the predecessor's end event.
 const revisits=[];
 for(const result of ['ok','missing']){
  queue[0].course_id=String(++revision);
  const play=async(chapter,index,name)=>{
   queue[0].current_chapter=taskData.current_chapter=chapter;
   Object.assign(run,{running:true,task_index:index,task_name:name,task_total:chapter==='37'?2:1});
   await snapshot();await task(index,name,chapter);
  };
  await play('37',0,'视频甲');await progress(0,'视频甲',23);
  if(result==='ok')await send('task.event',{queue_index:0,chapter_id:'37',index:0,name:'视频甲',status:result});
  await play('37',1,'视频乙');await progress(1,'视频乙',42);
  await play('38',0,'视频丙');
  await play('37',1,'视频乙');
  run.running=false;await send('run.done',{});
  await play('37',1,'视频乙');await progress(1,'视频乙',68);
  if(result==='missing')await task(0,'视频甲');
  await progress(0,'视频甲',23);await send('run.state',run);
  const read=async()=>({...await inspect(),label:await monitor.locator('.fusion-progress-row').first().textContent()});
  const late=await read();
  await progress(1,'视频乙',79);
  const advanced=await read();
  await play('37',0,'视频甲');await progress(0,'视频甲',11);
  revisits.push({result,late,advanced,retry:await read()});
 }
 report.boundaries.revisits=revisits;
 for(const row of revisits){
  assert.match(row.late.label,/当前视频.*视频乙.*68%/);
  assert.match(row.advanced.label,/当前视频.*视频乙.*79%/);
  assert.match(row.retry.label,/当前视频.*视频甲.*11%/);
  for(const view of ['panel','monitor']){
   assert.deepEqual(row.late[view].marked,['视频乙']);
   assert.deepEqual(row.advanced[view].marked,['视频乙']);
   assert.deepEqual(row.retry[view].marked,['视频甲']);
  }
 }
 report.checks.push('both windows retain the resumed task after revisiting a chapter, including a missing end event');
 // A course may be re-enqueued with identical queue, chapter and task indices.
 // Its first media sample can arrive before the runner snapshot.
 const readded=[];
 for(const pending of [false,true]){
  queue[0].course_id=String(++revision);
  const enter=async(chapter,index,name)=>{
   queue[0].current_chapter=taskData.current_chapter=chapter;
   Object.assign(run,{running:true,task_index:index,task_name:name,task_total:chapter==='37'?2:1});
   await snapshot();await task(index,name,chapter);
  };
  await enter('37',0,'视频甲');await progress(0,'视频甲',23);
  await enter('37',1,'视频乙');await progress(1,'视频乙',42);
  await enter('38',0,'视频丙');
  run.running=false;await send('run.done',{});
  if(pending)await send('queue.item',{index:0,item:{pending_removal:true}});
  const [original]=queue.splice(0,1);
  await send('queue.changed',{items:queue});
  queue.push({...original,current_chapter:'37'});taskData.current_chapter='37';
  await send('queue.changed',{items:queue});
  await progress(1,'视频乙',68);
  Object.assign(run,{running:true,task_index:1,task_name:'视频乙',task_total:2});
  await send('run.state',run);await task(1,'视频乙');
  const read=async()=>({...await inspect(),label:await monitor.locator('.fusion-progress-row').first().textContent()});
  await progress(0,'视频甲',23);const media=await read();
  await task(0,'视频甲');await progress(0,'视频甲',23);const same=await read();
  await task(0,'视频丙','38');
  await send('integration.progress',{revision:++revision,video:{queue_index:0,chapter_id:'38',task_index:0,
   name:'视频丙',active:true,completed:false,current_seconds:31,duration_seconds:100}});
  const other=await read();
  await enter('37',0,'视频甲');await progress(0,'视频甲',11);
  const retry=await read();
  readded.push({pending,media,same,other,retry});
  for(const state of [media,same,other]){
   assert.match(state.label,/当前视频.*视频乙.*68%/);
   for(const view of ['panel','monitor'])assert.deepEqual(state[view].marked,['视频乙']);
  }
  assert.match(retry.label,/当前视频.*视频甲.*11%/);
  for(const view of ['panel','monitor'])assert.deepEqual(retry[view].marked,['视频甲']);
 }
 report.boundaries.readded=readded;
 report.checks.push('both windows keep fresh progress after re-enqueue and allow a confirmed retry');

 // A stopped worker can return either zero, -1, or its last index.
 const selected=async()=>[await page.evaluate(()=>__qa.S.taskIndex),await monitor.evaluate(()=>view.queueIndex)];
 const choices=[];
 for(const endIndex of [0,-1,1]){
  queue.splice(0,queue.length,...['A','B','C'].map(label=>({label,course_id:'1',clazz_id:label,current_chapter:'38',mode:'task'})));
  Object.assign(run,{running:true,active_index:1,active_label:'B'});
  await snapshot();const before=await selected();
  Object.assign(run,{running:false,active_index:endIndex,active_label:'',task_index:-1,task_name:''});
  await send('run.state',run);await send('run.done',{});const stopped=await selected();
  [queue[1],queue[2]]=[queue[2],queue[1]];await send('queue.changed',{items:queue});
  choices.push({endIndex,before,stopped,reordered:await selected()});
 }
 Object.assign(report.boundaries,{delayed,cross,choices});
 for(const row of delayed){
  assert.deepEqual([row.history,row.resumed],['上次视频','当前视频']);
  for(const view of ['panel','monitor'])assert.deepEqual(row[view].marked,['视频乙']);
 }
 for(const view of ['panel','monitor'])assert.deepEqual(cross[view].marked,['视频丙']);
 for(const row of choices)assert.deepEqual([row.before,row.stopped,row.reordered],[[1,1],[1,1],[2,2]]);
 report.checks.push('delayed media and task events after restart, chapter handoff and idle queue reorder');

 for(const row of restart)assert.deepEqual([row.playing,row.history,row.resumed],['当前视频','上次视频','当前视频']);
 for(const window of ['panel','monitor']){
  assert.match(malformed[window].chapters[0],/待完成|待执行/);
  assert.match(malformed[window].chapters[1],/待完成 2/);
  for(const row of restart){
   assert.deepEqual(row.before[window].marked,['视频甲']);
   assert.deepEqual(row.stopped[window].marked,[]);
   assert.deepEqual(row.after[window].marked,['视频乙'],window+' must not revive an obsolete marker after '+row.stop);
  }
 }
 report.checks.push('both task views reject malformed completion flags and drop stale running markers after a restart');
}


async function verifyLateTask(page) {
 queue[0].lazy=true;
 Object.assign(tree[1],{state:'running',jobcount:2,tasks:[{name:'视频甲',type:'video'},{name:'测验乙',type:'workid'}]});
 taskData.tasks=tree.flatMap(c=>c.tasks.map((t,index)=>({...t,index,chapter_id:c.id})));
 await page.reload();await page.waitForFunction(()=>!!window.__qa);
 const samples=await page.evaluate(async({run,queue})=>{
  const emit=__qa.onEvent,items=[];
  const old={queue_index:0,chapter_id:'37',index:0,name:'视频甲'};
  const next={...old,index:1,name:'测验乙'},runner={...run,task_index:1,task_name:next.name};
  const rows=()=>[...document.querySelectorAll('tr.kid[data-fusion-current-task="true"]')].map(t=>t.cells[1].textContent.trim());
  for(const order of ['DTR','DRT','DR','R','T'])for(const status of ['running','paused','stopping']){
   emit('run.state',{...run,running:false});
   emit('snapshot',{session:{logged_in:true},courses:[],queue,run});
   await __qa.refreshTasks();await __qa.settled;
   emit('task.event',{...old,status:'running'});
   for(const event of order){
    if(event==='D')emit('task.event',{...old,status:'ok'});
    if(event==='T')emit('task.event',{...next,status:'running'});
    if(event==='R')emit('run.state',runner);
   }
   await __qa.settled;
   emit('task.event',{...old,status});await __qa.settled;
   const late=rows(),header=document.querySelector('#runInfo').textContent;
   const outcome=__qa.S.live['0:37:0']?.status;
   emit('run.state',runner);await __qa.settled;
   const repeated=rows();
   emit('run.state',run);emit('task.event',{...old,status:'running'});await __qa.settled;
   items.push({order,status,late,header,outcome,repeated,retry:rows()});
  }
  return items;
 },{run,queue});
 for(const row of samples){
  assert.deepEqual(row.late,['测验乙'],JSON.stringify(row));
  assert.match(row.header,/本章 2\/2 · 测验乙/);
  assert.deepEqual(row.repeated,row.late);
  if(row.order.includes('D'))assert.equal(row.outcome,'ok');
  assert.deepEqual(row.retry,['视频甲']);
 }
 report.checks.push({scenario:'late task events cannot seize the active row or undo its predecessor, confirmed retries work',samples});
}

async function verifyRunningTitle(page,record){
 const probe=await page.evaluate(async({run,queue})=>{
  const {onEvent}=__qa;
  const current={...run,active_label:'控制理论与仿真 · 第 24/26 章',
   task_name:'5.4.2 开环零极点分布对系统性能的影响.mp4',task_total:3,task_index:1};
  onEvent('snapshot',{session:{logged_in:true},queue,courses:[],run:current});
  await __qa.settled;
  onEvent('status.action',{category:'人脸',text:'人脸探测：页面 775 字节，uuid=无，qrcEnc=无，二维码图片=无'});
  const title=document.getElementById('runInfo');
  return {text:title.textContent,tooltip:title.title,status:document.getElementById('statusText').textContent};
 },{run,queue});
 const dimensions=[];
 for(const width of [1186,960,760,420,360]){
  await page.setViewportSize({width,height:784});
  const layout=await page.evaluate(()=>{
   const info=document.querySelector('#runInfo'),bar=document.querySelector('.statusbar');

   const boxes=['#runInfo','#btnRunPause','#btnRunStop'].map(s=>document.querySelector(s).getBoundingClientRect());
   return {visible:info.clientWidth>=info.scrollWidth&&info.clientHeight+1>=info.scrollHeight,
    buttons:boxes.every(b=>b.width>0&&b.x>=0&&b.right<=innerWidth+.5&&b.bottom<=bar.getBoundingClientRect().bottom+.5),
    width:info.clientWidth,fullWidth:info.scrollWidth,height:info.clientHeight,fullHeight:info.scrollHeight};
  });
  dimensions.push({viewport:width,...layout});
  if(width===1186)await page.locator('.statusbar').screenshot({path:path.join(record,'running-title.png')});
 }
 await page.setViewportSize({width:1500,height:900});
 fs.writeFileSync(path.join(record,'running-title.json'),JSON.stringify({probe,dimensions},null,2));
 assert(dimensions.every(d=>d.buttons&&d.visible),JSON.stringify(dimensions));
 assert.match(probe.text,/5\.4\.2/);assert.equal(probe.tooltip,probe.text);
 assert.doesNotMatch(probe.status,/uuid|qrcEnc/);
 report.checks.push('running title fits long media names and keeps controls visible at five window widths');
}

async function verifyProgress(page) {
 const observed=await page.evaluate(async({run,queue})=>{
  const {S,onEvent,refreshProgress}=__qa;
  const fetchOrig=window.fetch,timeoutOrig=window.setTimeout,clearOrig=window.clearTimeout;
  const urls=[],timers=new Map(),card=()=>document.querySelector('#queueList .row .sub').textContent.trim();
  let done=74,held,offline=false;
  window.fetch=async(url,opt)=>{
   if(!url.startsWith('/api/progress'))return fetchOrig(url,opt);
   urls.push(url);
   const value=offline||{courses:{2:{job_count:83,job_finish_count:done,job_rate:Math.round(100*done/83)}}};
   if(held)await held;
   return Response.json(value);
  };
  try{
   await __qa.progress;
   onEvent('snapshot',{session:{logged_in:true},courses:[],queue,run});
   await __qa.progress;await __qa.settled;
   const start=card();urls.length=0;
   window.setTimeout=(fn,delay,...args)=>{
    if(delay<50000||delay>60000)return timeoutOrig(fn,delay,...args);
    const id=Symbol();timers.set(id,fn);return id;
   };
   window.clearTimeout=id=>{if(!timers.delete(id))clearOrig(id);};
   const end=status=>onEvent('task.event',{queue_index:0,chapter_id:'37',index:0,name:'视频甲',status});
   end('cancelled');end('failed');
   const failures=timers.size;
   end('ok');end('ok');end('done');
   const pending=[timers.size,urls.length,card()];
   done=75;
   for(const fn of timers.values())fn();timers.clear();
   await __qa.progress;
   const after=card();
   const tick=async()=>{
    const due=[...timers.values()];timers.clear();
    for(const fn of due)fn();
    await __qa.progress;
   };
   // The first forced read can still be old, even after a successful task event.
   end('ok');await tick();
   const stale=[timers.size,card()];
   done=76;await tick();
   const retry=[timers.size,card()];
   end('ok');offline={courses:{other:{job_count:2,job_finish_count:2,job_rate:100}}};await tick();
   const absent=[timers.size,card()];
   offline=false;await tick();
   const capped=[timers.size,card()];
   const kept=[];
   for(offline of [{error:'offline'},{courses:{}},{courses:{2:{job_finish_count:0}}}]){
    await refreshProgress(true);kept.push(card());
   }
   offline=false;
   const cancelled=[];
   for (const [event,data] of [['session.changed',{logged_in:true,offline:true}],['run.state',{...run,stopping:true}]]) {
    end('ok');await tick();
    const before=timers.size;
    onEvent(event,data);
    cancelled.push([before,timers.size,card()]);
    onEvent('session.changed',{logged_in:true});
    onEvent('run.state',run);
   }
   let release;held=new Promise(resolve=>release=resolve);
   const read=refreshProgress(false);
   end('ok');done=77;onEvent('run.done',{});
   release();held=null;await read;
   return {start,failures,pending,after,stale,retry,absent,capped,kept,cancelled,final:card(),urls,timers:timers.size};
  }finally{window.fetch=fetchOrig;window.setTimeout=timeoutOrig;window.clearTimeout=clearOrig;}
 },{run,queue});
 assert.match(observed.start,/平台已完成 74\/83/);
 assert.equal(observed.failures,0);
 assert.deepEqual(observed.pending,[1,0,observed.start]);
 assert.match(observed.after,/平台已完成 75\/83/);
 assert.equal(observed.stale[0],1,'unchanged platform counts get one deferred recheck');
 assert.match(observed.stale[1],/75\/83.*待核对/);
 assert.equal(observed.retry[0],0);assert.match(observed.retry[1],/平台已完成 76\/83/);
 assert.doesNotMatch(observed.retry[1],/待核对/);
 assert.equal(observed.absent[0],1);assert.match(observed.absent[1],/76\/83.*待核对/);
 assert.deepEqual(observed.capped,observed.retry,'unchanged or absent rows do not poll indefinitely');
 assert.deepEqual(observed.kept,Array(3).fill(observed.retry[1]));
 assert.deepEqual(observed.cancelled,Array(2).fill([1,0,observed.retry[1]]));
 assert.match(observed.final,/平台已完成 77\/83/);
 assert.equal(observed.timers,0);
 assert.deepEqual(observed.urls,[...Array(10).fill('/api/progress?refresh=1'),'/api/progress','/api/progress?refresh=1']);
 report.checks.push({scenario:'coalesced platform reads without run.state, offline fallback and in-flight stop',observed});
}

// The queue, task event and runner snapshot are independent notifications.
// Only wait for reads requested by the panel itself after the handoff.
async function verifyChapterAdvance(page,order,count,delayOld=false,lag=''){
 const frames=await page.evaluate(async({order,count,delayOld,lag})=>{
  const {onEvent,refreshTasks}=__qa,original=window.fetch;
  const chapter=(id,n)=>({id,label:id,name:'章节'+id,jobcount:n,has_points:true,
   tasks:Array.from({length:n},(_,index)=>({chapter_id:id,index,name:id+'-'+index,type:'video',finished:id==='7.1'&&index<3}))});
  const a=chapter('7.1',4),b=chapter('8.1',count);
  const item={course_id:'change-'+order+'-'+lag,clazz_id:'2',mode:'task',status:'running',label:'换章',current_chapter:a.id,lazy:true,task_count:4};
  const previous={running:true,active_index:0,task_index:3,task_total:4,task_name:'7.1-3'};
  const next={...previous,task_index:0,task_total:count,task_name:'8.1-0'};
  const view=()=>({header:document.querySelector('#runInfo').textContent,
    visible:document.querySelector('#ringBar').getAttribute('visibility'),
    target:Number(document.querySelector('#ringBar').getAttribute('stroke-dashoffset')),
    offset:parseFloat(getComputedStyle(document.querySelector('#ringBar')).strokeDashoffset),
    active:[...document.querySelectorAll('.kid[data-fusion-current-task=true] .txt')].map(t=>t.textContent),
    loading:document.querySelector('.kid[data-fusion-current-task=true] .col-type')?.textContent==='详情加载中',
    missing:document.querySelector('#taskBody').textContent.includes('还没执行到这一章')});
  let active=a,hold=false,release,retry;
  await __qa.settled;
  const originalTimeout=window.setTimeout;
  if(lag==='both')window.setTimeout=(fn,delay,...args)=>{
   if(delay!==5000)return originalTimeout(fn,delay,...args);
   retry=fn;
   return -1;
  };
  window.fetch=async(url,opt)=>{
   if(url==='/api/queue/0/tasks'){
    const flat=lag==='tasks'||lag==='both'?a:active;
    const response=Response.json({current_chapter:flat.id,tasks:flat.tasks,chapters:[a,b]});
    if(hold){hold=false;await new Promise(resolve=>release=resolve);}
    return response;
   }
   if(url==='/api/queue/0/chapters'){
    const tasks=active===a||lag==='tree'||lag==='both'?[]:lag==='tail'?b.tasks.slice(1):lag==='head'?b.tasks.slice(0,1):b.tasks;
    return Response.json({chapters:[a,{...b,tasks}]});
   }
   return original(url,opt);
  };
  try{
   onEvent('snapshot',{queue:[item],run:previous,courses:[],session:{logged_in:true}});
   onEvent('run.state',previous);
   await __qa.settled;
   const frames=[view()];
   // The delayed run also omits the final event for the previous task.
   onEvent('task.event',{...a.tasks[3],queue_index:0,status:delayOld?'running':'server_done'});
   a.tasks[3].finished=true;
   if(delayOld){hold=true;refreshTasks();}
   active=b;
   for(const type of order){
    if(type==='Q')onEvent('queue.item',{index:0,item:{current_chapter:b.id,task_count:count}});
    if(type==='T')onEvent('task.event',{...b.tasks[0],queue_index:0,status:'running'});
    if(type==='Z')onEvent('run.state',{...next,task_index:-1,task_name:''});
    if(type==='R')onEvent('run.state',next);
    frames.push(view());
    if(!delayOld){await __qa.settled;frames.push(view());}
   }
   release?.();await __qa.settled;
   frames.push(view());
   if(lag==='both'){
    lag='';
    if(!retry)throw Error('No pending task detail retry');
    retry();
    await __qa.settled;
    frames.push(view());
   }
   // A real handoff delivered completion and the next running row before
   // the new run header. Inspect both intermediate frames before the repaint.
   onEvent('task.event',{...b.tasks[0],queue_index:0,status:'ok'});
   const completed=view();
   onEvent('task.event',{...b.tasks[1],queue_index:0,status:'running'});
   const ahead=view();
   onEvent('run.state',{...next,task_index:1,task_name:'8.1-1'});
   const ready=view();
   // The final event and next running event can both be lost across a reset.
   b.tasks[1].finished=true;
   onEvent('run.state',{...next,task_index:-1,task_name:'',task_total:0});
   onEvent('run.state',{...next,task_index:2,task_name:'8.1-2'});
   await __qa.settled;
   const recovered=view();
   return {handoff:frames,completed,ahead,ready,recovered};
  }finally{release?.();window.fetch=original;window.setTimeout=originalTimeout;}
 },{order,count,delayOld,lag});
 assert.deepEqual(frames.handoff[0].active,['7.1-3']);
 for(const frame of frames.handoff.slice(1)){
  assert.doesNotMatch(frame.header,/本章 0\//);
  assert.doesNotMatch(frame.header,/第 2\/2 章.*7\.1-|第 1\/2 章.*8\.1-/);
  assert.ok(!frame.missing&&frame.active.every(name=>name==='8.1-0'),JSON.stringify(frame));
 }
 const last=frames.handoff.at(-1);
 if(lag==='both'){
  const pending=frames.handoff.at(-2);
  assert.deepEqual(pending.active,['8.1-0']);
  assert.equal(pending.loading,true);
  assert.equal(pending.header,last.header);
  assert.equal(last.loading,false);
 }
 assert.deepEqual(last.active,['8.1-0']);
 assert.ok(last.header.includes('第 2/2 章 · 本章 1/'+count+' · 8.1-0'));
 assert.ok(Math.abs(last.offset-94.2*(1-1/count))<0.02,'ring must not animate from the preceding chapter');
 assert.deepEqual(frames.completed.active,[]);
 assert.doesNotMatch(frames.completed.header,/8\.1-0/);
 assert.deepEqual(frames.ahead.active,['8.1-1']);
 assert.equal(frames.ahead.header,frames.ready.header,'a running row and its header must change together');
 assert.equal(frames.ahead.visible,'visible');
 assert.ok(Math.abs(frames.ahead.target-94.2*(1-2/count))<0.01);
 assert.match(frames.ready.header,/本章 2\/\d+ · 8\.1-1/);
 assert.deepEqual(frames.recovered.active,['8.1-2']);
 assert.ok(frames.recovered.header.endsWith('本章 3/'+count+' · 8.1-2'));
 report.checks.push({scenario:'automatic chapter change',order,count,delayOld,lag});
}
(async()=>{let browser;try{
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 browser=await chromium.launch({executablePath:path.join(runtime,'ocs-lab/resources/bin/chrome/chrome/chrome.exe'),headless:true,args:['--no-proxy-server']});
 const page=await browser.newPage({viewport:{width:1500,height:900}});page.on('pageerror',e=>report.errors.push(e.message));
 await page.addInitScript(()=>window.WebSocket=class{close(){}});await page.goto('http://127.0.0.1:'+server.address().port+'/#t=synthetic');await page.waitForFunction(()=>!!window.__qa);
 await page.evaluate(async({run,queue})=>{__qa.onEvent('snapshot',{session:{logged_in:true,name:'合成用户'},courses:[],queue,run});await __qa.refreshTasks();},{run,queue});
 const chapter=page.locator('tr.chap[data-cid="37"]'),task=page.locator('tr.kid[data-fusion-current-task="true"]');
 const queueBadge=page.locator('#queueList .row[data-i="0"] > .pill');
 assert.equal(await queueBadge.innerText(),'执行中');
 assert.equal(await chapter.getAttribute('data-fusion-current'),'true');
 assert.match(await chapter.textContent(),/执行中/);assert.match(await task.textContent(),/视频甲.*执行中/);report.checks.push('reopen snapshot without historical task events shows current chapter and task');
 for(const [state,expected] of [[{paused:true},'已暂停'],[{},'执行中'],[{stopping:true},'正在停止']]){
  const retained=await page.evaluate(next=>{
   const row=document.querySelector('#queueList .row[data-i="0"]');
   __qa.onEvent('run.state',next);
   return row.isConnected;
  },{...run,...state});
  assert.ok(retained,'run.state should preserve the queue row during drag');
  assert.equal(await queueBadge.innerText(),expected);
  assert.equal(await page.locator('#runState').innerText(),expected);
  assert.ok((await task.textContent()).includes(expected));
  await page.evaluate(()=>__qa.onEvent('queue.item',{index:0,item:{status:'running',current_chapter:'37'}}));
  assert.equal(await queueBadge.innerText(),expected,'a stale queue update must not override run.state');
 }
 report.checks.push('queue, task and header stay synchronized across pause, resume, stopping and stale queue events without replacing rows');
 const inactive=await page.evaluate(()=>{
  __qa.onEvent('run.done',{});
  const current=document.querySelectorAll('tr.chap[data-fusion-current="true"], tr.kid[data-fusion-current-task="true"]').length;
  const badge=()=>document.querySelector('#queueList .row[data-i="0"] > .pill').innerText;
  const stale=badge();
  __qa.onEvent('queue.item',{index:0,item:{status:'stopped'}});
  return {current,stale,stopped:badge()};
 });
 assert.deepEqual(inactive,{current:0,stale:'待执行',stopped:'已中断'});
 report.checks.push('run.done immediately clears stale highlights while preserving the terminal queue status');
 await page.evaluate(async({run,queue})=>{__qa.onEvent('snapshot',{session:{logged_in:true,name:'合成用户'},courses:[],queue,run});await __qa.refreshTasks();},{run,queue});
 await page.evaluate(run=>__qa.onEvent('run.state',{...run,task_index:1,task_name:'测验乙'}),run);
 assert.match(await task.textContent(),/测验乙.*执行中/);assert.equal(await page.locator('tr.kid[data-status="running"]').count(),1);report.checks.push('same chapter next task updates from run snapshot alone');
 await page.evaluate(()=>__qa.onEvent('task.event',{queue_index:0,chapter_id:'37',index:1,name:'测验乙',status:'ok'}));
 assert.equal(await page.locator('tr.kid[data-status="running"]').count(),0);report.checks.push('completion event removes running badge');
 await page.evaluate(()=>__qa.onEvent('run.done',{}));assert.equal(await page.locator('#runState').innerText(),'空闲');
 await page.evaluate(async({run,queue})=>{__qa.S.live={};__qa.onEvent('snapshot',{session:{logged_in:true,name:'合成用户'},courses:[],queue,run});await __qa.refreshTasks();},{run,queue});
 for(const width of [980,1500]){
  await page.setViewportSize({width,height:900});
  // The row can be re-created between a locator lookup and a layout read.
  // Check the current row and its badge together in one animation frame.
  await page.waitForFunction(()=>{
   const rows=document.querySelectorAll('tr.kid[data-fusion-current-task="true"]');
   const row=rows[0];
   return rows.length===1&&row.isConnected&&/视频甲.*执行中/.test(row.textContent)&&
    row.getBoundingClientRect().width>0&&row.getBoundingClientRect().height>0&&getComputedStyle(row).visibility==='visible';
  },null,{timeout:3000});
 }
 await page.locator('#taskColumn').screenshot({path:path.join(record,'synthetic-execution-badge.png')});
 for(const reconnect of [true,false]){
  tree[1].tasks[0].finished=true;
  await page.evaluate(async({run,queue,reconnect})=>{
   const emit=__qa.onEvent;
   const row={queue_index:0,chapter_id:'37'};
   emit('run.state',run);
   emit('task.event',{...row,index:0,status:'running'});
   const next={...run,task_index:1,task_name:'测验乙'};
   if(reconnect)emit('snapshot',{session:{logged_in:true},courses:[],queue,run:next});
   else{emit('task.event',{...row,index:1,status:'running'});emit('run.state',next);}
  },{run,queue,reconnect});
  await page.waitForFunction(()=>[...document.querySelectorAll('tr.kid')].some(row=>row.textContent.includes('视频甲')&&row.dataset.status==='done'),null,{timeout:3000});
  assert.match(await task.textContent(),/测验乙.*执行中/);
  await page.evaluate(()=>__qa.onEvent('task.event',{queue_index:0,chapter_id:'37',index:1,status:'ok'}));
  assert.equal(await page.locator('tr.kid[data-status="running"]').count(),0);
 }
 delete tree[1].tasks[0].finished;
 report.checks.push('missing completion before a new task or reconnect cannot revive the old task');
 report.checks.push('reconnect and two window widths retain visible execution status');
 await verifyChapterAdvance(page,'QRT',5);
 await verifyChapterAdvance(page,'QZRT',6);
 await verifyChapterAdvance(page,'TRQ',4);
 await verifyChapterAdvance(page,'RTQ',4,true);
 for(const lag of ['tasks','tree','head','tail','both'])await verifyChapterAdvance(page,'TRQ',3,false,lag);
 await verifyChapterAdvance(page,'RTQ',4,false,'both');
 const monitor=await browser.newPage();await monitor.setContent('<main id="host"></main>');monitor.on('pageerror',e=>report.errors.push(e.message));
 for(const name of ['scroll-follow.js','task-state.js'])await monitor.addScriptTag({path:path.join(source,'src/star-panel',name)});
 await monitor.addScriptTag({path:path.join(source,'src/fusion/star-monitor-ui.js')});
 await monitor.evaluate(async({run,queue,tree})=>{window.fixture={queue,run,tree,currentChapter:'37',queueIndex:0,live:[],mode:'task'};window.view=FusionStarMonitor.mount({host:document.getElementById('host'),uid:'synthetic',bridge:{getStarMonitor:async()=>structuredClone(fixture)},onError:e=>{throw e;}});await view.refresh();},{run,queue,tree});
 assert.match(await monitor.locator('[data-current-task="true"]').innerText(),/视频甲.*执行中/);
 await monitor.evaluate(async()=>{fixture.run.paused=true;await view.refresh();});assert.match(await monitor.locator('[data-current-task="true"]').innerText(),/已暂停/);
 report.checks.push('monitor uses same snapshot and pause state as control panel');
 const delayedMedia=await monitor.evaluate(async()=>{
  const original=fixture.tree[1].tasks;
  fixture.tree[1].tasks=[];
  const read=async()=>{await view.refresh();return [...document.querySelectorAll('[data-current-task=true]')].map(row=>row.textContent);};
  fixture.progress={video:{queue_index:0,chapter_id:'36',task_index:0,name:'视频甲',active:true}};
  const previous=await read();
  fixture.progress.video.chapter_id='37';
  const loading=await read();
  fixture.tree[1].tasks=original;
  const restored=await read();
  return {previous,loading,restored};
 });
 assert.deepEqual(delayedMedia.previous,[]);
 assert.deepEqual(delayedMedia.loading,['视频甲详情加载中已暂停']);
 assert.deepEqual(delayedMedia.restored,['视频甲视频已暂停']);
 report.checks.push('monitor shows a corroborated media task only until actual rows arrive');
 for(const [verified,status,expected] of [[true,'skipped','已完成'],[true,'partial','未完成'],[false,'skipped','待确认']]){
  tree[1].state='done';tree[1].tasks=[{name:'视频甲',type:'video',done:true},{name:'测验乙',type:'workid',done:true,completion_verified:verified,status}];
  taskData.tasks=tree.flatMap(c=>c.tasks.map((t,index)=>({...t,index,chapter_id:c.id})));
  await page.reload();await page.waitForFunction(()=>!!window.__qa);
  await page.evaluate(async({run,queue})=>{__qa.onEvent('snapshot',{session:{logged_in:true,name:'合成用户'},courses:[],queue,run:{...run,running:false,task_index:-1}});await __qa.refreshTasks();},{run,queue});
  assert.match(await chapter.textContent(),new RegExp(expected));
  report.checks.push({scenario:'reopen without live events',verified,status,expected});
 }
 await monitor.evaluate(async()=>{fixture.progress={video:{active:true,beisu:2,auto_enabled:true,decision_reason:'non_job_video_allowed'}};await view.refresh();});
 assert.match(await monitor.locator('#host').innerText(),/本视频 2×.*非任务点视频允许倍速/);
 await monitor.evaluate(async()=>{fixture.progress.video={active:true,beisu:1,auto_enabled:true,decision_reason:'school_disallowed'};await view.refresh();});
 assert.match(await monitor.locator('#host').innerText(),/本视频 1×.*学校未开放倍速/);
 await monitor.screenshot({path:path.join(record,'synthetic-speed-reason.png')});
 report.checks.push('actual selected speed and platform fallback reason are rendered');
 await verifyProgress(page);
 await verifyRunningTitle(page,record);
 await verifyLateTask(page);
 await verifyTaskBoundaries(page,monitor);
 assert.deepEqual(report.errors,[]);report.passed=true;
}catch(e){report.error=e.stack;process.exitCode=1;}finally{await browser?.close();await new Promise(r=>server.close(r));fs.writeFileSync(path.join(record,'execution-badge-ui.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));}})();
