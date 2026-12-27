'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {StarCourseBatch,commonNames,courseRows}=require('../src/fusion/star-course-batch.cjs');
const {StarMonitor}=require('../src/fusion/star-monitor.cjs');
const c=(id,name='共有课')=>({course_id:String(id),clazz_id:String(id+100),name});
function fixture({live=[],courses={a:[c(1)],b:[c(2)]},complete={},queue={},run={}}={}){
 const calls=[],runtimes=new Map(),data={profiles:{a:{revision:1},b:{revision:1}}};
 const make=uid=>({uid,abort:new AbortController(),loggedIn:true,appliedRevision:1,enhanced:true,catalogOnly:!live.includes(uid),recoveryIntent:0});
 for(const uid of live)runtimes.set(uid,make(uid));
 const controller={data,runtimes,pendingStarts:new Map(),base:uid=>data.profiles[uid],getSettings:()=>({starEligible:true}),appendLog(){},armRecovery(uid){runtimes.get(uid).recoveryIntent++;},getNativeRunOptions:async()=>({beisu:3}),
  async request(r,method,url,body){
   calls.push({uid:r.uid,method,url,body});const uid=r.uid;queue[uid]??=[];run[uid]??={running:false};
   if(url.endsWith('/names'))return {courses:courses[uid]};
   if(url.includes('/completion?')){const id=new URLSearchParams(url.split('?')[1]).get('course_id');return {task:complete[id]??{known:true,complete:false}};}
   if(url==='/api/queue'&&method==='GET')return queue[uid].map(q=>({...q}));
   if(url==='/api/queue'){queue[uid].push({...body,status:'ready'});return {};}
   if(url==='/api/integration/queue/readd-removed'){const q=queue[uid].find(q=>q.course_id===body.course_id);q.pending_removal=false;q.status='ready';return {restored:true};}
   if(url==='/api/run')return {...run[uid]};
   if(url.endsWith('/continue')){run[uid]={running:true};return {state:'started'};}
   if(url.endsWith('/stop')){run[uid]={running:false};return {};}
   if(url.endsWith('/start')){run[uid]={running:true};return {};}
   if(url.endsWith('/resume')){run[uid]={running:true,paused:false};return {};}
   if(url.endsWith('/run-options'))return {beisu:2,auto_submit:false,ignore_progress:true};
   if(url.endsWith('/activate')||url.endsWith('/playback'))return {};
   throw Error('Unexpected request '+method+' '+url);
  }};
 const modes={async start({uid,catalogOnly}){assert.equal(catalogOnly,true);calls.push({uid,start:true});runtimes.set(uid,make(uid));},async stop({uid}){calls.push({uid,stop:true});runtimes.delete(uid);}};
 const service=new StarCourseBatch({controller,modes,getPreferences:()=>({speeds:{a:2}}),delay:async()=>{}});
 const begin=()=>service.begin({uids:['a','b']});
 const scan=async id=>{await service.scan({id,uid:'a'});return service.scan({id,uid:'b'});};
 return {service,calls,runtimes,controller,begin,scan,queue,run};
}
test('batch start reads account settings without overwriting them from old workspace values',async()=>{
 const f=fixture({live:['a']});
 f.service.getPreferences=()=>({speeds:{a:6}});
 const runtime=f.runtimes.get('a');
 await f.service.startSelected(runtime,0,0,(...a)=>f.controller.request(runtime,...a),()=>{},'idle',[]);
 assert.equal(f.calls.filter(c=>c.method==='PUT'&&c.url.endsWith('/playback')).length,0);
 assert.deepEqual(f.calls.filter(c=>c.url.endsWith('/run/start')).map(c=>c.body.beisu),[2]);
});
test('intersection uses normalized exact names, per-account IDs and no fuzzy semester matching',()=>{
 const a=courseRows([c(1,'  大学\n英语 '),c(1,'  大学\n英语 '),c(2,'大学英语（2026）')]);
 assert.equal(a.length,2);assert.deepEqual(commonNames([a,courseRows([c(9,'大学 英语')])]),['大学 英语']);
 assert.throws(()=>courseRows([{name:'x'}]));assert.deepEqual(commonNames([a,[]]),[]);
});
test('discovery only reads names, never checks progress, adds or starts coursework',async()=>{
 const h=fixture(),{id}=h.begin();assert.deepEqual((await h.scan(id)).common,['共有课']);
 assert.deepEqual(h.calls.filter(c=>c.url).map(c=>c.url),['/api/batch-courses/names','/api/batch-courses/names']);
 await h.service.close({id});assert.equal(h.runtimes.size,0);
});
test('commit skips completed/unknown courses independently and starts with original settings and checkpoints',async()=>{
 const h=fixture({courses:{a:[c(1),c(3,'待确认')],b:[c(2),c(4,'待确认')]},complete:{1:{known:true,complete:true},3:{known:false},4:{known:false}}});
 const {id}=h.begin();await h.scan(id);
 const a=await h.service.apply({id,uid:'a',names:['共有课','待确认']}),b=await h.service.apply({id,uid:'b',names:['共有课','待确认']});
 assert.equal(a.completed,1);assert.deepEqual(a.unknown,['待确认']);assert.equal(a.started,false);
 assert.equal(b.added,1);assert.equal(b.started,true);assert.equal(h.queue.b[0].course_id,'2');
 assert.deepEqual(h.calls.find(c=>c.url==='/api/run/start').body,{beisu:2,auto_submit:false,ignore_progress:false});
 await h.service.close({id});assert.equal(h.runtimes.has('a'),false);assert.equal(h.runtimes.has('b'),true);
});
test('repeat confirmation does not add or start twice; existing live sessions are preserved',async()=>{
 const h=fixture({live:['a','b'],queue:{a:[{...c(1),status:'ready'}]},run:{a:{running:true}}}),{id}=h.begin();await h.scan(id);
 const first=await h.service.apply({id,uid:'a',names:['共有课']});assert.equal(first.existing,1);assert.equal(first.started,true);
 assert.deepEqual(await h.service.apply({id,uid:'a',names:['共有课']}),first);
 assert.equal(h.calls.filter(c=>c.method==='POST').length,0);
 await h.service.close({id});assert.equal(h.runtimes.size,2);
});
const apply=(h,id,names=['共有课'])=>h.service.apply({id,uid:'a',names});
const newSession=async h=>{const {id}=h.begin();await h.scan(id);return id;};
const continued=h=>h.calls.filter(c=>c.url==='/api/batch-courses/continue');
const active=()=>fixture({live:['a','b'],queue:{a:[{...c(8,'原任务'),status:'running'}]},run:{a:{running:true}}});
test('confirmed additions keep old worker running, then only the new targets continue once after modal cleanup',async()=>{
 const h=active(),id=await newSession(h),runtime=h.runtimes.get('a');
 const r=await apply(h,id);assert.equal(r.added,1);assert.equal(r.runStatus,'queued');
 assert.deepEqual(await apply(h,id),r);
 assert.deepEqual(h.calls.filter(c=>c.method==='POST').map(c=>c.url),['/api/queue']);
 await h.service.close({id});
 h.run.a={running:false};h.queue.a[0].status='failed';
 const notify=runtime.onBatchRunEvent;
 const [a,b]=await Promise.all([notify({type:'run.done'}),notify({type:'run.state',payload:{running:false}})]);
 assert.equal(a.runStatus,'started');assert.deepEqual(a,b);
 assert.equal(runtime.onBatchRunEvent,undefined);
 assert.deepEqual(continued(h).map(c=>c.body),[{items:[{course_id:'1',clazz_id:'101'}]}]);
 assert.equal(h.queue.a[0].status,'failed');
});
test('real monitor forwards terminal events and reconnect snapshots to the same continuation',async()=>{
 const h=active(),id=await newSession(h),r=h.runtimes.get('a');
 const monitor=new StarMonitor(h.controller);
 await apply(h,id);
 h.run.a.running=false;
 h.controller.onMonitorEvent(r,{type:'run.done',payload:{}});
 h.controller.onMonitorEvent(r,{type:'snapshot',payload:{run:{running:false},queue:h.queue.a}});
 assert.equal(monitor.state(r).run.running,false);
 const result=await r.batchContinuation.pending;assert.equal(result.runStatus,'started');
 assert.equal(continued(h).length,1);assert(!r.batchContinuation);
});
test('multiple batches coalesce, wait for deferred homework and only run targets still present with todo',async()=>{
 const h=active();const request=h.controller.request;
 h.controller.request=async(...args)=>args[2].endsWith('/names')?{courses:[c(1),c(2,'二'),c(3,'三'),c(4,'四'),c(5,'五'),c(6,'六')]}:request(...args);
 const first=await newSession(h);await apply(h,first);await h.service.close({id:first});
 const second=await newSession(h);const row=await apply(h,second,['二','三','四','五','六','共有课']);assert.equal(row.added,5);assert.equal(row.existing,1);
 h.queue.a[2].pending_removal=true;h.queue.a[3].course_ended=true;h.queue.a[4].todo_chapters=0;h.queue.a[5].status='done';
 h.queue.a.push({...c(9),mode:'homework',status:'loading'});
 let waits=0;h.service.delay=async()=>{waits++;h.queue.a.at(-1).status='ready';};
 h.run.a={running:false};
 await h.runtimes.get('a').onBatchRunEvent({type:'snapshot',payload:{run:{running:false}}});
 assert.equal(waits,1);
 assert.deepEqual(continued(h).map(c=>c.body),[{items:[{course_id:'1',clazz_id:'101'},{course_id:'6',clazz_id:'106'}]}]);
});
test('continuation exits when a queued course was removed or already picked up before natural completion',async()=>{
 for(const state of [{pending_removal:true},{status:'done'},{course_ended:true},{todo_chapters:0}]){
  const h=active(),id=await newSession(h);await apply(h,id);
  h.run.a={running:false};Object.assign(h.queue.a[1],state);
  assert.equal((await h.runtimes.get('a').onBatchRunEvent({type:'run.done'})).runStatus,'finished');
  assert.equal(continued(h).length,0);
 }
});
test('a flat queue can have task points with zero chapter counters',async()=>{
 const h=active(),id=await newSession(h);await apply(h,id);
 h.run.a={running:false};
 Object.assign(h.queue.a[1],{lazy:false,task_count:1,chapter_count:0,todo_chapters:0});
 const result=await h.runtimes.get('a').onBatchRunEvent({type:'run.done'});
 assert.equal(result.runStatus,'started');assert.equal(continued(h).length,1);
});
test('pause, manual stop, replacement, shutdown and revision changes cancel pending work without restart',async()=>{
 for(const cancel of [
  (h,r)=>r.onBatchRunEvent({type:'run.state',payload:{running:true,paused:true}}),
  (h,r)=>r.onBatchRunEvent({type:'integration.recovery-cancel'}),
  (h,r)=>r.recoveryIntent++,h=>h.runtimes.delete('a'),h=>h.controller.data.profiles.a.revision++,
  (h,r)=>r.abort.abort(),(h,r)=>r.stopping=true,(h,r)=>r.identityChanged=true,
  h=>h.run.a.stopping=true]){
  const h=active(),id=await newSession(h),r=h.runtimes.get('a');await apply(h,id);
  h.run.a={running:false};cancel(h,r);
  await r.onBatchRunEvent?.({type:'run.done'});
  assert.equal(r.onBatchRunEvent,undefined);assert.equal(continued(h).length,0);
 }
});
test('run completing during add is reconciled even if run.done precedes listener registration',async()=>{
 const h=active(),id=await newSession(h),request=h.controller.request;
 h.controller.request=async(...args)=>{const result=await request(...args);if(args[1]==='POST'&&args[2]==='/api/queue')h.run.a.running=false;return result;};
 assert.equal((await apply(h,id)).runStatus,'started');assert.equal(continued(h).length,1);
 assert.equal(h.calls.some(c=>c.url==='/api/run/start'),false);
});
test('a run ending during existing-course selection never restarts the full queue',async()=>{
 const h=active(),id=await newSession(h),request=h.controller.request;
 h.queue.a.push({...c(1),status:'ready'});
 h.controller.request=async(...args)=>{
  const response=await request(...args);
  if(args[2].includes('/completion?'))h.run.a.running=false;
  return response;
 };
 const result=await apply(h,id);
 assert.equal(result.runStatus,'idle');assert.equal(result.added,0);assert.equal(result.existing,1);
 assert.deepEqual(h.calls.filter(c=>c.method==='POST'),[]);
});
test('lost continuation acknowledgement reports actual state without repeating the start',async()=>{
 const h=active(),id=await newSession(h),request=h.controller.request;
 h.controller.request=async(...args)=>{
  const response=await request(...args);
  if(args[2]==='/api/queue'&&args[1]==='POST')h.run.a.running=false;
  if(args[2].endsWith('/continue'))throw Error('lost response');
  return response;
 };
 const result=await apply(h,id);assert.equal(result.added,1);
 assert.equal(result.runStatus,'running');assert.match(result.issue,/控制面板/);
 assert.equal(continued(h).length,1);assert(!h.runtimes.get('a').onBatchRunEvent);
});
test('busy old worker and loader are retried with a bound, cancellation wins while waiting',async()=>{
 for(const outcome of ['busy','loading','cancel','timeout']){
  const h=active(),id=await newSession(h),r=h.runtimes.get('a'),request=h.controller.request;
  const result=await apply(h,id);assert.equal(result.runStatus,'queued');
  let time=0,tries=0;h.service.clock=()=>time;
  h.service.delay=async()=>{time+=9000;if(outcome==='cancel')r.recoveryIntent++;};
  h.controller.request=async(...args)=>{
   if(args[2].endsWith('/continue')&&(!tries++||outcome==='timeout'))return {state:outcome==='loading'?'loading':'busy'};
   return request(...args);
  };
  h.run.a={running:false};
  const actual=await r.onBatchRunEvent({type:'run.done'});
  assert.equal(actual.started,['loading','busy'].includes(outcome));
  assert.equal(continued(h).length,actual.started?1:0);assert(tries<=10);
  assert.equal(r.onBatchRunEvent,undefined);
 }
});
test('stale idle stop flag is cleared on explicit start, live stop is respected',async()=>{
 for(const running of [false,true]){
  const h=fixture({live:['a'],run:{a:{running,stopping:true}}}),id=await newSession(h);
  const r=await apply(h,id);assert.equal(r.added,1);assert.equal(r.runStatus,running?'stopping':'started');
  assert.equal(h.calls.filter(c=>c.url==='/api/run/start').length,running?0:1);
 }
});
test('a failed start or unconfirmed acknowledgement preserves added count, actual status and retry action',async()=>{
 for(const behavior of ['failed','no-op','stopped','changed']){
  const h=fixture(),id=await newSession(h),request=h.controller.request;
  h.controller.request=async(...args)=>{
   if(args[2]==='/api/run/start'){
    if(behavior==='failed')throw Error('sensitive internal error');
    return {};
   }
   const result=await request(...args);
   if(behavior==='changed'&&args[1]==='POST'&&args[2]==='/api/queue')args[0].recoveryIntent++;
   if(behavior==='stopped'&&args[2].endsWith('/run-options'))h.run.a={running:true,stopping:true};
   return result;
  };
  const row=await apply(h,id);assert.equal(row.added,1);assert.equal(row.started,false);assert.match(row.issue,/控制面板/);
  assert.equal(row.runStatus,behavior==='stopped'?'stopping':'idle');
  await h.service.close({id});assert.equal(h.queue.a.length,1);assert(h.runtimes.has('a'));
 }
});
test('removed tombstone uses the explicit restore endpoint and does not duplicate its slot',async()=>{
 const h=fixture({queue:{a:[{...c(1),pending_removal:true}]} }),{id}=h.begin();await h.scan(id);
 await h.service.apply({id,uid:'a',names:['共有课']});assert.equal(h.queue.a.length,1);assert.equal(h.queue.a[0].pending_removal,false);
 assert.equal(h.calls.filter(c=>c.url==='/api/queue'&&c.method==='POST').length,0);
});
test('confirmed selection preserves an explicit pause',async()=>{
 const h=fixture({live:['a','b'],queue:{a:[{...c(1),status:'ready'}]},run:{a:{running:true,paused:true}}}),{id}=h.begin();await h.scan(id);
 assert.equal((await h.service.apply({id,uid:'a',names:['共有课']})).runStatus,'paused');
 assert.deepEqual(h.calls.filter(c=>c.method==='POST'),[]);
});
test('cancel during name scan closes only its owned runtime and never starts work',async()=>{
 const h=fixture({live:['b']}),{id}=h.begin();
 let resolve,entered;const waiting=new Promise(r=>entered=r),request=h.controller.request;
 h.controller.request=(...args)=>args[2].endsWith('/names')?(entered(),new Promise(r=>resolve=r)):request(...args);
 const pending=h.service.scan({id,uid:'a'});await waiting;
 const closed=h.service.close({id});resolve({courses:[c(1)]});
 await assert.rejects(pending,/取消|改变/);await closed;
 assert(!h.runtimes.has('a'));assert(h.runtimes.has('b'));assert(!h.service.session);
});
test('partial scans, foreign accounts, changed sessions/config and unselected names cannot commit',async()=>{
 const h=fixture(),{id}=h.begin();await h.service.scan({id,uid:'a'});
 await assert.rejects(h.service.apply({id,uid:'a',names:['共有课']}),/共有课程/);
 await assert.rejects(h.service.apply({id,uid:'c',names:['共有课']}),/选择范围/);
 await h.service.scan({id,uid:'b'});await assert.rejects(h.service.apply({id,uid:'a',names:['other']}),/共有课程/);
 h.controller.data.profiles.a.revision++;await assert.rejects(h.service.apply({id,uid:'a',names:['共有课']}),/配置已更改/);
 h.runtimes.set('b',{loggedIn:true});await assert.rejects(h.service.apply({id,uid:'b',names:['共有课']}),/会话已改变/);
});
test('manual stop during completion checking cancels automatic start',async()=>{
 const h=fixture(),{id}=h.begin();await h.scan(id);
 const request=h.controller.request;h.controller.request=async(...args)=>{const r=await request(...args);if(args[2].includes('/completion?'))args[0].recoveryIntent++;return r;};
 await assert.rejects(h.service.apply({id,uid:'a',names:['共有课']}),/其他操作/);
 assert.equal(h.calls.filter(c=>c.url==='/api/run/start').length,0);
});
test('native mode uses native run options and does not use enhancement-only endpoints',async()=>{
 const h=fixture(),{id}=h.begin();await h.scan(id);h.runtimes.get('a').enhanced=false;
 await h.service.apply({id,uid:'a',names:['共有课']});
 assert.equal(h.calls.some(c=>c.uid==='a'&&c.url?.startsWith('/api/integration/')),false);
 assert.deepEqual(h.calls.find(c=>c.url==='/api/run/start').body,{beisu:3,ignore_progress:false});
});
test('uncertain add reply keeps runtime and saved work for deduplicated retry',async()=>{
 const h=fixture(),{id}=h.begin();await h.scan(id);
 const request=h.controller.request;h.controller.request=async(...args)=>{const result=await request(...args);if(args[1]==='POST'&&args[2]==='/api/queue')throw Error('lost response');return result;};
 const r=await h.service.apply({id,uid:'a',names:['共有课']});assert.deepEqual(r.failed,[]);assert.equal(r.added,1);
 await h.service.close({id});assert.equal(h.queue.a.length,1);assert(h.runtimes.has('a'));
});
