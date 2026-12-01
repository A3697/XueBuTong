'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {TaskWatchdog,STALL_MS,VIDEO_STALL_MS,REFRESH_GRACE_MS}=require('../src/fusion/task-watchdog.cjs');
const {AutomaticRelogin,INTERVAL}=require('../src/fusion/automatic-relogin.cjs');
const clone=value=>JSON.parse(JSON.stringify(value));
function deferred(){let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return{promise,resolve,reject};}
function harness({video=false}={}){
 let now=0,serial=0,last=null;
 const calls=[],logs=[],hooks={},sleepCalls=[];
 const makeRuntime=running=>({uid:'qa-only',serial:serial++,enhanced:true,loggedIn:true,state:'running',stopping:false,exited:false,
  run:{running,paused:false,stopping:false,active_index:0,task_index:0,task_done:0,task_total:2},
  progress:{revision:1,queue:{task_done:0,task_total:2,course_done:0,course_total:1,restore_ready:true},
   video:{active:video,queue_index:0,chapter_id:'1',task_index:0,current_seconds:0}},
  socket:{close(){calls.push(['socket-close']);}}});
 const original=makeRuntime(true);
 const controller={runtimes:new Map([[original.uid,original]]),startCancellations:new Map(),
  automaticRelogin:{jobs:new Map(),remaining:()=>last===null?0:Math.max(0,last+INTERVAL-now),reserve(){last=now;calls.push(['reserve',now]);}},
  appendLog(uid,level,text){logs.push({uid,level,text});},
  async onRefreshHtml(){calls.push(['refresh']);await hooks.refresh?.();},
  async request(r,method,url,body){
   calls.push(['request',r.serial,method,url,body]);
   const override=await hooks.request?.(r,method,url,body);
   if(override!==undefined)return override;
   if(url==='/api/run'&&method==='GET')return clone(r.run);
   if(url==='/api/integration/monitor-progress')return clone(r.progress);
   if(url==='/api/integration/run-options')return {ignore_progress:true,submit:true};
   if(url==='/api/run/start'){r.run.running=true;return{accepted:true};}
   if(url==='/api/run/stop'){r.run.running=false;return{accepted:true};}
   throw Error('unhandled fixture request '+url);
  },
  async stopRuntime(uid){calls.push(['stop-runtime']);await hooks.stop?.();const r=this.runtimes.get(uid);if(r){r.stopping=true;r.exited=true;this.runtimes.delete(uid);}},
  start({uid}){
   calls.push(['start-runtime']);const cancellation=new AbortController();this.startCancellations.set(uid,cancellation);
   return(async()=>{
    if(hooks.start)await Promise.race([hooks.start(),new Promise((_,reject)=>cancellation.signal.addEventListener('abort',()=>reject(cancellation.signal.reason),{once:true}))]);
    cancellation.signal.throwIfAborted();const next=makeRuntime(false);this.runtimes.set(uid,next);return{};
   })().finally(()=>{if(this.startCancellations.get(uid)===cancellation)this.startCancellations.delete(uid);});
  }};
 const watchdog=new TaskWatchdog(controller,{now:()=>now,sleep:async ms=>{sleepCalls.push(ms);if(hooks.sleep)await hooks.sleep(ms);else now+=ms;},setTimer:()=>({unref(){}}),clearTimer(){}});
 return{controller,watchdog,original,calls,logs,hooks,sleepCalls,advance:ms=>now+=ms,now:()=>now,
  latest:()=>controller.runtimes.get(original.uid),count:name=>calls.filter(c=>c[0]===name).length,
  posts:url=>calls.filter(c=>c[0]==='request'&&c[2]==='POST'&&c[3]===url),
  async prime(){await watchdog.inspect(original);},
  async refresh(){await this.prime();now+=video?VIDEO_STALL_MS:STALL_MS;await watchdog.inspect(original);},
  async recover(){await this.refresh();now+=REFRESH_GRACE_MS;await watchdog.inspect(original);}};
}

