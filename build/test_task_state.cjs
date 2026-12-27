'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),State=require('../src/star-panel/task-state.js');
test('non-boolean isPassed on a media row does not finish it in either window',()=>{
 for(const isPassed of [false,'false','0','true',1,0,null,{},[]]){
  for(const flags of [{isPassed},{extra:{isPassed}},{server_done:isPassed},{finished:isPassed}]){
   const row={task_type:'video',status:'pending',...flags};
   assert.equal(State.status(row),'pending');
   assert.deepEqual(State.chapter({tasks:[row]}),{status:'pending',remaining:1});
   assert.equal(State.displayStatus(row,undefined,{run:{running:false}}),'pending');
  }
 }
 for(const task_type of ['video','audio']){
  const stale={task_type,finished:false,extra:{is_job:true,isPassed:true}};
  assert.equal(State.status(stale),'pending');
  assert.equal(State.status(stale,{status:'ok'}),'ok');
  assert.equal(State.status({...stale,finished:true}),'done');
 }
 assert.equal(State.status({isPassed:true}),'done');
 assert.equal(State.status({extra:{isPassed:true}}),'done');
 assert.equal(State.status({isPassed:'false'},{status:'failed'}),'failed');
});
test('legacy task and chapter flags require booleans and still accept valid status strings',()=>{
 for(const value of [false,'false','0','true',0,1,null,{},[]]){
  for(const flags of [{done:value},{local_done:value},{completion_verified:value},{extra:{completion_verified:value}}]){
   const task={task_type:'video',status:'pending',...flags};
   assert.equal(State.status(task),'pending');
   assert.equal(State.displayStatus(task,undefined,{run:{running:false}}),'pending');
   assert.equal(State.course([{has_points:true,tasks:[task]}]).complete,false);
   assert.equal(State.status({...task,task_type:'workid'}),'pending');
   assert.equal(State.status(task,{status:'failed'}),'failed');
   assert.equal(State.status(task,{status:'ok'}),'ok');
  }
  const chapter={has_points:true,finished:value};
  assert.equal(State.chapter(chapter).status,'pending');
  assert.notEqual(State.course([chapter])?.complete,true);
 }
 for(const [task,status] of [[{done:true},'done'],[{local_done:true},'local_done'],[{status:'done'},'done'],
  [{status:'skipped'},'local_done'],[{status:'local_done'},'local_done'],[{task_type:'workid',done:true},'unverified']]){
  assert.equal(State.status(task),status);
 }
 assert.equal(State.chapter({has_points:true,finished:true}).status,'done');
 assert.equal(State.chapter({has_points:true,catalog_state:'done',finished:'false'}).status,'done');
});
test('a partial chapter gets only its own missing rows without overriding known results',()=>{
 const finished={index:1,chapter_id:'B',finished:true,name:'submitted'};
 const tree=[{id:'A',tasks:[]},{id:'B',tasks:[finished]}];
 const rows=[{chapter_id:'A',index:0,name:'wrong'},{chapter_id:'B',index:0,name:'video'},
  {chapter_id:'B',index:1,finished:false},{chapter_id:'B',index:2,name:'document'}];
 const filled=State.fillChapterTasks(tree,'B',rows);
 assert.deepEqual(filled[1].tasks,[rows[1],finished,rows[3]]);
 assert.equal(filled[0],tree[0]);assert.equal(tree[1].tasks.length,1);
 assert.equal(State.fillChapterTasks(filled,'B',rows),filled);
 assert.equal(State.fillChapterTasks(tree,'B',[rows[0]]),tree);
});
test('a truncated chapter uses a matching runner total until the rows arrive',()=>{
 const node={jobcount:2,tasks:[{index:0,name:'intro'}]},current={index:0};
 const run={task_index:0,task_name:'intro',task_total:3};
 assert.equal(State.chapterTaskCount(node,current,run),3);
 assert.equal(State.chapterTaskCount(node,current,{...run,task_name:'old'}),1);
 node.tasks.push({index:1,name:'next'});
 assert.equal(State.chapterTaskCount(node,current,run),2,'a complete new chapter beats the old total');
});
test('a confirmed task can be shown during a dual detail delay without modifying results or counts',()=>{
 const confirmed={index:0,name:'submitted',status:'server_done'},failed={index:2,name:'quiz',status:'failed'};
 const node={id:'B',has_points:true,jobcount:2,tasks:[confirmed,failed]},tree=[{id:'A',tasks:[]},node];
 const run={running:true,active_index:0,task_index:1,task_name:'next',task_total:3};
 const data={tree,queue:[{current_chapter:'B'}],queueIndex:0,currentChapter:'B',run};
 const event={chapter_id:'B',index:1,name:'next',status:'running'},before=State.course(tree);
 const current=State.active({...data,live:[event]});
 const projected=State.displayTasks(node,current);
 assert.deepEqual(projected.map(t=>t.name),['submitted','next','quiz']);
 assert.equal(projected[0],confirmed);assert.equal(projected[2],failed);
 assert.equal(State.displayTasks(tree[0],current),tree[0].tasks);
 assert.equal(State.chapterTaskCount(node,current,run),3);
 for(const phase of ['running','paused','stopping']){
  const context={current,run:{...run,[phase]:true},chapter:'B',index:1,queueIndex:0};
  assert.equal(State.displayStatus(projected[1],event,context),phase);
 }
 assert.deepEqual(node.tasks,[confirmed,failed]);assert.deepEqual(State.course(tree),before);
 const restored=State.fillChapterTasks(tree,'B',[{...event,task_type:'video'}]);
 const next=State.active({...data,tree:restored,live:[event]});
 assert.equal(next.pendingTask,undefined);
 assert.equal(State.displayTasks(restored[1],next),restored[1].tasks);
 assert.equal(State.displayTasks(restored[1],current),restored[1].tasks);
 assert.equal(restored[1].tasks[1].task_type,'video');
});
test('temporary rows reject stale, ambiguous, terminal and unrelated task or media reports',()=>{
 const node={id:'B',has_points:true,tasks:[]};
 const run={running:true,active_index:0,task_index:0,task_name:'same name',task_total:2};
 const data={tree:[node],queue:[{current_chapter:'B'}],queueIndex:0,currentChapter:'B',run};
 const event={queue_index:0,chapter_id:'B',index:0,name:'same name',status:'running'};
 const video={queue_index:0,chapter_id:'B',task_index:0,name:'same name',active:true,completed:false};
 const rows=extra=>State.displayTasks(node,State.active({...data,...extra}));
 assert.equal(rows({progress:{video}}).length,1);
 assert.equal(rows({live:[event]}).length,1);
 assert.equal(rows({}).length,0);
 for(const status of ['ok','server_done','failed','skipped','unverified','partial','cancelled']){
  assert.equal(rows({live:[{...event,status}],progress:{video}}).length,0,status);
 }
 for(const change of [{name:'old'},{queue_index:1},{chapter_id:'A'},{index:1}]){
  assert.equal(rows({live:[{...event,...change}]}).length,0);
 }
 for(const change of [{name:'old'},{queue_index:1},{chapter_id:'A'},{task_index:1},{active:false},{completed:true}]){
  assert.equal(rows({progress:{video:{...video,...change}}}).length,0);
 }
 for(const change of [{running:false},{active_index:1},{task_name:''},{task_total:0},{task_index:1}]){
  assert.equal(rows({live:[event],run:{...run,...change}}).length,0);
 }
 for(const item of [{current_chapter:'A'},{mode:'homework'},{pending_removal:true}]){
  assert.equal(rows({live:[event],queue:[item]}).length,0);
 }
 for(const change of [{has_points:false},{is_container:true},{id:'A'}]){
  assert.equal(rows({live:[event],tree:[{...node,...change}]}).length,0);
 }
});
test('course resources show neutral status without hiding an unfinished sibling',()=>{
 for(const type of ['image_resource','attachment_resource']){
  const task={type,done:true,finished:true,server_done:true,status:'failed'};
  assert.equal(State.status(task,{status:'server_done'}),'resource');
  assert.equal(State.displayStatus(task,null,{current:{chapter:'c',index:0},chapter:'c',index:0,run:{running:true}}),'resource');
  assert.deepEqual(State.chapter({has_points:true,tasks:[task,{type:'video',done:false}]}),{status:'pending',remaining:1});
  assert.deepEqual(State.chapter({has_points:true,tasks:[task,{type:'video',done:true}]}),{status:'done',remaining:0});
  assert.deepEqual(State.chapter({jobcount:0,has_points:false,tasks:[task]}),{status:'empty',remaining:0});
 }
 for(const type of ['image','attachment']){
  assert.equal(State.status({type,done:true}),'unverified');
  assert.equal(State.status({type,status:'manual'}),'manual');
  assert.equal(State.status({type,server_done:true}),'server_done');
 }
});
test('monitor explains actual video speed, permission fallback and deferred changes',()=>{
 assert.match(State.playbackHint(null,true),/等待视频开始/);
 const video={active:true,beisu:2,auto_enabled:true,decision_reason:'non_job_video_allowed'};
 assert.match(State.playbackHint(video,true),/本视频 2×.*非任务点视频允许倍速/);
 assert.match(State.playbackHint(video,false),/下一视频使用手动倍速/);
 assert.match(State.playbackHint({...video,beisu:1,decision_reason:'school_disallowed'},true),/本视频 1×.*学校未开放倍速/);
 assert.match(State.playbackHint({...video,beisu:1,decision_reason:'metadata_unavailable'},true),/许可未确认/);
 assert.match(State.playbackHint({...video,active:false,beisu:3.5,auto_enabled:false},false),/上一视频 3.5×.*手动/);
 assert.match(State.playbackHint({...video,auto_enabled:false},true),/下一视频自动/);
});
test('reopened panel restores running task from snapshot without historical task events',()=>{
 const data={queueIndex:0,currentChapter:'37',run:{running:true,active_index:0,task_index:0},live:[]};
 const current=State.active(data),context={current,run:data.run,chapter:'37',index:0};
 const task={type:'video',done:false};
 assert.equal(State.displayStatus(task,undefined,context),'running');
 assert.equal(State.displayStatus(task,undefined,{...context,chapter:'36'}),'pending');
 assert.equal(State.displayStatus(task,undefined,{...context,index:1}),'pending');
 assert.equal(State.displayStatus(task,undefined,{...context,current:State.active({...data,queueIndex:1})}),'pending');
 assert.equal(State.chapter({id:'37',state:'running',tasks:[task,{type:'workid',done:false}]},(t,i,c)=>State.displayStatus(t,undefined,{...context,index:i,chapter:c})).status,'running');
 for(const [flag,expected] of [['paused','paused'],['stopping','stopping']]){
  assert.equal(State.displayStatus(task,undefined,{...context,run:{...data.run,[flag]:true}}),expected);
 }
 assert.equal(State.displayStatus({...task,finished:true},undefined,context),'done');
 assert.equal(State.displayStatus(task,{status:'ok'},{...context,current:null}),'ok');
 assert.equal(State.displayStatus(task,{status:'running'},{...context,current:null,run:{running:false}}),'pending');
});
test('new task results reconcile stale chapter catalogue badges',()=>{
 const chapter={id:'27',has_points:true,catalog_state:'pending',catalog_unfinished:1,tasks:[{done:true},{status:'pending',finished:true}]};
 assert.deepEqual(State.chapter(chapter),{status:'done',remaining:0});
 chapter.tasks[1]={status:'pending'};assert.deepEqual(State.chapter(chapter),{status:'pending',remaining:1});
 chapter.catalog_state='done';assert.equal(State.chapter(chapter).status,'pending');
 assert.equal(State.chapter(chapter,(t,i)=>State.status(t,i===1?{status:'running'}:null)).status,'running');
 assert.equal(State.chapter(chapter,(t,i)=>State.status(t,i===1?{status:'failed'}:null)).status,'failed');
 assert.equal(State.chapter({...chapter,tasks:[]}).status,'done');
});
test('one failed sibling cannot override the active subsection phase',()=>{
 for(const phase of ['running','paused','stopping']){
  const chapter={id:'21.1',state:'failed',tasks:[{type:'video',status:phase},{type:'workid',status:'failed'}]};
  assert.deepEqual(State.chapter(chapter),{status:phase,remaining:2});
  assert.equal(State.course([chapter]).complete,false);
 }
 const terminal={id:'21.1',state:'running',tasks:[{type:'video',status:'done'},{type:'workid',status:'failed'}]};
 assert.deepEqual(State.chapter(terminal),{status:'failed',remaining:1});
 assert.equal(State.course([terminal]).complete,false);
});
test('a missed previous completion event cannot override the current paused or stopping task',()=>{
 for(const phase of ['paused','stopping']){
  const run={running:true,active_index:0,task_index:1,[phase]:true};
  const live=[{chapter_id:'c',index:0,status:'running'},{chapter_id:'c',index:1,status:'running'}];
  const current=State.active({run,queueIndex:0,currentChapter:'c',live});
  const chapter={id:'c',tasks:[{index:0,type:'video',status:'running',finished:true},{index:1,type:'workid',status:'pending'}]};
  const getStatus=(task,index,id)=>State.displayStatus(task,live[index],{current,chapter:id,index,run});
  assert.equal(getStatus(chapter.tasks[0],0,'c'),'done');
  assert.equal(getStatus(chapter.tasks[1],1,'c'),phase);
  assert.deepEqual(State.chapter(chapter,getStatus),{status:phase,remaining:1});
 }
});
test('discarding noncurrent running markers preserves actual failure and confirmation evidence',()=>{
 const context={current:{chapter:'c',index:1},chapter:'c',index:0,run:{running:true,paused:true}};
 for(const status of ['failed','manual','partial','unverified'])assert.equal(State.displayStatus({type:'workid',status},{status:'running'},context),status);
 assert.equal(State.displayStatus({type:'workid',status:'running',completion_verified:true},{status:'running'},context),'done');
 assert.equal(State.displayStatus({type:'video',status:'running'},{status:'running'},context),'pending');
 assert.equal(State.displayStatus({type:'video',status:'running'},{status:'running'},{...context,current:null}),'running','Without a known current identity, do not guess which event is stale');
 assert.equal(State.displayStatus({type:'video',status:'running',finished:true},{status:'running'},{...context,index:1}),'paused','The actual current task remains active even when explicitly replaying a completed task');
});
test('switching chapters never assigns an old position to an unrelated row',()=>{
 const run={running:true,active_index:0,task_index:1,task_name:'前章末尾'};
 const tree=[{id:'a',tasks:[{name:'前章开头',done:true},{name:'前章末尾',done:true}]},
  {id:'b',tasks:[{name:'新章开头'},{name:'新章第二项'}]}];
 const data={run,tree,queueIndex:0,currentChapter:'b'};
 assert.equal(State.active(data),null,'new chapter arrives before its run state');
 assert.equal(State.active({...data,currentChapter:'a'}),null,'completed previous task');
 const next={...run,task_index:0,task_name:'新章开头'};
 assert.equal(State.active({...data,currentChapter:'a',run:next}),null,'run state arrives first');
 assert.equal(State.active({...data,tree:[{id:'b',tasks:[]}]}),null,'chapter has not loaded any rows');
 assert.equal(State.active({...data,run:next}).key,'0:b:0');
 assert.equal(State.active({...data,live:[{chapter_id:'b',index:0,status:'running'}]}).key,'0:b:0','explicit live evidence outranks the old run');
 assert.equal(State.active({...data,tree:[{id:'b',tasks:[{index:1,name:'前章末尾',server_done:true}]}]}),null);
 assert.equal(State.active({...data,tree:[{id:'b',tasks:[{index:1,name:'前章末尾',task_type:'image_resource'}]}]}),null);
});
test('stale running markers do not leak through during a handoff with conflicting task names',()=>{
 const task={name:'前章任务',status:'running',finished:true};
 const context={current:null,chapter:'a',index:0,run:{running:true,active_index:0,task_index:0,task_name:'下一章任务'},queueIndex:0};
 assert.equal(State.displayStatus(task,null,context),'done');
 assert.equal(State.displayStatus({name:'前章任务',status:'running'},null,context),'pending');
 assert.equal(State.displayStatus({...task,status:'failed'},null,context),'failed');
 assert.equal(State.displayStatus(task,null,{...context,current:{chapter:'a',index:0}}),'running');
 const between={...context,currentChapter:'b',run:{...context.run,task_name:task.name}};
 assert.equal(State.displayStatus(task,{status:'running'},between),'done','new chapter with the old run must not revive the previous row');
 assert.equal(State.displayStatus({...task,finished:false},{status:'running'},between),'pending');
 assert.equal(State.displayStatus(task,{status:'failed'},between),'failed');
});
test('current task belongs only to the executing course and uses stable chapter/task identity',()=>{
 const data={queueIndex:1,currentChapter:'27',run:{running:true,active_index:1,task_index:2},live:[{chapter_id:'26',index:0,status:'running'},{chapter_id:'27',index:1,status:'running'}]};
 assert.deepEqual(State.active(data),{chapter:'27',index:1,key:'1:27:1'});
 assert.equal(State.active({...data,queueIndex:0}),null);assert.equal(State.active({...data,run:{...data.run,running:false}}),null);
 assert.equal(State.active({...data,currentChapter:'28'}).index,2);
 assert.equal(State.active({...data,run:{...data.run,task_index:1},live:[{chapter_id:'27',index:1,status:'done'}]}),null);
});
test('course completion needs a full, nonempty task tree and reconciles stale catalogue counts',()=>{
 const complete={id:'27',has_points:true,catalog_state:'pending',catalog_unfinished:1,tasks:[{done:true}]};
 assert.equal(State.course([complete]).complete,true);
 assert.equal(State.course([complete,{id:'28',has_points:true,catalog_state:'pending',tasks:[]}]),null);
 assert.equal(State.course([{id:'0',is_container:true},{id:'1',has_points:false}]),null);
 assert.equal(State.course([]),null);
 assert.equal(State.course([complete],()=> 'running').complete,false);
});

