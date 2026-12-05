'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),State=require('../src/star-panel/task-state.js');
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