test('video stall refreshes at three minutes then restarts after two; confirmed progress is never ignored',async()=>{
 const h=harness({video:true});await h.prime();h.advance(VIDEO_STALL_MS-1);await h.watchdog.inspect(h.original);assert.equal(h.count('refresh'),0);
 h.advance(1);await h.watchdog.inspect(h.original);assert.equal(h.count('refresh'),1);assert.equal(h.count('stop-runtime'),0);assert.equal(h.posts('/api/run/start').length,0);
 h.advance(REFRESH_GRACE_MS-1);await h.watchdog.inspect(h.original);assert.equal(h.count('stop-runtime'),0);
 h.advance(1);await h.watchdog.inspect(h.original);assert.equal(h.count('stop-runtime'),1);assert.equal(h.count('start-runtime'),1);
 const start=h.posts('/api/run/start')[0];assert.deepEqual(start[4],{ignore_progress:false,submit:true});assert.notEqual(start[1],h.original.serial);
 assert.equal(h.latest().run.running,true);assert.ok(h.logs.some(x=>x.level==='INFO'));assert.ok(h.calls.findIndex(c=>c[0]==='stop-runtime')<h.calls.findIndex(c=>c[0]==='start-runtime'));
 h.watchdog.dispose();
});

test('non-video tasks use ten minutes and healthy video reports reset the stall clock',async()=>{
 const h=harness();await h.prime();h.advance(VIDEO_STALL_MS);await h.watchdog.inspect(h.original);assert.equal(h.count('refresh'),0);
 h.advance(STALL_MS-VIDEO_STALL_MS);await h.watchdog.inspect(h.original);assert.equal(h.count('refresh'),1);
 const v=harness({video:true});await v.prime();v.advance(VIDEO_STALL_MS-1);v.original.progress.video.current_seconds=120;await v.watchdog.inspect(v.original);
 v.advance(VIDEO_STALL_MS-1);await v.watchdog.inspect(v.original);assert.equal(v.count('refresh'),0);v.advance(1);await v.watchdog.inspect(v.original);assert.equal(v.count('refresh'),1);
 h.watchdog.dispose();v.watchdog.dispose();
});

test('timestamps, revised snapshots and changing log text cannot conceal a stuck task',async()=>{
 const h=harness({video:true});await h.prime();
 for(let i=1;i<=3;i++){h.advance(60000);h.original.progress.revision++;h.original.progress.video.updated_at=h.now();
  h.watchdog.observe(h.original,{type:'status.action',payload:{text:'retry at '+h.now()}});
  await h.watchdog.inspect(h.original);
 }
 assert.equal(h.count('refresh'),1);h.watchdog.dispose();
});

test('changing messages and repeated task state cycles are not new progress',async()=>{
 const h=harness({video:true});await h.prime();
 for(const status of ['running','failed'])h.watchdog.observe(h.original,{type:'task.event',payload:{queue_index:0,chapter_id:'1',index:0,status,message:'first'}});
 for(let i=1;i<=3;i++){h.advance(60000);for(const status of ['running','failed'])h.watchdog.observe(h.original,{type:'task.event',payload:{queue_index:0,chapter_id:'1',index:0,status,message:'attempt '+i}});await h.watchdog.inspect(h.original);}
 assert.equal(h.count('refresh'),1);h.watchdog.dispose();
});

test('a paused run response wins even when the progress endpoint fails',async()=>{
 const h=harness();await h.prime();h.advance(STALL_MS);h.original.run.paused=true;
 h.hooks.request=async(r,method,url)=>{if(url==='/api/integration/monitor-progress')throw Error('timeout');};
 await h.watchdog.inspect(h.original);assert.equal(h.count('refresh'),0);assert.equal(h.count('stop-runtime'),0);assert.equal(h.watchdog.state(h.original).active,false);h.watchdog.dispose();
});

test('progress survives intermittent endpoint failures and advances with run endpoint unavailable',async()=>{
 const h=harness({video:true});await h.prime();h.advance(VIDEO_STALL_MS-1);
 h.hooks.request=async(r,method,url)=>{if(url==='/api/integration/monitor-progress')throw Error('timeout');};await h.watchdog.inspect(h.original);
 h.hooks.request=async(r,method,url)=>{if(url==='/api/run')throw Error('timeout');};h.original.progress.video.current_seconds=120;await h.watchdog.inspect(h.original);
 h.advance(VIDEO_STALL_MS-1);await h.watchdog.inspect(h.original);assert.equal(h.count('refresh'),0);
 h.advance(1);await h.watchdog.inspect(h.original);assert.equal(h.count('refresh'),1);h.watchdog.dispose();
});

test('both local endpoints hanging can recover a previously observed active worker',async()=>{
 const h=harness();await h.prime();h.hooks.request=async()=>{throw Error('timeout');};h.advance(STALL_MS);await h.watchdog.inspect(h.original);assert.equal(h.count('refresh'),1);h.watchdog.dispose();
});

