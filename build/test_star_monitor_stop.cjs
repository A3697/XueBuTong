'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {StarMonitor}=require('../src/fusion/star-monitor.cjs');
const idle={running:false,paused:false,stopping:false,active_index:-1};
function fixture(enhanced=false){
 const requests=[],runtime={uid:'synthetic',port:1,loggedIn:true,enhanced,socket:{readyState:1}},controller={runtimes:new Map([['synthetic',runtime]]),
  request:async(_r,method,url)=>{requests.push({method,url});if(url==='/api/queue')return {items:[]};if(url==='/api/run')return {...idle};if(url==='/api/integration/monitor-progress')return {revision:1};return {};}};
 const monitor=new StarMonitor(controller);return {monitor,runtime,controller,requests,state:monitor.state(runtime)};
}
test('removed selections fall back to the active course without reading removed course details',async()=>{
 const f=fixture(),queue=[{course_id:'removed',pending_removal:true},{course_id:'active',mode:'task'}];
 f.monitor.observe(f.runtime,{type:'snapshot',payload:{queue,run:{running:true,active_index:1}}});f.state.lastLocalRead=Date.now();
 const result=await f.monitor.snapshot({uid:'synthetic',queueIndex:0});
 assert.equal(result.queueIndex,1);assert(f.requests.every(r=>!r.url.startsWith('/api/queue/0/')));
 assert.deepEqual(f.requests.map(r=>r.url),['/api/queue/1/tasks','/api/queue/1/chapters']);
});
test('an all-removed queue has no selected course or course scans',async()=>{
 const f=fixture();f.monitor.observe(f.runtime,{type:'snapshot',payload:{queue:[{course_id:'removed',pending_removal:true}],run:idle}});f.state.lastLocalRead=Date.now();
 const result=await f.monitor.snapshot({uid:'synthetic',queueIndex:0});
 assert.equal(result.queueIndex,-1);assert.deepEqual(result.tasks,[]);assert.deepEqual(f.requests,[]);
});
for(const enhanced of [false,true])test((enhanced?'enhanced':'native')+' terminal event clears running and stopping without marking unfinished tasks complete',async()=>{
 const f=fixture(enhanced),queue=[{course_id:'1',clazz_id:'2',mode:'task',status:'cancelled'}];
 f.monitor.observe(f.runtime,{type:'snapshot',payload:{queue,run:{running:true,paused:true,stopping:true}}});
 const cancelled={queue_index:0,chapter_id:'1',index:0,status:'cancelled'};
 f.monitor.observe(f.runtime,{type:'task.event',payload:cancelled});
 const revision=f.state.revision;
 f.monitor.observe(f.runtime,{type:'run.done',payload:{done:0,total:1}});
 assert.equal(f.state.run.running,false);assert.equal(f.state.run.paused,false);assert.equal(f.state.run.stopping,false);
 assert.equal(f.state.revision,revision+1);assert.deepEqual(f.state.queue,queue);assert.deepEqual([...f.state.live.values()],[cancelled]);
});
test('a new run after terminal event immediately restores running state',()=>{
 const f=fixture();f.monitor.observe(f.runtime,{type:'run.done'});
 f.monitor.observe(f.runtime,{type:'run.state',payload:{running:true,paused:false,stopping:false,active_index:0}});
 assert.equal(f.state.run.running,true);assert.equal(f.state.run.active_index,0);
});
for(const type of ['snapshot','run.state'])test(type+' clears the retained upstream stop-request flag only after running becomes false',()=>{
 const f=fixture(),raw={...idle,stopping:true,paused:true};
 f.monitor.observe(f.runtime,{type,payload:type==='snapshot'?{queue:[],run:raw}:raw});
 assert.deepEqual(f.state.run,idle);assert.equal(raw.stopping,true,'Do not modify upstream event payload');
 f.monitor.observe(f.runtime,{type:'run.state',payload:{running:true,stopping:true,paused:false}});
 assert.equal(f.state.run.stopping,true,'An active worker must remain disabled while stopping');
});
test('manual refresh reconciles local run state with a healthy WebSocket',async()=>{
 const f=fixture();f.monitor.observe(f.runtime,{type:'snapshot',payload:{queue:[],run:{running:true,stopping:true}}});f.state.lastLocalRead=Date.now();
 const result=await f.monitor.snapshot({uid:'synthetic',force:true});
 assert.deepEqual(result.run,idle);assert.deepEqual(f.requests.map(r=>r.url),['/api/queue','/api/run']);
});
test('missed terminal event self-heals on a throttled local read without scanning course details',async()=>{
 const f=fixture();f.monitor.observe(f.runtime,{type:'snapshot',payload:{queue:[],run:{running:true,stopping:true}}});f.state.lastLocalRead=Date.now()-5001;
 const result=await f.monitor.snapshot({uid:'synthetic'});assert.deepEqual(result.run,idle);
 const revision=f.state.revision;await f.monitor.snapshot({uid:'synthetic'});await f.monitor.snapshot({uid:'synthetic'});
 assert.equal(f.requests.length,2);assert.equal(f.state.revision,revision);
 f.state.lastLocalRead=Date.now()-5001;await f.monitor.snapshot({uid:'synthetic'});
 assert.equal(f.requests.length,4);assert.equal(f.state.revision,revision,'unchanged local data does not invalidate UI cache');
});
test('local reconciliation also recovers a disconnected monitor',async()=>{
 const f=fixture();f.runtime.socket.readyState=3;f.state.run={running:true,stopping:true};
 assert.deepEqual((await f.monitor.snapshot({uid:'synthetic'})).run,idle);
});
test('concurrent refreshes share the same local read',async()=>{
 const f=fixture();let release;
 const request=f.controller.request;f.controller.request=async(...args)=>{if(args[2]==='/api/run')await new Promise(resolve=>release=resolve);return request(...args);};
 const first=f.monitor.snapshot({uid:'synthetic'}),second=f.monitor.snapshot({uid:'synthetic',force:true});
 release();await Promise.all([first,second]);assert.equal(f.requests.length,2);
});
function media(revision,seconds,active=true,task=0){
 return {revision,video:{active,task_index:task,current_seconds:seconds},queue:{task_done:task,task_total:7}};
}
function mediaFixture(){
 const f=fixture(true),uid=f.runtime.uid;
 const push=(type,payload)=>f.monitor.observe(f.runtime,{type,payload});
 push('snapshot',{queue:[],run:{running:true,active_index:0}});
 f.state.lastLocalRead=Date.now();
 const pending=[];
 f.controller.request=async(_r,_method,url)=>{
  assert.equal(url,'/api/integration/monitor-progress');
  return new Promise(resolve=>pending.push(resolve));
 };
 return {...f,push,pending,read:()=>f.monitor.snapshot({uid})};
}
for(const recovery of ['snapshot','next-task'])test(recovery+' recovers a lost terminal event without reviving the previous task',async()=>{
 const f=fixture(true),uid=f.runtime.uid,queue=[{course_id:'c',mode:'task'}];
 const run={running:true,active_index:0,task_index:0,task_total:2};
 const push=(type,payload)=>f.monitor.observe(f.runtime,{type,payload});
 const task=(index,status)=>push('task.event',{queue_index:0,chapter_id:'a',index,status});
 let reports=0,reads=0;
 f.controller.request=async(_r,_method,url)=>{
  if(url==='/api/integration/monitor-progress'){reports++;return media(10+run.task_index,60,!run.task_index,run.task_index);}
  if(url==='/api/queue/0/tasks'){reads++;return {current_chapter:'a',tasks:[{index:0,chapter_id:'a',finished:run.task_index===1}]};}
  if(url==='/api/queue/0/chapters')return {chapters:[]};
  throw Error('unexpected '+url);
 };
 push('snapshot',{run:{...run},queue});f.state.lastLocalRead=Date.now();
 task(0,'running');await f.monitor.snapshot({uid});
 run.task_index=1;
 if(recovery==='snapshot')push('snapshot',{run,queue});
 else{task(1,'running');push('run.state',run);}
 const next=await f.monitor.snapshot({uid});
 assert.equal(next.tasks[0].finished,true);
 assert.equal(next.progress.queue.task_done,1);
 assert.equal(next.progress.video.active,false);
 assert(!next.live.some(t=>t.index===0));
 await f.monitor.snapshot({uid});
 assert.equal(reports,2);assert.equal(reads,2);
 task(1,'ok');assert.deepEqual((await f.monitor.snapshot({uid})).live.map(t=>t.status),['ok']);
});
function chapterFixture(){
 const f=fixture(true),uid=f.runtime.uid;
 const queue=[{course_id:'same',clazz_id:'class',mode:'task',current_chapter:'7.1',task_count:4},{course_id:'pinned',mode:'task',current_chapter:'9.1'}];
 const run={running:true,active_index:0,task_total:4,task_index:2,task_name:'7.1#2'};
 const reports=media(10,540,true,2);Object.assign(reports.video,{queue_index:0,chapter_id:'7.1'});
 const chapter=id=>({id,has_points:true,tasks:Array.from({length:4},(_,index)=>({chapter_id:id,index,name:id+'#'+index}))});
 const chapters=[chapter('7.1'),chapter('8.1')],newTasks=chapters[1].tasks;
 const emit=(type,payload)=>f.monitor.observe(f.runtime,{type,payload:structuredClone(payload)});
 const task=(chapter_id,index,status)=>emit('task.event',{queue_index:0,chapter_id,index,status});
 const count={details:0,progress:0};
 f.controller.request=async(_r,m,url)=>{
  assert.equal(m,'GET');
  if(url==='/api/queue')return structuredClone({items:queue});
  if(url==='/api/run')return {...run};
  if(url==='/api/integration/monitor-progress'){count.progress++;return structuredClone(reports);}
  if(url==='/api/queue/0/tasks'){
   count.details++;
   const current_chapter=queue[0].current_chapter;
   return structuredClone({current_chapter,tasks:current_chapter==='7.1'?chapters[0].tasks:newTasks});
  }
  if(url==='/api/queue/0/chapters')return structuredClone({chapters});
  if(url==='/api/queue/1/tasks')return {current_chapter:'9.1',tasks:[]};
  if(url==='/api/queue/1/chapters')return {chapters:[]};
  throw Error('unexpected request '+url);
 };
 const advance=()=>{
  queue[0].current_chapter='8.1';
  Object.assign(run,{task_index:0,task_name:'8.1#0'});
  chapters[0].tasks[2].finished=true;
  Object.assign(reports.video,{chapter_id:'8.1',task_index:0,current_seconds:0});
  reports.revision++;reports.queue.task_done++;
 };
 emit('snapshot',{queue,run});f.state.lastLocalRead=Date.now();
 task('7.1',1,'ok');task('7.1',2,'running');
 return {...f,read:extra=>f.monitor.snapshot({uid,...extra}),queue,run,chapters,newTasks,reports,emit,task,advance,count};
}
function playingVideo(){
 const f=chapterFixture();
 const progress=patch=>{
  Object.assign(f.reports.video,patch);f.reports.revision++;
  f.emit('integration.progress',f.reports);
 };
 progress({name:f.run.task_name,media_kind:'video',active:true,completed:false});
 return {...f,progress};
}
test('a completed video awaiting its task result only changes the display projection',async()=>{
 const f=playingVideo();
 const before=await f.read();
 assert.equal(before.live.at(-1).awaitingVideoResult,undefined);
 f.progress({active:true,completed:true});
 assert.equal((await f.read()).live.at(-1).awaitingVideoResult,undefined);
 f.progress({active:false,completed:true});
 const ended=await f.read();
 assert.equal(ended.live.at(-1).awaitingVideoResult,true);
 assert.equal(ended.live.at(-1).status,'running');
 assert.equal(f.state.live.get('0:7.1:2').awaitingVideoResult,undefined);
 assert.deepEqual(ended.run,before.run);assert.deepEqual(ended.progress.queue,before.progress.queue);
 assert.deepEqual(ended.tree,before.tree);assert.equal(ended.revision>before.revision,true);
 assert.equal((await f.read({queueIndex:1})).live.length,0);
 assert.equal((await f.read()).live.at(-1).awaitingVideoResult,true);
 f.task('7.1',2,'failed');
 const failed=await f.read();
 assert.equal(failed.live.at(-1).status,'failed');assert.equal(failed.live.at(-1).awaitingVideoResult,undefined);
});
test('a finished video cannot suppress a retry, a new run or a different active task',async()=>{
 for(const kind of ['new event','new run','retry before completion','early next task','stopping','paused','chapter','course','index','name','audio','unfinished','unseen']){
  const f=playingVideo(),end={active:false,completed:true};
  if(kind==='chapter')end.chapter_id='8.1';
  if(kind==='course')end.queue_index=1;
  if(kind==='index')end.task_index=3;
  if(kind==='name')end.name='other';
  if(kind==='audio')end.media_kind='audio';
  if(kind==='unfinished')end.completed=false;
  if(kind==='unseen')f.progress({active:true,completed:false,name:'other'});
  if(kind==='retry before completion')f.task('7.1',2,'running');
  f.progress(end);
  if(kind==='new event')f.task('7.1',2,'running');
  if(kind==='new run'){f.emit('run.done',{});f.emit('run.state',f.run);}
  if(kind==='early next task')f.task('7.1',3,'running');
  if(kind==='paused'||kind==='stopping')f.emit('run.state',{...f.run,[kind]:true});
  const result=await f.read();
  assert.equal(result.live.some(t=>t.awaitingVideoResult),false,kind);
  assert.equal(result.live.at(-1).status,'running',kind);
 }
});
for(const source of ['run.state','poll','command','reset'])test(source+' recovers a same-chapter handoff with both task events missing',async()=>{
 const f=chapterFixture(),{uid}=f.runtime;
 f.emit('task.event',{queue_index:0,chapter_id:'7.1',index:2,name:f.run.task_name,status:'running'});
 await f.read();
 f.chapters[0].tasks[2].finished=true;
 Object.assign(f.run,{task_index:3,task_name:'7.1#3'});
 Object.assign(f.reports.video,{task_index:3,current_seconds:0});f.reports.revision++;
 if(source==='reset'){
  f.emit('run.state',{...f.run,task_index:-1,task_name:'',task_total:0});
  f.emit('run.state',f.run);
 }else if(source==='run.state')f.emit('run.state',f.run);
 else if(source==='poll')f.state.lastLocalRead=0;
 else{
  const request=f.controller.request;
  f.controller.request=(r,m,url)=>m==='POST'?{}:request(r,m,url);
  await f.monitor.action({uid,action:'resume'});
 }
 const view=await f.read();
 assert.deepEqual(view.live.map(t=>[t.index,t.status]),[[1,'ok']]);
 assert.equal(view.tasks[2].finished,true);
 assert.equal(view.progress.video.task_index,3);
 assert.equal(view.progress.video.current_seconds,0);
 f.emit('run.state',f.run);await f.read();
 assert.deepEqual(f.count,{details:2,progress:2});
});
test('a missing result is never guessed, and an early new task survives a delayed runner snapshot',async()=>{
 const f=chapterFixture(),task={queue_index:0,chapter_id:'7.1',index:2,name:f.run.task_name,status:'running'};
 f.emit('task.event',task);await f.read();
 f.emit('run.state',{...f.run,paused:true});
 assert.equal((await f.read()).live.at(-1).name,task.name);
 f.emit('run.state',{...f.run,task_index:3,task_name:'7.1#3'});
 const next=await f.read();
 assert.ok(!next.live.some(t=>t.index===2));
 assert.ok(!next.tasks[2].finished);
 f.emit('task.event',{...task,chapter_id:'8.1',index:3,name:'8.1#3'});
 f.emit('run.state',{...f.run,task_index:0,task_name:'8.1#0'});
 assert.equal((await f.read()).live.at(-1).name,'8.1#3');
});
for(const mode of ['paused','stopping'])test(mode+' does not retire a running marker on a temporary blank runner',async()=>{
 const f=chapterFixture();
 f.emit('task.event',{queue_index:0,chapter_id:'7.1',index:2,name:f.run.task_name,status:'running'});
 f.emit('run.state',{...f.run,task_index:-1,task_name:'',task_total:0,[mode]:true});
 assert.equal((await f.read()).live.at(-1).name,f.run.task_name);
});
test('a runner reset does not discard a new chapter starting with the same task index and name',async()=>{
 const f=chapterFixture();
 f.emit('queue.item',{index:0,item:{current_chapter:'8.1'}});
 f.emit('task.event',{queue_index:0,chapter_id:'8.1',index:2,name:f.run.task_name,status:'running'});
 f.emit('run.state',{...f.run,task_index:-1,task_name:'',task_total:0});
 assert.equal((await f.read()).live.at(-1).chapter_id,'8.1');
});
test('polling a same-size chapter change recovers missing events, retains results and reuses unchanged detail',async()=>{
 const f=chapterFixture(),old=await f.read();
 f.advance();f.state.lastLocalRead=0;
 const next=await f.read({knownIndex:0,knownRevision:old.revision});
 assert.equal(next.currentChapter,'8.1');
 assert.equal(next.tree[0].tasks[2].finished,true);
 assert.deepEqual(next.live.map(t=>t.status),['ok']);
 assert.equal(next.progress.video.chapter_id,'8.1');
 assert.equal(next.progress.video.active,true);
 assert.equal(next.progress.queue.task_done,3);
 f.state.lastLocalRead=0;
 assert.equal((await f.read({knownIndex:0,knownRevision:next.revision})).notModified,true);
 assert.deepEqual(f.count,{details:2,progress:2});
});
test('a blank intermediate chapter cannot carry the prior activity into the new chapter',async()=>{
 const f=chapterFixture();await f.read();
 f.emit('queue.item',{index:0,item:{current_chapter:''}});
 f.advance();f.emit('queue.item',{index:0,item:f.queue[0]});f.emit('run.state',f.run);
 const next=await f.read();
 assert.equal(next.currentChapter,'8.1');
 assert.deepEqual(next.live.map(t=>t.status),['ok']);
});
test('a queue move and chapter transition in the same poll preserve previous outcomes by course',async()=>{
 const f=chapterFixture(),before=await f.read(),request=f.controller.request;
 f.advance();f.queue.reverse();f.run.active_index=1;f.reports.video.queue_index=1;
 f.controller.request=async(...args)=>{
  if(args[2]==='/api/queue/1/tasks')return {current_chapter:'8.1',tasks:f.newTasks};
  if(args[2]==='/api/queue/1/chapters')return {chapters:f.chapters};
  return request(...args);
 };
 f.state.lastLocalRead=0;
 const next=await f.read({selectedKey:before.queueKeys[0]});
 assert.equal(next.queueIndex,1);
 assert.equal(next.currentChapter,'8.1');
 assert.equal(next.progress.video.active,true);
 assert.deepEqual(next.live,[{queue_index:1,chapter_id:'7.1',index:1,status:'ok'}]);
});
test('a chapter event during a pending detail read discards the old chapter even without queue.item',async()=>{
 const f=chapterFixture(),request=f.controller.request;
 let release;
 f.controller.request=async(...args)=>{
  const response=request(...args);
  if(!release&&args[2]==='/api/queue/0/tasks')await new Promise(resolve=>release=resolve);
  return response;
 };
 const first=f.read();await new Promise(resolve=>setImmediate(resolve));assert.ok(release);
 f.task('7.1',2,'ok');f.advance();f.emit('run.state',f.run);f.task('8.1',0,'running');
 release();const next=await first;
 assert.equal(next.currentChapter,'8.1');
 assert.deepEqual(next.live.map(t=>[t.chapter_id,t.status]),[['7.1','ok'],['7.1','ok'],['8.1','running']]);
 assert.equal(f.count.details,2);
});
test('an empty chapter tree uses fresh matching tasks only, even when other chapters reuse their indices',async()=>{
 const f=chapterFixture();await f.read();f.advance();
 f.chapters[1].tasks=[];f.newTasks.push({chapter_id:'7.1',index:0,name:'unrelated'});
 f.emit('queue.item',{index:0,item:f.queue[0]});f.emit('run.state',f.run);f.task('8.1',0,'running');
 const next=await f.read();
 assert.deepEqual(next.tree[1].tasks.map(t=>t.name),['8.1#0','8.1#1','8.1#2','8.1#3']);
 assert.equal(next.tree[0].tasks[0].name,'7.1#0');
 assert.equal(f.chapters[1].tasks.length,0);
 assert.equal((await f.read({knownRevision:next.revision,knownIndex:0})).notModified,true);
 assert.equal(f.count.details,2);
});
test('a running event identifies the chapter when a local tasks payload still points at the previous chapter',async()=>{
 const f=chapterFixture();await f.read();
 const request=f.controller.request;
 f.controller.request=async(...args)=>{
  const result=await request(...args);
  return args[2]==='/api/queue/0/tasks'?{current_chapter:'7.1',tasks:structuredClone(f.chapters[0].tasks)}:result;
 };
 f.advance();f.emit('run.state',f.run);f.task('8.1',0,'running');
 const next=await f.read();
 assert.equal(next.currentChapter,'8.1');
 assert.equal(next.progress.video.active,true);
 assert.equal(next.tree[1].tasks[0].name,'8.1#0');
 f.task('7.1',2,'ok');f.task('8.1',0,'running');
 assert.equal((await f.read()).currentChapter,'8.1');
 assert.equal(f.count.details,2,'late results and repeated activity must not trigger detail reloads');
});
test('when both local detail reads lag a handoff, retry only the unresolved chapter after the throttle',async()=>{
 const f=chapterFixture();await f.read();f.advance();
 const tasks=f.newTasks.splice(0);f.emit('queue.item',{index:0,item:f.queue[0]});f.emit('run.state',f.run);f.task('8.1',0,'running');
 const empty=await f.read(),known={knownRevision:empty.revision,knownIndex:0};
 assert.equal((await f.read(known)).notModified,true);
 assert.equal(f.count.details,2);
 f.newTasks.push(...tasks);f.state.details.get(0).recheckAt=1;
 const ready=await f.read(known);
 assert.equal(ready.tree[1].tasks.length,4);
 assert.equal((await f.read(known)).currentChapter,'8.1','other observers must see the recovered rows');
 assert.equal(f.count.details,3);
});
test('a partially loaded active chapter gets one throttled local retry when both lists lack rows',async()=>{
 const f=chapterFixture();await f.read();f.advance();
 const missing=f.newTasks.splice(1);
 f.emit('queue.item',{index:0,item:f.queue[0]});f.emit('run.state',f.run);f.task('8.1',0,'running');
 const partial=await f.read(),known={knownRevision:partial.revision,knownIndex:0};
 assert.equal(partial.tree[1].tasks.length,1);
 assert.equal((await f.read(known)).notModified,true);
 f.newTasks.push(...missing);f.state.details.get(0).recheckAt=1;
 const ready=await f.read(known);
 assert.equal(ready.tree[1].tasks.length,4);
 assert.equal((await f.read({knownRevision:ready.revision,knownIndex:0})).notModified,true);
 assert.equal(f.count.details,3);
});
test('a late active report from the old chapter is history, including while viewing a different course',async()=>{
 const f=chapterFixture(),first=await f.read();
 assert.equal((await f.read({queueIndex:1})).progress.video.active,true);
 const request=f.controller.request;
 let release;
 f.controller.request=async(...args)=>{
  const response=request(...args);
  if(!release&&args[2]==='/api/integration/monitor-progress')await new Promise(resolve=>release=resolve);
  return response;
 };
 f.state.lastProgressRead=0;
 const reading=f.read({queueIndex:1});assert.ok(release);
 f.advance();f.emit('queue.item',{index:0,item:f.queue[0]});f.emit('run.state',f.run);f.task('8.1',0,'running');
 release();const next=await reading;
 assert.equal(next.queueIndex,1);assert.equal(next.currentChapter,'9.1');
 assert.deepEqual(next.progress.video,{...first.progress.video,active:false});
 assert.equal(first.progress.video.active,true,'never mutate old snapshots');
 const fresh=await f.read();assert.equal(fresh.progress.video.active,true);assert.equal(fresh.progress.video.current_seconds,0);
});
for(const events of ['DTR','DRT','DR','R','T'])test('same-chapter '+events+' treats a lagging media report as history even when pinned elsewhere',async()=>{
 const f=chapterFixture(),old=await f.read();
 const next={...f.run,task_index:3,task_name:'7.1#3'};
 const task=(index,status)=>f.emit('task.event',{queue_index:0,chapter_id:'7.1',index,name:'7.1#'+index,status});
 for(const event of events){
  if(event==='D')task(2,'ok');
  if(event==='T')task(3,'running');
  if(event==='R')f.emit('run.state',next);
 }
 const history={...old.progress.video,active:false};
 const seen=await f.read({queueIndex:1});
 assert.equal(seen.queueIndex,1);
 assert.deepEqual(seen.progress.video,history);
 assert.equal(old.progress.video.active,true);
 assert.equal(f.state.progress.video.active,true,'preserve the actual backend sample');
 f.emit('integration.progress',{...old.progress,revision:11});
 task(2,'running');
 const late=await f.read();
 assert.deepEqual(late.progress.video,history);
 assert.ok(!late.live.some(t=>t.index===2&&t.status==='running'));
 if(events.includes('T'))assert.ok(late.live.some(t=>t.index===3&&t.status==='running'));
 if(events.includes('D'))assert.ok(late.live.some(t=>t.index===2&&t.status==='ok'));
 const fresh={...old.progress,revision:12,video:{...old.progress.video,task_index:3,current_seconds:0}};
 f.emit('integration.progress',fresh);
 assert.deepEqual((await f.read()).progress,fresh);
});
test('early next video survives the previous task and runner, and a restart may revisit the prior position',async()=>{
 const f=chapterFixture(),old=await f.read();
 const fresh={...old.progress,revision:11,video:{...old.progress.video,task_index:3,current_seconds:0}};
 f.emit('integration.progress',fresh);
 assert.deepEqual((await f.read()).progress,fresh,'a receipt alone can be ahead of both other notifications');
 f.task('7.1',3,'running');
 assert.deepEqual((await f.read()).progress,fresh);
 f.emit('run.state',{...f.run,task_index:3,task_name:'7.1#3'});
 f.task('7.1',2,'running');
 assert.equal((await f.read()).live.at(-1).index,3,'a delayed old event must not replace the active row');
 f.emit('run.done',{});
 assert.equal((await f.read()).progress.video.active,false);
 f.emit('run.state',f.run);f.task('7.1',2,'running');
 f.emit('integration.progress',{...old.progress,revision:12});
 const resumed=await f.read();
 assert.equal(resumed.live.at(-1).index,2);
 assert.equal(resumed.progress.video.active,true);
});
test('a confirmed reverse handoff and a new chapter can reuse earlier indices',async()=>{
 const f=chapterFixture();await f.read();
 const move=(index)=>f.emit('run.state',{...f.run,task_index:index,task_name:'7.1#'+index});
 move(3);move(2);
 f.task('7.1',2,'running');
 assert.equal((await f.read()).progress.video.active,true);
 f.advance();
 f.emit('queue.item',{index:0,item:f.queue[0]});
 f.task('8.1',3,'running');
 assert.ok((await f.read()).live.some(t=>t.chapter_id==='8.1'&&t.index===3));
});
for(const route of ['run','task','reset'])test(route+' keeps old video historical across two fast same-chapter transitions',async()=>{
 const f=chapterFixture(),first=await f.read();
 const move=index=>{
  const run={...f.run,task_index:index,task_name:'7.1#'+index};
  if(route==='reset')f.emit('run.state',{...run,task_index:-1,task_name:'',task_total:0});
  if(route==='task')f.task('7.1',index,'running');
  else f.emit('run.state',run);
 };
 move(3);
 assert.equal((await f.read()).progress.video.active,false);
 if(route==='task')f.emit('run.state',f.run); // prior runner snapshot is still in transit
 move(0);
 f.emit('integration.progress',{...first.progress,revision:11});
 f.task('7.1',3,'running');
 const last=await f.read();
 assert.deepEqual(last.progress.video,{...first.progress.video,active:false});
 assert.ok(!last.live.some(t=>t.index===3&&t.status==='running'));
});
for(const replaced of [false,true])test('a retry event waits for runner confirmation without undoing a newer result ('+replaced+')',async()=>{
 const f=chapterFixture();await f.read();
 const move=index=>f.emit('run.state',{...f.run,task_index:index,task_name:'7.1#'+index});
 const read=async()=>(await f.read()).live.find(row=>row.index===3)?.status;
 move(3);f.task('7.1',3,'ok');
 move(2);f.task('7.1',2,'running');
 f.task('7.1',3,'running');
 assert.equal(await read(),'ok');
 if(replaced)f.task('7.1',3,'failed');
 move(3);
 assert.equal(await read(),replaced?'failed':'running');
});
test('a read in flight at task completion cannot postpone the new queue count for five seconds',async()=>{
 const f=mediaFixture(),old=f.read();
 f.push('task.event',{queue_index:0,chapter_id:'a',index:0,status:'ok'});
 f.pending[0](media(2,60,false));await old;
 const next=f.read();
 assert.equal(f.pending.length,2);
 f.pending[1](media(3,60,false,1));
 assert.equal((await next).progress.queue.task_done,1);
 assert.equal((await f.read()).progress.queue.task_done,1);
 assert.equal(f.pending.length,2);
});
test('a late HTTP progress snapshot cannot undo a newer socket report during pause',async()=>{
 const f=mediaFixture(),request=f.read();
 const latest=media(43,360);
 f.push('integration.progress',latest);
 f.push('run.state',{running:true,paused:true,active_index:0});
 const revision=f.state.revision;
 f.pending[0](media(42,300));
 const result=await request;
 assert.deepEqual(result.progress,latest);
 assert.equal(result.run.paused,true);
 assert.equal(result.revision,revision);
});
test('simultaneous HTTP progress responses use backend order, including zero after a task change',async()=>{
 const f=mediaFixture(),first=f.read(),second=f.read();
 const nextVideo=media(8,0,true,1);
 f.pending[1](nextVideo);
 assert.deepEqual((await second).progress,nextVideo);
 f.pending[0](media(7,480));
 assert.deepEqual((await first).progress,nextVideo);
 const revision=f.state.revision;
 f.push('integration.progress',media(7,480));
 f.push('integration.progress',media(8,0,true,1));
 assert.equal(f.state.revision,revision);
 assert.deepEqual((await f.read()).progress,nextVideo);
});
test('stop keeps final media position despite a late active report, and a fresh run can restart from zero',async()=>{
 const f=mediaFixture(),request=f.read(),final=media(51,420,false);
 f.push('integration.progress',final);
 f.push('run.done',{});
 f.pending[0](media(50,360));
 const stopped=await request;
 assert.equal(stopped.run.running,false);
 assert.deepEqual(stopped.progress,final);
 f.push('run.state',{running:true,active_index:0});
 f.push('integration.progress',media(52,0));
 assert.deepEqual((await f.read()).progress,media(52,0));
});
test('a fresh runtime starts its own sequence, and stale unversioned reads cannot mask a report',async()=>{
 const f=mediaFixture(),request=f.read();
 f.push('integration.progress',media(90,480));
 f.pending[0](media(undefined,240));
 assert.deepEqual((await request).progress,media(90,480));
 const fresh={uid:f.runtime.uid,port:1,loggedIn:true};
 f.controller.runtimes.set(fresh.uid,fresh);
 f.monitor.observe(fresh,{type:'integration.progress',payload:media(0,0)});
 assert.deepEqual(f.monitor.state(fresh).progress,media(0,0));
});
test('a stopped worker never displays a late active snapshot as playing if the final push was missed',async()=>{
 const f=mediaFixture(),request=f.read(),delayed=media(9,120);
 f.push('run.done',{});
 f.pending[0](delayed);
 const result=await request;
 assert.deepEqual(result.progress,media(9,120,false));
 assert.equal(delayed.video.active,true,'do not mutate the backend report');
});
test('a late HTTP read cannot overwrite a newer stop-completed event',async()=>{
 const f=fixture();let release;
 f.controller.request=async(_r,_m,url)=>url==='/api/queue'?{items:[]}:new Promise(resolve=>release=()=>resolve({running:true,stopping:true}));
 const refresh=f.monitor.snapshot({uid:'synthetic'});f.monitor.observe(f.runtime,{type:'run.done'});release();
 const result=await refresh;assert.equal(result.run.running,false);assert.equal(result.run.stopping,false);
});
test('a late HTTP read cannot overwrite a newer restart event',async()=>{
 const f=fixture();let release;
 f.controller.request=async(_r,_m,url)=>url==='/api/queue'?{items:[]}:new Promise(resolve=>release=()=>resolve(idle));
 const refresh=f.monitor.snapshot({uid:'synthetic'});f.monitor.observe(f.runtime,{type:'run.state',payload:{running:true,stopping:false}});release();
 assert.equal((await refresh).run.running,true);
});
test('local read failures do not fabricate a stopped result and allow later recovery',async()=>{
 const f=fixture();f.state.run={running:true,stopping:true};const request=f.controller.request;
 f.controller.request=async()=>{throw Error('local backend unavailable');};
 await assert.rejects(f.monitor.snapshot({uid:'synthetic',force:true}),/unavailable/);assert.equal(f.state.run.stopping,true);assert.equal(f.state.pending,null);
 f.controller.request=request;assert.deepEqual((await f.monitor.snapshot({uid:'synthetic',force:true})).run,idle);
});
test('monitor actions can start again after panel stop without restarting the account',async()=>{
 const f=fixture();f.controller.getNativeRunOptions=async()=>({beisu:1,auto_submit:false});
 f.monitor.observe(f.runtime,{type:'run.state',payload:{running:true,stopping:true}});f.monitor.observe(f.runtime,{type:'run.done'});
 await f.monitor.action({uid:'synthetic',action:'start'});
 assert(f.requests.some(r=>r.method==='POST'&&r.url==='/api/run/start'));assert.equal(f.runtime.loggedIn,true);
});
test('polling and post-command reads normalize a stopped worker with a retained stop request',async()=>{
 const f=fixture(),request=f.controller.request;
 f.controller.request=(r,m,u)=>u==='/api/run'?Promise.resolve({...idle,stopping:true}):request(r,m,u);
 assert.deepEqual((await f.monitor.snapshot({uid:'synthetic'})).run,idle);
 assert.deepEqual((await f.monitor.action({uid:'synthetic',action:'stop'})).run,idle);
});
test('post-command GET cannot overwrite a newer panel run.done',async()=>{
 const f=fixture();let release,reading;
 const readStarted=new Promise(resolve=>reading=resolve);
 f.controller.request=async(_r,method,url)=>{
  if(method==='POST')return {accepted:true};
  if(url==='/api/run'){reading();return new Promise(resolve=>release=()=>resolve({running:true,stopping:true}));}
  throw Error('Unexpected request');
 };
 const action=f.monitor.action({uid:'synthetic',action:'stop'});await readStarted;
 f.monitor.observe(f.runtime,{type:'run.done'});release();
 const result=await action;assert.equal(result.run.running,false);assert.equal(result.run.stopping,false);
});
test('manual selection and completed rows follow the exact class, mode and chapter after reordering',async()=>{
 const f=fixture(),uid=f.runtime.uid;
 const base={course_id:'same',clazz_id:'A',mode:'task',chapter_id:'1'};
 const queue=[base,{...base,clazz_id:'B'},{...base,mode:'both'},{...base,chapter_id:'2'}];
 f.monitor.observe(f.runtime,{type:'snapshot',payload:{queue,run:{running:true,active_index:0}}});
 f.state.lastLocalRead=Date.now();
 const queueIndex=3,keys=(await f.monitor.snapshot({uid,queueIndex})).queueKeys;
 assert.equal(new Set(keys).size,4);
 const selectedKey=keys[queueIndex];
 const event={queue_index:queueIndex,chapter_id:'2',index:0};
 for(const status of ['ok','running'])f.monitor.observe(f.runtime,{type:'task.event',payload:{...event,status}});
 f.monitor.observe(f.runtime,{type:'queue.changed',payload:{items:[queue[0],queue[3],queue[1],queue[2]]}});
 const result=await f.monitor.snapshot({uid,queueIndex,selectedKey});
 assert.equal(result.queueIndex,1);
 assert.deepEqual(result.live,[{...event,queue_index:1,status:'ok'}]);
 f.monitor.observe(f.runtime,{type:'queue.item',payload:{index:1,item:{pending_removal:true}}});
 const removed=await f.monitor.snapshot({uid,queueIndex,selectedKey});
 assert.equal(removed.queueIndex,0);
 assert.deepEqual(removed.live,[]);
});
for(const terminal of ['run.done','run.state','poll'])test(terminal+' keeps the last active course selected by identity until another run or removal',async()=>{
 const f=fixture(),uid=f.runtime.uid;
 const queue=['A','B','C'].map(clazz_id=>({course_id:'same',clazz_id,mode:'task',chapter_id:'1'}));
 const emit=(type,payload)=>f.monitor.observe(f.runtime,{type,payload:structuredClone(payload)});
 const read=opts=>f.monitor.snapshot({uid,...opts});
 const original=f.controller.request;
 f.controller.request=async(r,m,u)=>u==='/api/queue'?{items:structuredClone(queue)}:original(r,m,u);
 emit('snapshot',{queue,run:{running:true,active_index:1}});
 f.state.lastLocalRead=Date.now();
 const initial=await read();assert.equal(initial.queueIndex,1);
 if(terminal==='run.done')emit(terminal,{});
 else if(terminal==='run.state')emit(terminal,idle);
 else f.state.lastLocalRead=0;
 assert.equal((await read()).queueIndex,1);
 assert.equal((await read({force:true})).queueIndex,1);
 assert.equal((await read({queueIndex:0})).queueIndex,0);
 const selectedKey=initial.queueKeys[2];
 [queue[1],queue[2]]=[queue[2],queue[1]];
 emit('queue.changed',{items:queue});
 assert.equal((await read()).queueIndex,2);
 assert.equal((await read({queueIndex:2,selectedKey})).queueIndex,1);
 emit('queue.item',{index:2,item:{pending_removal:true}});
 assert.equal((await read()).queueIndex,0);
 emit('queue.changed',{items:queue});
 assert.equal((await read()).queueIndex,0,'re-adding a removed course must not restore an obsolete pin');
 emit('run.state',{running:true,active_index:1});
 assert.equal((await read()).queueIndex,1);
 emit('run.state',{...idle,active_index:0});
 assert.equal((await read()).queueIndex,1);
 emit('queue.changed',{items:[]});
 assert.equal((await read()).queueIndex,-1);
});
for(const stop of ['run.done','run.state'])test('a new run after '+stop+' cannot reactivate an old video without a fresh report',async()=>{
 const f=playingVideo(),old=await f.read();
 const next={...f.run,task_index:3,task_name:'7.1#3'};
 f.emit(stop,stop==='run.done'?{}:idle);
 assert.equal((await f.read()).progress.video.active,false);
 f.emit('run.state',next);
 for(const taskEvent of [false,true]){
  if(taskEvent)f.task('7.1',3,'running');
  const state=await f.read();
  assert.deepEqual(state.progress.video,{...old.progress.video,active:false});
  assert.ok(!state.live.some(t=>t.index===2&&t.status==='running'));
  assert.ok(state.live.some(t=>t.index===1&&t.status==='ok'));
  assert.equal(f.state.progress.video.active,true,'the raw report is retained independently of the display');
 }
 f.progress({task_index:3,name:next.task_name,current_seconds:0,active:true});
 const resumed=await f.read();
 assert.equal(resumed.progress.video.active,true);
 assert.equal(resumed.progress.video.current_seconds,0);
});