test('task evidence separates quiz confirmation from valid video local skips',()=>{
 const quiz={task_type:'work',done:true,local_done:true};
 assert.equal(State.status(quiz),'unverified');
 assert.equal(State.status({...quiz,status:'ok'}),'unverified','Persisted old ok is not a submission readback');
 assert.equal(State.status(quiz,{status:'skipped'}),'unverified');
 assert.equal(State.status({...quiz,completion_verified:true},{status:'skipped'}),'local_done');
 assert.equal(State.status({...quiz,finished:true},{status:'skipped'}),'done');
 assert.equal(State.status({...quiz,server_done:true}),'server_done');
 assert.equal(State.status({...quiz,extra:{isPassed:true}}),'done');
 assert.equal(State.status({...quiz,isPassed:true}),'done');
 assert.equal(State.status({task_type:'video',status:'ready',finished:false}),'pending');
 assert.equal(State.status(quiz,{status:'ok'}),'ok','A current scheduler finished event is affirmative evidence');
 assert.equal(State.status({task_type:'video',local_done:true},{status:'skipped'}),'local_done');
 assert(State.done.has('local_done'));assert(!State.done.has('skipped'));assert(!State.done.has('unverified'));
});

test('partial and failure override old flags and cannot complete chapters or courses',()=>{
 for(const state of ['partial','failed','manual']){
  const task={task_type:'work',done:true,finished:true,server_done:true,completion_verified:true};
  assert.equal(State.status(task,{status:state}),state);
  const chapter={id:'c',state:'done',catalog_state:'done',finished:true,has_points:true,tasks:[task]};
  const summary=State.chapter(chapter,t=>State.status(t,{status:state}));
  assert.equal(summary.status,state);assert.equal(summary.remaining,1);
  assert.equal(State.course([chapter],t=>State.status(t,{status:state})).complete,false);
  assert.equal(State.chapter({...chapter,state,tasks:[]}).status,state);
 }
 const stale={id:'c',state:'done',catalog_state:'done',has_points:true,tasks:[{type:'workid',done:true}]};
 assert.equal(State.chapter(stale).status,'unverified');assert.equal(State.course([stale]).known,false);
});
test('waiting and stopped courses discard transient markers but retain actual results',()=>{
 for(const run of [{running:true,active_index:0,paused:true},{running:false,active_index:1,stopping:true}]){
  const opts={queueIndex:1,run,current:null,chapter:'b',index:0};
  assert.equal(State.inactiveCourse(run,1),true);
  for(const status of ['running','paused','stopping']){
   assert.equal(State.displayStatus({status},null,opts),'pending');
   assert.equal(State.displayStatus({status:'failed'},{status},opts),'failed');
   assert.equal(State.displayStatus({finished:true},{status},opts),'done');
   assert.equal(State.displayStatus({status},{status:'ok'},opts),'ok');
  }
 }
 assert.equal(State.chapter({state:'running',has_points:true},undefined,true).status,'pending');
 assert.equal(State.chapter({state:'running',finished:true},undefined,true).status,'done');
});

test('the complete chapter tree absorbs a legacy cumulative list without duplicates on handoff',()=>{
 const prior=Array.from({length:3},(_,index)=>({index,chapter_id:'83',name:'A'+index,type:'video'}));
 const own=['intro','principles','correction','slides','slides'].map((name,index)=>({name,index,task_type:index<3?'video':'document',done:index>=3}));
 const tree=[{id:'83',tasks:prior},{id:'9',tasks:[]},{id:'91',tasks:own}];
 const received=prior.concat(own.map(({name,index,task_type:type})=>({chapter_id:'91',name,type,index:index+3})));
 assert.equal(State.fillChapterTasks(tree,'91',received),tree);
 assert.equal(own.length,5);assert.equal(received[3].index,3);
 // Repeated names at different positions are still separate tasks.
 const partial=[{id:'91',tasks:own.slice(0,4)}];
 const local=received.slice(3).map((t,index)=>({...t,index}));
 const filled=State.fillChapterTasks(partial,'91',local);
 assert.deepEqual(filled[0].tasks.map(t=>t.index),[0,1,2,3,4]);
 assert.equal(filled[0].tasks.filter(t=>t.name==='slides').length,2);
});