test('inactive, native, manual pause and validation states never trigger automatic restart',async()=>{
 for(const change of [r=>r.run.running=false,r=>r.run.paused=true,r=>r.run.stopping=true,r=>r.enhanced=false,r=>r.sessionDisplaced=true]){
  const h=harness();await h.prime();change(h.original);h.advance(STALL_MS*2);await h.watchdog.inspect(h.original);assert.equal(h.count('refresh'),0);h.watchdog.dispose();
 }
 for(const type of ['integration.recovery-cancel','integration.risk-blocked','integration.session-displaced']){
  const h=harness();await h.prime();h.watchdog.observe(h.original,{type,payload:{}});h.advance(STALL_MS*2);
  h.watchdog.observe(h.original,{type:'run.state',payload:{running:false}});h.watchdog.observe(h.original,{type:'run.state',payload:{running:true}});
  await h.watchdog.inspect(h.original);assert.equal(h.count('refresh'),0);assert.equal(h.watchdog.state(h.original).held,true);h.watchdog.dispose();
 }
});

test('manual arm starts a fresh observation window and invalidates in-flight poll responses',async()=>{
 const h=harness();await h.prime();h.advance(STALL_MS);const gate=deferred(),entered=deferred();
 h.hooks.request=async(r,method,url)=>{if(url==='/api/run'){entered.resolve();await gate.promise;}};
 const poll=h.watchdog.inspect(h.original);await entered.promise;h.watchdog.cancel(h.original.uid);h.watchdog.arm(h.original.uid);gate.resolve();await poll;
 assert.equal(h.count('refresh'),0);assert.equal(h.watchdog.state(h.original).active,false);h.hooks.request=null;await h.watchdog.inspect(h.original);assert.equal(h.count('refresh'),0);h.watchdog.dispose();
});

test('parallel timer inspections share one in-flight request pair',async()=>{
 const h=harness(),gate=deferred(),entered=deferred();h.hooks.request=async(r,method,url)=>{if(url==='/api/run'){entered.resolve();await gate.promise;}};
 const first=h.watchdog.inspect(h.original);await entered.promise;await h.watchdog.tick();await h.watchdog.inspect(h.original);
 assert.equal(h.calls.filter(c=>c[0]==='request').length,2);gate.resolve();await first;h.watchdog.dispose();
});

test('shared re-login cooldown is rechecked and recovery stops if work advances while waiting',async()=>{
 const h=harness();await h.refresh();h.advance(REFRESH_GRACE_MS);h.controller.automaticRelogin.reserve(h.original.uid);
 h.hooks.sleep=async ms=>{h.advance(ms);h.original.run.task_done=1;};await h.watchdog.inspect(h.original);
 assert.deepEqual(h.sleepCalls,[INTERVAL]);assert.equal(h.count('stop-runtime'),0);assert.equal(h.count('reserve'),1);h.watchdog.dispose();
});

test('shared persisted limiter enforces two minutes after another controller is constructed',t=>{
 const fs=require('node:fs'),path=require('node:path');const base=process.cwd(),root=fs.mkdtempSync(path.join(base,'.qa-watchdog-relogin-'));
 t.after(()=>{assert.equal(path.dirname(root),base);fs.rmSync(root,{recursive:true,force:true});});let now=10000000;
 const first=new AutomaticRelogin({root,now:()=>now});assert.equal(INTERVAL,120000);assert.equal(first.remaining('fixture'),0);first.reserve('fixture');
 now+=30000;const second=new AutomaticRelogin({root,now:()=>now});assert.equal(second.remaining('fixture'),90000);now+=90000;assert.equal(second.remaining('fixture'),0);
});

test('manual cancellation during stop prevents login/start',async()=>{
 const h=harness(),gate=deferred(),entered=deferred();h.hooks.stop=async()=>{entered.resolve();await gate.promise;};
 const recovery=h.recover();await entered.promise;h.watchdog.cancel(h.original.uid);gate.resolve();await recovery;assert.equal(h.count('start-runtime'),0);assert.equal(h.watchdog.recoveries.size,0);h.watchdog.dispose();
});

test('manual cancellation aborts only the startup owned by this recovery',async()=>{
 const h=harness(),gate=deferred(),entered=deferred();h.hooks.start=async()=>{entered.resolve();await gate.promise;};
 const recovery=h.recover();await entered.promise;const signal=h.controller.startCancellations.get(h.original.uid).signal;h.watchdog.cancel(h.original.uid);await recovery;
 assert.equal(signal.aborted,true);assert.equal(h.posts('/api/run/start').length,0);gate.resolve();h.watchdog.dispose();
});