for(const stop of ['run.done','run.state'])test(stop+' rejects a late task and republished progress from before the restart',async()=>{
 const f=playingVideo(),first=await f.read();
 f.emit(stop,stop==='run.done'?{}:idle);
 const next={...f.run,task_index:3,task_name:'7.1#3'};
 f.emit('run.state',next);
 f.task('7.1',3,'running');
 f.progress({}); // revised queue summary still carries the last active video
 assert.deepEqual((await f.read()).progress.video,{...first.progress.video,active:false});
 for(const status of ['running','paused','stopping'])f.task('7.1',2,status);
 f.progress({task_index:3,name:next.task_name,current_seconds:0});
 const fresh=await f.read();
 assert.deepEqual(fresh.live.map(t=>[t.index,t.status]),[[1,'ok'],[3,'running']]);
 assert.equal(fresh.progress.video.active,true);
 assert.equal(fresh.progress.video.current_seconds,0);
 f.emit('run.state',f.run);
 assert.equal((await f.read()).live.at(-1).index,2,'a confirmed retry is still allowed');
});
for(const stop of ['run.done','run.state'])for(const result of ['ok','missing'])for(const resumed of [3,0]){
 test(stop+' after #2 ('+result+') moved to #3 protects #'+resumed+' from pre-stop reports',async()=>{
  const f=playingVideo(),first=await f.read();
  const move=index=>f.emit('run.state',{...f.run,task_index:index,task_name:'7.1#'+index});
  const play=index=>{move(index);f.task('7.1',index,'running');f.progress({task_index:index,name:'7.1#'+index,current_seconds:60});};
  if(result==='ok')f.task('7.1',2,result);
  play(3);
  f.emit(stop,stop==='run.done'?{}:idle);play(resumed);
  for(const status of ['running','paused','stopping'])f.task('7.1',2,status);
  const current=await f.read();
  assert.deepEqual(current.live.filter(t=>t.status==='running').map(t=>t.index),[resumed]);
  assert.equal(current.progress.video.active,true);
  if(result==='ok')assert.equal(current.live.find(t=>t.index===2).status,'ok');
  f.reports.queue.task_done++;
  f.progress(first.progress.video);
  move(resumed);
  const late=await f.read();
  assert.deepEqual(late.progress.video,current.progress.video);
  assert.equal(late.progress.queue.task_done,f.reports.queue.task_done);
  assert.equal(late.progress.revision,f.reports.revision);
  assert.deepEqual(f.state.progress.video,first.progress.video);
  assert.equal(f.state.progress.video.active,true);
  assert.deepEqual(late.live.filter(t=>t.status==='running').map(t=>t.index),[resumed]);
  f.progress({...first.progress.video,active:false,completed:true});
  assert.deepEqual((await f.read()).progress.video,current.progress.video);
  f.progress({...current.progress.video,current_seconds:90});
  assert.equal((await f.read()).progress.video.current_seconds,90);
  move(2);f.progress({...first.progress.video,current_seconds:0});
  const retry=await f.read();
  assert.equal(retry.live.find(t=>t.index===2).status,'running');
  assert.equal(retry.progress.video.active,true);
 });
}
test('resuming a retry permits a new forward task event, but stale video or pause alone cannot advance it',async()=>{
 const f=playingVideo();
 f.emit('run.state',{...f.run,task_index:3,task_name:'7.1#3'});
 f.emit('run.state',f.run);f.task('7.1',2,'running');
 f.emit('run.done',{});f.emit('run.state',f.run);
 f.progress({task_index:3,name:'7.1#3'});
 f.task('7.1',3,'paused');f.task('7.1',3,'stopping');
 const before=await f.read();
 assert.equal(before.progress.video.active,false);
 assert.equal(before.live.at(-1).index,2);
 f.task('7.1',3,'running');
 const after=await f.read();
 assert.equal(after.progress.video.active,true);
 assert.equal(after.live.at(-1).index,3);
});
for(const field of ['course_id','current_chapter'])test('a restart changing '+field+' permits early events at a reused task index',async()=>{
 const f=playingVideo();
 Object.assign(f.run,{task_index:3,task_name:'7.1#3'});
 f.emit('run.state',f.run);f.emit('run.done',{});
 f.queue[0][field]=field==='course_id'?'other':'8.1';
 f.emit('snapshot',{queue:f.queue,run:f.run});
 const chapter=f.queue[0].current_chapter;
 f.task(chapter,2,'running');f.progress({chapter_id:chapter,task_index:2,name:chapter+'#2'});
 const active=await f.read();
 assert.equal(active.progress.video.active,true);
 assert.deepEqual(active.live.filter(t=>t.status==='running').map(t=>[t.chapter_id,t.index]),[[chapter,2]]);
});
test('a late event cannot replace an observed success after a restart',async()=>{
 const f=playingVideo();
 const next={...f.run,task_index:3,task_name:'7.1#3'};
 f.task('7.1',2,'ok');f.emit('run.state',next);f.task('7.1',3,'running');
 f.emit('run.done',{});f.emit('run.state',next);f.task('7.1',3,'running');
 f.task('7.1',2,'running');
 assert.deepEqual((await f.read()).live.map(t=>[t.index,t.status]),[[1,'ok'],[2,'ok'],[3,'running']]);
 f.emit('run.state',f.run);
 assert.equal((await f.read()).live.find(t=>t.index===2).status,'running');
});
test('old chapter events do not displace the new chapter, and the queue can revisit it',async()=>{
 const f=chapterFixture();
 await f.read();f.advance();f.emit('queue.item',{index:0,item:f.queue[0]});
 f.emit('run.state',f.run);f.task('8.1',0,'running');
 for(const status of ['running','paused','stopping'])f.task('7.1',2,status);
 const now=await f.read();
 assert.equal(now.currentChapter,'8.1');
 assert.deepEqual(now.live.map(t=>[t.chapter_id,t.index]),[['7.1',1],['8.1',0]]);
 f.queue[0].current_chapter='7.1';
 f.emit('queue.item',{index:0,item:f.queue[0]});
 f.emit('run.state',{...f.run,task_index:2,task_name:'7.1#2'});f.task('7.1',2,'running');
 assert.equal((await f.read()).currentChapter,'7.1');
});