test('manual cancellation never aborts a newer startup controller',async()=>{
 const h=harness(),gate=deferred(),entered=deferred();h.hooks.start=async()=>{entered.resolve();await gate.promise;};
 const recovery=h.recover();await entered.promise;const newer=new AbortController();h.controller.startCancellations.set(h.original.uid,newer);h.watchdog.cancel(h.original.uid);gate.resolve();await recovery;
 assert.equal(newer.signal.aborted,false);assert.equal(h.posts('/api/run/start').length,0);h.watchdog.dispose();
});

test('queue restoration is awaited before starting; cancellation during restoration prevents replay',async()=>{
 const h=harness(),gate=deferred(),entered=deferred();h.hooks.request=async(r,method,url)=>{if(r!==h.original&&url==='/api/integration/monitor-progress'){entered.resolve();await gate.promise;return{queue:{restore_ready:false},video:{}};}};
 const recovery=h.recover();await entered.promise;assert.equal(h.posts('/api/run/start').length,0);h.watchdog.cancel(h.original.uid);gate.resolve();await recovery;
 assert.equal(h.posts('/api/run/start').length,0);h.watchdog.dispose();
});

test('manual stop racing an already sent run/start is reconciled after the response',async()=>{
 const h=harness(),gate=deferred(),entered=deferred();h.hooks.request=async(r,method,url)=>{if(url==='/api/run/start'){entered.resolve();await gate.promise;}};
 const recovery=h.recover();await entered.promise;h.watchdog.cancel(h.original.uid);gate.resolve();await recovery;
 assert.equal(h.posts('/api/run/stop').length,1);assert.equal(h.latest().run.running,false);assert.equal(h.logs.filter(x=>x.level==='INFO').length,0);h.watchdog.dispose();
});

test('a newer manual start/resume supersedes cancellation reconciliation',async()=>{
 const h=harness(),gate=deferred(),entered=deferred();h.hooks.request=async(r,method,url)=>{if(url==='/api/run/start'){entered.resolve();await gate.promise;}};
 const recovery=h.recover();await entered.promise;h.watchdog.cancel(h.original.uid);h.watchdog.arm(h.original.uid);gate.resolve();await recovery;
 assert.equal(h.posts('/api/run/stop').length,0);assert.equal(h.latest().run.running,true);h.watchdog.dispose();
});

test('failed stop/start and unconfirmed resumed run are held instead of retried forever',async()=>{
 for(const failure of ['stop','start','confirm']){
  const h=harness();if(failure==='stop')h.hooks.stop=async()=>{throw Error('cannot stop old process');};
  if(failure==='start')h.hooks.start=async()=>{throw Error('login failed');};
  if(failure==='confirm')h.hooks.request=async(r,method,url)=>{if(url==='/api/run/start')return {accepted:true};};
  await h.recover();h.advance(STALL_MS*3);await h.watchdog.tick();await h.watchdog.tick();assert.equal(h.count('reserve'),1);assert.ok(h.logs.some(x=>x.level==='ERROR'));
  assert.equal(h.logs.filter(x=>x.level==='INFO').length,0);if(h.latest())assert.equal(h.watchdog.state(h.latest()).held,true);h.watchdog.dispose();
 }
});

test('restore timeout holds the restarted account and never submits a start',async()=>{
 const h=harness();h.hooks.request=async(r,method,url)=>{if(r!==h.original&&url==='/api/integration/monitor-progress')return{queue:{restore_ready:false},video:{}};};
 await h.recover();assert.equal(h.posts('/api/run/start').length,0);assert.equal(h.watchdog.state(h.latest()).held,true);assert.ok(h.sleepCalls.length>=180);h.watchdog.dispose();
});

test('a fully confirmed restored queue is left idle without starting completed work',async()=>{
 const h=harness();h.hooks.request=async(r,method,url)=>{if(r!==h.original&&url==='/api/integration/monitor-progress')return{queue:{restore_ready:true,task_counts_complete:true,task_total:2,task_done:2},video:{}};};
 await h.recover();assert.equal(h.posts('/api/run/start').length,0);assert.equal(h.latest().run.running,false);assert.ok(h.logs.some(x=>x.text.includes('已无待执行任务')));h.watchdog.dispose();
});

test('a long quiz making unique per-question progress is healthy but duplicate progress cannot hide a stall',async()=>{
 const h=harness();await h.prime();
 for(let completed=1;completed<=20;completed++){
  h.advance(120000);h.watchdog.observe(h.original,{type:'integration.answer-progress',payload:{batch_id:'fixture-quiz',queue_index:0,task_index:0,completed,total:20}});
  await h.watchdog.inspect(h.original);
 }
 assert.equal(h.count('refresh'),0);assert.equal(h.count('stop-runtime'),0);
 for(let i=0;i<5;i++){h.advance(120000);h.watchdog.observe(h.original,{type:'integration.answer-progress',payload:{batch_id:'fixture-quiz',queue_index:0,task_index:0,completed:20,total:20}});await h.watchdog.inspect(h.original);}
 assert.equal(h.count('refresh'),1);h.watchdog.dispose();
});

test('stale task identity and malformed answer progress never extend the deadline',async()=>{
 const h=harness();await h.prime();h.advance(STALL_MS);
 for(const payload of [{batch_id:'old',queue_index:1,task_index:0,completed:1,total:20},
  {batch_id:'old',queue_index:0,task_index:1,completed:1,total:20},
  {batch_id:'invalid',completed:21,total:20},{batch_id:'invalid',completed:0,total:20}]){
  h.watchdog.observe(h.original,{type:'integration.answer-progress',payload});
 }
 await h.watchdog.inspect(h.original);assert.equal(h.count('refresh'),1);h.watchdog.dispose();
});

test('an explicit configured submit delay is bounded and repeated wait events cannot extend it',async()=>{
 const h=harness();await h.prime();const payload={batch_id:'fixture-delay',queue_index:0,seconds:9999};
 h.watchdog.observe(h.original,{type:'integration.task-wait',payload});h.advance(9998*1000);await h.watchdog.inspect(h.original);assert.equal(h.count('refresh'),0);
 h.watchdog.observe(h.original,{type:'integration.task-wait',payload});h.advance(1000);await h.watchdog.inspect(h.original);assert.equal(h.count('refresh'),0);
 h.watchdog.observe(h.original,{type:'integration.task-wait',payload});h.advance(STALL_MS);await h.watchdog.inspect(h.original);assert.equal(h.count('refresh'),1);h.watchdog.dispose();
});

test('finishing a configured wait begins a fresh stall interval; duplicate clears do not keep it alive',async()=>{
 const h=harness();await h.prime();h.watchdog.observe(h.original,{type:'integration.task-wait',payload:{batch_id:'fixture-delay',queue_index:0,seconds:9999}});
 h.advance(30000);h.watchdog.observe(h.original,{type:'integration.task-wait',payload:{batch_id:'fixture-delay',queue_index:0,seconds:0}});
 h.advance(STALL_MS-1);await h.watchdog.inspect(h.original);assert.equal(h.count('refresh'),0);
 h.watchdog.observe(h.original,{type:'integration.task-wait',payload:{batch_id:'fixture-delay',queue_index:0,seconds:0}});
 h.advance(1);await h.watchdog.inspect(h.original);assert.equal(h.count('refresh'),1);h.watchdog.dispose();
});

test('stale or unbounded wait requests cannot suspend stall detection',async()=>{
 const h=harness();await h.prime();h.advance(STALL_MS);
 for(const payload of [{batch_id:'stale',queue_index:1,seconds:9999},{batch_id:'too-long',queue_index:0,seconds:10000},{batch_id:'invalid',queue_index:0,seconds:-1}])h.watchdog.observe(h.original,{type:'integration.task-wait',payload});
 await h.watchdog.inspect(h.original);assert.equal(h.count('refresh'),1);h.watchdog.dispose();
});

test('a restarted task that never advances is held at its next stall instead of logging in all night',async()=>{
 const h=harness();await h.recover();const next=h.latest();await h.watchdog.inspect(next);
 assert.equal(h.watchdog.unresolved.has(next.uid),true);
 next.progress.revision++;next.progress.queue.restore_ready=false;next.run.stopping=false;
 h.watchdog.observe(next,{type:'queue.item',payload:{index:0,item:{status:'ready'}}});
 h.watchdog.observe(next,{type:'run.state',payload:{running:true}});await h.watchdog.inspect(next);
 next.progress.queue.restore_ready=true;await h.watchdog.inspect(next);
 assert.equal(h.watchdog.unresolved.has(next.uid),true);
 h.advance(STALL_MS);await h.watchdog.inspect(next);h.advance(STALL_MS*10);await h.watchdog.inspect(next);
 assert.equal(h.count('stop-runtime'),1);assert.equal(h.count('start-runtime'),1);assert.equal(h.count('refresh'),1);
 assert.equal(h.watchdog.state(next).held,true);assert.ok(h.logs.some(x=>x.text.includes('重启后仍无实际执行进展')));h.watchdog.dispose();
});