for(const stop of ['run.done','run.state','none'])for(const prior of ['ok','missing']){
 test('chapter revisit after '+stop+' retains the resumed row and video when previous result was '+prior,async()=>{
  const f=playingVideo(),old=(await f.read()).progress.video;
  const start=(chapter,index,seconds)=>{
   f.queue[0].current_chapter=chapter;
   f.emit('queue.item',{index:0,item:f.queue[0]});
   Object.assign(f.run,{task_index:index,task_name:chapter+'#'+index});
   f.emit('run.state',f.run);f.task(chapter,index,'running');
   f.progress({chapter_id:chapter,task_index:index,name:f.run.task_name,current_seconds:seconds});
  };
  if(prior==='ok')f.task('7.1',2,'ok');
  start('7.1',3,42);start('8.1',2,32);
  if(stop!=='none')f.emit(stop,stop==='run.state'?idle:{});
  start('7.1',3,68);
  const actual=(await f.read()).progress.video;
  for(const state of ['paused','stopping','running'])f.task('7.1',2,state);
  f.reports.queue.task_done++;
  f.progress(old);f.emit('run.state',f.run);
  const late=await f.read();
  assert.deepEqual(late.live.filter(t=>t.status==='running').map(t=>t.index),[3]);
  assert.deepEqual(late.progress.video,actual);
  assert.equal(late.progress.queue.task_done,f.reports.queue.task_done);
  assert.deepEqual(f.state.progress.video,old);
  f.progress({...actual,current_seconds:79});
  assert.equal((await f.read()).progress.video.current_seconds,79);
  start('7.1',2,11);
  const retry=await f.read();
  assert.deepEqual(retry.live.filter(t=>t.status==='running').map(t=>t.index),[2]);
  assert.equal(retry.progress.video.current_seconds,11);
  assert.equal(retry.progress.video.active,true);
 });
}
test('a stale report from another visited chapter cannot replace current media with the same name and index',async()=>{
 const f=playingVideo(),old=(await f.read()).progress.video;
 f.queue[0].current_chapter='8.1';
 f.emit('queue.item',{index:0,item:f.queue[0]});f.emit('run.state',f.run);f.task('8.1',2,'running');
 f.progress({chapter_id:'8.1',current_seconds:68});
 const next=await f.read();
 for(const completed of [false,true]){
  f.progress({...old,active:!completed,completed});
  assert.deepEqual((await f.read()).progress.video,next.progress.video);
 }
});
test('history follows a queued course, not its index, and is cleared if the course is removed',async()=>{
 const f=playingVideo(),old=(await f.read()).progress.video;
 const next={...f.run,task_index:3,task_name:'7.1#3'};
 f.emit('run.state',next);
 const other={...f.queue[0],clazz_id:'other'};
 f.emit('snapshot',{queue:[other,f.queue[0]],run:next});
 f.task('7.1',2,'running');
 assert.deepEqual((await f.read()).live.map(t=>t.index),[2]);
 f.emit('snapshot',{queue:f.queue,run:next});
 f.task('7.1',3,'running');f.progress({task_index:3,name:next.task_name,current_seconds:68});
 f.task('7.1',2,'running');f.progress(old);
 const late=await f.read();
 assert.deepEqual(late.live.filter(t=>t.status==='running').map(t=>t.index),[3]);
 assert.equal(late.progress.video.current_seconds,68);
 f.emit('queue.changed',{items:[]});
 f.emit('snapshot',{queue:f.queue,run:next});f.task('7.1',2,'running');
 assert.deepEqual((await f.read()).live.map(t=>t.index),[2]);
});
for(const removal of ['keep','remove','pending'])for(const order of ['rtp','tpr','prt']){
 test('a chapter re-entry ('+removal+', '+order+') accepts the first video and ignores superseded messages',async()=>{
  const f=playingVideo(),old=(await f.read()).progress.video;
  const run=(chapter,index)=>{
   Object.assign(f.run,{task_name:chapter+'#'+index,task_index:index});
   f.emit('run.state',f.run);
  };
  const play=(chapter,index,seconds)=>f.progress({chapter_id:chapter,task_index:index,name:chapter+'#'+index,current_seconds:seconds});
  run('7.1',3);f.task('7.1',3,'running');play('7.1',3,42);
  f.queue[0].current_chapter='8.1';
  f.emit('queue.item',{index:0,item:f.queue[0]});
  run('8.1',2);f.task('8.1',2,'running');play('8.1',2,31);
  const previous=(await f.read()).progress.video;
  f.emit('run.done',{});
  if(removal==='pending')f.emit('queue.item',{index:0,item:{pending_removal:true}});
  if(removal!=='keep')f.emit('queue.changed',{items:[]});
  f.queue[0]={...f.queue[0],current_chapter:'7.1'};
  f.emit('queue.changed',{items:f.queue});
  for(const op of order){
   if(op==='r')run('7.1',3);
   if(op==='t')f.task('7.1',3,'running');
   if(op==='p')play('7.1',3,68);
  }
  const current=(await f.read()).progress.video;
  assert.equal(current.active,true);assert.equal(current.current_seconds,68);
  for(const video of [old,previous]){
   for(const status of ['running','paused','stopping'])f.task(video.chapter_id,video.task_index,status);
   f.reports.queue.task_done++;
   f.progress(video);
   const view=await f.read({force:true});
   assert.deepEqual(view.live.filter(t=>t.status==='running').map(t=>[t.chapter_id,t.index]),[['7.1',3]]);
   assert.deepEqual(view.progress.video,current);
   assert.equal(view.progress.queue.task_done,f.reports.queue.task_done);
   assert.deepEqual(f.state.progress.video,video);
  }
  run('7.1',2);f.task('7.1',2,'running');play('7.1',2,11);
  assert.equal((await f.read()).progress.video.current_seconds,11);
  f.task('7.1',0,'running');play('7.1',0,9);
  assert.equal((await f.read()).progress.video.current_seconds,9,'an unseen task can still precede its runner');
 });
}
test('a queue-only revision while stopped does not turn the last position into a new sample',async()=>{
 const f=playingVideo();
 f.emit('run.done',{});f.reports.queue.task_done++;f.progress({});
 f.emit('run.state',f.run);
 assert.equal((await f.read()).progress.video.active,false);
});