test('only execution evidence resets the unresolved restart budget',async()=>{
 for(const change of [h=>{h.latest().run.task_index=1;},h=>{h.latest().progress.queue.task_done=1;},
  h=>{h.latest().progress.queue.course_done=1;},h=>{h.latest().progress.video.current_seconds=61;},
  h=>h.watchdog.observe(h.latest(),{type:'integration.answer-progress',payload:{batch_id:'new-real-lookup',queue_index:0,completed:1,total:20}})]){
  const h=harness({video:true});h.original.progress.video.current_seconds=60;await h.recover();const next=h.latest();await h.watchdog.inspect(next);
  assert.equal(h.watchdog.unresolved.has(next.uid),true,'fresh video seconds=0 cannot reset the prior stall');
  change(h);await h.watchdog.inspect(next);assert.equal(h.watchdog.unresolved.has(next.uid),false);
  h.advance(VIDEO_STALL_MS);await h.watchdog.inspect(next);assert.equal(h.count('refresh'),2);assert.equal(h.watchdog.state(next).held,false);h.watchdog.dispose();
 }
});

test('explicit user arm permits another recovery after an unresolved restart was held',async()=>{
 const h=harness();await h.recover();const next=h.latest();await h.watchdog.inspect(next);h.advance(STALL_MS);await h.watchdog.inspect(next);
 assert.equal(h.watchdog.state(next).held,true);h.watchdog.arm(next.uid);await h.watchdog.inspect(next);
 h.advance(STALL_MS);await h.watchdog.inspect(next);h.advance(REFRESH_GRACE_MS);await h.watchdog.inspect(next);
 assert.equal(h.count('start-runtime'),2);h.watchdog.dispose();
});

test('automatic login recovery may resume observation but cannot reset an unresolved restart budget',async()=>{
 const h=harness();await h.recover();const next=h.latest();h.watchdog.cancel(next.uid);h.watchdog.arm(next.uid,{preserveBudget:true});
 await h.watchdog.inspect(next);assert.equal(h.watchdog.unresolved.has(next.uid),true);h.advance(STALL_MS);await h.watchdog.inspect(next);
 assert.equal(h.count('start-runtime'),1);assert.equal(h.watchdog.state(next).held,true);h.watchdog.dispose();
});

test('restoring from task index five to zero cannot claim progress or renew the restart budget',async()=>{
 const h=harness();h.original.run.task_index=5;await h.recover();const next=h.latest();assert.equal(next.run.task_index,0);
 await h.watchdog.inspect(next);assert.equal(h.watchdog.unresolved.has(next.uid),true);
 next.run.task_index=5;await h.watchdog.inspect(next);assert.equal(h.watchdog.unresolved.has(next.uid),true);
 h.advance(STALL_MS);await h.watchdog.inspect(next);assert.equal(h.watchdog.state(next).held,true);assert.equal(h.count('start-runtime'),1);h.watchdog.dispose();
});

test('a new random batch replaying old question counts does not reset the stable task budget',async()=>{
 const h=harness();h.original.run.task_index=5;await h.prime();h.watchdog.observe(h.original,{type:'integration.answer-progress',payload:{batch_id:'before-restart',queue_index:0,chapter_id:'chapter-a',completed:3,total:20}});
 h.advance(STALL_MS);await h.watchdog.inspect(h.original);h.advance(REFRESH_GRACE_MS);await h.watchdog.inspect(h.original);
 const next=h.latest();await h.watchdog.inspect(next);
 for(const completed of [1,2,3])h.watchdog.observe(next,{type:'integration.answer-progress',payload:{batch_id:'new-random-batch',queue_index:0,chapter_id:'chapter-a',completed,total:20}});
 assert.equal(h.watchdog.unresolved.has(next.uid),true);
 h.watchdog.observe(next,{type:'integration.answer-progress',payload:{batch_id:'new-random-batch',queue_index:0,chapter_id:'chapter-a',completed:4,total:20}});
 assert.equal(h.watchdog.unresolved.has(next.uid),false);h.watchdog.dispose();
});