test('chapter task history stays bounded and pending removal releases the owner',()=>{
 const f=chapterFixture();
 for(let i=0;i<300;i++){
  f.queue[0].current_chapter=String(i+1);
  f.emit('queue.item',{index:0,item:f.queue[0]});f.emit('run.state',f.run);
 }
 assert.equal(f.state.chapterHistory.size,256);
 f.emit('queue.item',{index:0,item:{pending_removal:true}});
 assert.equal(f.state.chapterHistory.size,0);
});

for(const removal of ['keep','remove','pending'])for(const lateChapter of ['7.1','8.1']){
 test('first sample survives '+removal+' with an intervening '+lateChapter+' report before runner confirmation',async()=>{
  const f=playingVideo(),old=(await f.read()).progress.video;
  const run=(chapter,index)=>{
   Object.assign(f.run,{task_name:chapter+'#'+index,task_index:index});
   f.emit('run.state',f.run);f.task(chapter,index,'running');
  };
  const play=(chapter,index,seconds)=>f.progress({chapter_id:chapter,task_index:index,name:chapter+'#'+index,current_seconds:seconds});
  run('7.1',3);play('7.1',3,42);
  f.queue[0].current_chapter='8.1';f.emit('queue.item',{index:0,item:f.queue[0]});
  run('8.1',2);play('8.1',2,31);
  const other=(await f.read()).progress.video;
  if(removal!=='keep'){
   f.emit('run.done',{});
   if(removal==='pending')f.emit('queue.item',{index:0,item:{pending_removal:true}});
   f.emit('queue.changed',{items:[]});
  }
  f.queue[0].current_chapter='7.1';f.emit('queue.changed',{items:f.queue});
  play('7.1',3,68);
  const current=structuredClone(f.reports.video);
  f.reports.queue.task_done++;f.progress(lateChapter==='7.1'?old:other);
  run('7.1',3);
  const result=await f.read({force:true});
  assert.deepEqual(result.progress.video,current);
  assert.equal(result.progress.queue.task_done,f.reports.queue.task_done);
  assert.equal(result.progress.revision,f.reports.revision);
  assert.deepEqual(f.state.progress.video,lateChapter==='7.1'?old:other);
  run('7.1',2);play('7.1',2,11);
  assert.equal((await f.read()).progress.video.current_seconds,11);
 });
}
for(const completed of [false,true])test('a previous course cannot displace the active course video, completed='+completed,async()=>{
 const f=playingVideo(),old=(await f.read()).progress.video;
 f.task('7.1',2,'ok');
 Object.assign(f.run,{active_index:1,task_index:1,task_name:'9.1#1'});
 f.emit('run.state',f.run);
 assert.equal((await f.read()).progress.video.active,false,'no new sample yet');
 f.emit('task.event',{queue_index:1,chapter_id:'9.1',index:1,name:'9.1#1',status:'running'});
 f.progress({queue_index:1,chapter_id:'9.1',task_index:1,name:'9.1#1',current_seconds:68});
 const current=(await f.read()).progress.video;
 f.reports.queue.task_done++;f.progress({...old,active:!completed,completed});
 const result=await f.read({queueIndex:0,force:true});
 assert.equal(result.queueIndex,0);
 assert.deepEqual(result.progress.video,current);
 assert.equal(result.progress.queue.task_done,f.reports.queue.task_done);
 assert.equal(f.state.progress.video.queue_index,0);
 f.progress({...current,current_seconds:79});
 assert.equal((await f.read()).progress.video.current_seconds,79);
 f.emit('run.done',{});
 assert.equal((await f.read()).progress.video.active,false);
});
test('same chapter retry accepts early video before runner and a late previous report',async()=>{
 const f=playingVideo();
 const run=index=>{
  Object.assign(f.run,{task_name:'7.1#'+index,task_index:index});
  f.emit('run.state',f.run);f.task('7.1',index,'running');
 };
 run(3);f.progress({task_index:3,name:'7.1#3',current_seconds:42});
 run(2);f.progress({task_index:2,name:'7.1#2',current_seconds:35});
 const old=(await f.read()).progress.video;
 f.progress({task_index:3,name:'7.1#3',current_seconds:68});
 run(3);f.progress(old);
 const result=await f.read({force:true});
 assert.equal(result.progress.video.active,true);
 assert.equal(result.progress.video.current_seconds,68);
});
for(const boundary of ['stop','removed','terminal','newChapter','differentName','otherRunner']){
 test('unconfirmed progress expires on '+boundary,async()=>{
  const f=playingVideo(),old=(await f.read()).progress.video;
  f.emit('run.done',{});
  f.progress({task_index:3,name:'7.1#3',current_seconds:68});
  if(boundary==='stop')f.emit('run.done',{});
  if(boundary==='removed'){f.emit('queue.changed',{items:[]});f.emit('queue.changed',{items:f.queue});}
  if(boundary==='terminal')f.progress({active:false,completed:true});
  if(boundary==='newChapter'){
   f.emit('queue.item',{index:0,item:{current_chapter:'8.1'}});
   f.emit('queue.item',{index:0,item:{current_chapter:'7.1'}});
  }
  if(boundary==='otherRunner')f.emit('run.state',f.run);
  f.progress(old);
  Object.assign(f.run,{task_index:3,task_name:boundary==='differentName'?'other':'7.1#3'});
  f.emit('run.state',f.run);f.task('7.1',3,'running');
  assert.notEqual((await f.read()).progress.video.current_seconds,68);
 });
}
for(const status of ['ok','failed','cancelled','stopped','done','server_done']){
 test('early next course report with missing media end cannot revive task status '+status,async()=>{
  const f=playingVideo();
  const old=(await f.read()).progress.video;
  assert.equal(old.current_seconds,540);
  f.task('7.1',2,status);
  f.progress({queue_index:1,chapter_id:'9.1',task_index:1,name:'9.1#1',current_seconds:17});
  const between=await f.read({force:true});
  assert.equal(between.live.find(t=>t.index===2).status,status);
  assert.equal(between.progress.video.active,false);
  assert.equal(between.progress.video.current_seconds,17);
  Object.assign(f.run,{active_index:1,task_index:1,task_name:'9.1#1'});
  f.emit('run.state',f.run);
  const after=await f.read({force:true});
  assert.equal(after.progress.video.active,true);
  assert.equal(after.progress.video.queue_index,1);
  assert.equal(after.progress.video.current_seconds,17);
  f.progress(old);
  assert.deepEqual((await f.read({force:true})).progress.video,after.progress.video);
 });
}
for(const crossing of [false,true])for(const ack of [false,true]){
 for(const order of ['pXrt','tpXFr','tpXRr','tpFXRr','tpXFrZ','tpXFRFr']){
  test((crossing?'course':'task')+' handoff '+order+' keeps early progress, previous result='+ack,async()=>{
   const f=playingVideo(),old=(await f.read()).progress.video;
   if(ack)f.task('7.1',2,'ok');
   const queue_index=crossing?1:0,chapter_id=crossing?'9.1':'7.1',index=3,name=chapter_id+'#3';
   const early={...old,queue_index,chapter_id,task_index:index,name,current_seconds:68};
   for(const step of order){
    if(step==='t')f.emit('task.event',{queue_index,chapter_id,index,name,status:'running'});
    if(step==='p')f.progress(early);
    if(step==='X')f.progress(old);
    if(step==='Z')f.progress({...old,current_seconds:28});
    if(step==='F')await f.read({force:true});
    if(step==='R')f.emit('run.state',f.run);
    if(step==='r'){
     Object.assign(f.run,{active_index:queue_index,task_index:index,task_name:name});
     f.emit('run.state',f.run);
    }
   }
   f.reports.queue.task_done++;f.progress(old);
   const result=await f.read({force:true});
   assert.deepEqual(result.progress.video,early);
   assert.equal(result.progress.revision,f.reports.revision);
   assert.equal(result.progress.queue.task_done,f.reports.queue.task_done);
   assert.deepEqual(f.state.progress.video,old);
   f.progress({...early,current_seconds:79});
   assert.equal((await f.read()).progress.video.current_seconds,79);
   Object.assign(f.run,{active_index:0,task_index:2,task_name:'7.1#2'});
   f.emit('run.state',f.run);f.task('7.1',2,'running');
   f.progress({...old,current_seconds:11});
   assert.equal((await f.read()).progress.video.current_seconds,11);
  });
 }
}
for(const status of ['ok','failed','cancelled']){
 test('a '+status+' task invalidates unconfirmed samples across repeated snapshots',async()=>{
  const f=playingVideo(),old=(await f.read()).progress.video;
  f.progress({task_index:3,name:'7.1#3',current_seconds:68});
  f.task('7.1',3,status);f.progress(old);
  await f.read({force:true});
  Object.assign(f.run,{task_index:3,task_name:'7.1#3'});
  f.emit('run.state',f.run);f.task('7.1',3,'running');
  assert.notEqual((await f.read()).progress.video.current_seconds,68);
  f.progress({task_index:3,name:'7.1#3',current_seconds:3});
  assert.equal((await f.read()).progress.video.current_seconds,3);
 });
}
for(const sameClass of [false,true]){
 test('re-adding the '+(sameClass?'same':'other')+' class excludes reports for a removed task',async()=>{
  const f=playingVideo();
  f.progress({current_seconds:23});
  const old=(await f.read()).progress.video;
  f.task('7.1',2,'ok');
  Object.assign(f.run,{task_index:3,task_name:'7.1#3'});
  f.emit('run.state',f.run);f.task('7.1',3,'running');
  f.progress({task_index:3,name:'7.1#3',current_seconds:52});
  f.emit('run.done',{});f.emit('queue.changed',{items:[]});
  if(!sameClass)f.queue[0].clazz_id='other';
  f.emit('snapshot',{queue:f.queue,run:{...f.run,running:false}});
  f.emit('run.state',f.run);f.task('7.1',3,'running');
  assert.equal((await f.read()).progress.video.active,false);
  f.progress({current_seconds:68});
  const current=(await f.read()).progress.video;
  f.reports.queue.task_done++;f.progress(old);
  f.emit('run.state',f.run);
  const late=await f.read({force:true});
  assert.deepEqual(late.progress.video,current);
  assert.deepEqual(f.state.progress.video,old);
  assert.equal(late.progress.queue.task_done,f.reports.queue.task_done);
  f.progress({...current,current_seconds:79});
  assert.equal((await f.read()).progress.video.current_seconds,79);
  Object.assign(f.run,{task_index:2,task_name:'7.1#2'});
  f.emit('run.state',f.run);f.task('7.1',2,'running');
  f.progress({...old,current_seconds:11});
  const retry=await f.read();
  assert.equal(retry.progress.video.active,true);
  assert.equal(retry.progress.video.current_seconds,11);
 });
}
for(const status of ['ok','done','server_done','failed','cancelled','stopped'])for(const mediaEnd of [true,false]){
 test(status+' rejects a late active report after two polls, media end='+mediaEnd,async()=>{
  const f=playingVideo();
  f.progress({duration_seconds:100,current_seconds:68});
  const active=(await f.read()).progress.video;
  if(mediaEnd)f.progress({active:false,completed:true,current_seconds:100});
  f.task('7.1',2,status);
  f.emit('run.state',f.run);
  for(let i=0;i<2;i++){
   const reading=await f.read({force:true});
   assert.equal(reading.progress.video.active,false);
   assert.equal(reading.progress.video.completed,mediaEnd);
   assert.equal(reading.progress.video.current_seconds,mediaEnd?100:68);
  }
  f.reports.queue.task_done++;f.progress(active);
  const last=await f.read({force:true});
  assert.equal(last.progress.video.active,false);
  assert.equal(last.progress.video.completed,mediaEnd);
  assert.equal(last.progress.video.current_seconds,mediaEnd?100:68);
  assert.equal(last.progress.revision,f.reports.revision);
  assert.equal(last.progress.queue.task_done,f.reports.queue.task_done);
  assert.deepEqual(f.state.progress.video,active);
  assert.equal(last.live.find(t=>t.index===2).status,status);
  f.emit('run.done',{});
  assert.deepEqual((await f.read()).progress.video,last.progress.video);
  f.emit('run.state',f.run);f.task('7.1',2,'running');
  assert.deepEqual((await f.read()).progress.video,last.progress.video);
  f.progress({...active,current_seconds:11});
  const retry=await f.read({force:true});
  assert.equal(retry.progress.video.active,true);
  assert.equal(retry.progress.video.current_seconds,11);
 });
}
