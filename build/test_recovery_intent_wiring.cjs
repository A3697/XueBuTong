'use strict';
// Real controller WebSocket routing + real persistent relogin scheduler. Only
// in-memory backend requests, a fake clock/timers and an isolated QA directory.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {IntegrationController}=require('../src/fusion/live-controller.cjs');
const {AutomaticRelogin,INTERVAL}=require('../src/fusion/automatic-relogin.cjs');
const {TaskWatchdog}=require('../src/fusion/task-watchdog.cjs');
const {StarMonitor}=require('../src/fusion/star-monitor.cjs');
function gate(){let resolve;return{promise:new Promise(yes=>resolve=yes),resolve:()=>resolve()};}
function setup(t){
 const root=fs.mkdtempSync(path.join(process.env.XBT_QA_ROOT||os.tmpdir(),'intent-wiring-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 let now=2000000000000;const timers=[],requests=[],logs=[];
 const controller=Object.create(IntegrationController.prototype),r={uid:'fixture',port:1,token:'fixture-only',enhanced:true,loggedIn:true,state:'running',login:{username:'fixture',password:'fixture'}};
 controller.runtimes=new Map([[r.uid,r]]);controller.appendLog=(_uid,level,message)=>logs.push({level,message});
 controller.automaticRelogin=new AutomaticRelogin({root,now:()=>now,setTimer:(fn,ms)=>{const timer={fn,ms,unref(){}};timers.push(timer);return timer;},clearTimer:timer=>{timer.cancelled=true;}});
 controller.watchdog=new TaskWatchdog(controller,{now:()=>now,setTimer:()=>({unref(){}}),clearTimer(){}});
 let run={running:true,paused:false,stopping:false,active_index:0};const hooks={};
 controller.request=async(_r,method,url,body)=>{requests.push({method,url,body});const value=await hooks.request?.(method,url,body);if(value!==undefined)return value;
  if(url==='/api/run/stop'){run.running=false;return{accepted:true};}
  if(url==='/api/run/start'||url==='/api/run/resume'){run.running=true;run.paused=false;return{accepted:true};}
  if(url==='/api/run/pause'){run.paused=true;return{accepted:true};}
  if(url==='/api/run')return {...run};
  if(url==='/api/session/login')return {logged_in:true};
  if(url==='/api/integration/run-options')return {ignore_progress:true,auto_submit:false};
  if(url==='/api/integration/recovery/cancel'){send('integration.recovery-cancel');return{accepted:true};}
  throw Error('Unexpected synthetic route '+url);
 };
 controller.syncSession=async()=>{r.loggedIn=true;};
 const previous=globalThis.WebSocket;globalThis.WebSocket=class{constructor(){this.readyState=1;}close(){}};
 controller.connectEvents(r);globalThis.WebSocket=previous;
 function send(type,payload={}){r.socket.onmessage({data:JSON.stringify({type,payload})});}
 t.after(()=>{r.stopping=true;controller.automaticRelogin.dispose();controller.watchdog.dispose();clearTimeout(r.reconnect);});
 return{controller,r,timers,requests,hooks,logs,send,root,setTime:value=>{now=value;},getTime:()=>now,run,posts:url=>requests.filter(x=>x.method==='POST'&&x.url===url)};
}
test('backend cancel/resume WebSocket events reach both relogin and watchdog intent gates',t=>{
 const h=setup(t);h.send('run.state',{running:true,paused:false,stopping:false});
 h.send('integration.risk-blocked',{resume:true});assert.equal(h.controller.automaticRelogin.jobs.size,1);assert.equal(h.controller.watchdog.state(h.r).held,true);
 h.send('integration.recovery-cancel');assert.equal(h.controller.automaticRelogin.jobs.size,0);assert.equal(h.timers[0].cancelled,true);assert.equal(h.controller.watchdog.state(h.r).held,true);
 h.send('integration.recovery-resume');assert.equal(h.controller.watchdog.state(h.r).held,false);assert.equal(h.posts('/api/run/start').length,0);
});
test('old runtime WebSocket events cannot resume or cancel a replacement account runtime',t=>{
 const h=setup(t);h.controller.watchdog.state(h.r);h.controller.watchdog.cancel(h.r.uid);
 h.controller.runtimes.set(h.r.uid,{...h.r});h.send('integration.recovery-resume');assert.equal(h.controller.watchdog.states.get(h.r.uid).held,true);
 assert.equal(h.controller.automaticRelogin.jobs.size,0);
});
test('two-minute automatic relogin budget is shared and persists across scheduler recreation',t=>{
 const h=setup(t);assert.equal(INTERVAL,120000);h.controller.automaticRelogin.reserve(h.r.uid);h.setTime(h.getTime()+119999);
 const restored=new AutomaticRelogin({root:h.root,now:h.getTime,setTimer:()=>({unref(){}}),clearTimer(){}});t.after(()=>restored.dispose());
 assert.equal(restored.remaining(h.r.uid),1);h.setTime(h.getTime()+1);assert.equal(restored.remaining(h.r.uid),0);
});
test('repeated risk events schedule one attempt; confirmed restart preserves local progress and re-arms watchdog',async t=>{
 const h=setup(t);h.send('integration.risk-blocked',{resume:true});h.send('integration.risk-blocked',{resume:true});
 assert.equal(h.timers.length,1);await h.timers[0].fn();assert.equal(h.posts('/api/session/login').length,1);
 assert.equal(h.posts('/api/run/start').length,1);assert.equal(h.posts('/api/run/start')[0].body.ignore_progress,false);
 assert.equal(h.controller.watchdog.state(h.r).held,false);assert.equal(h.controller.automaticRelogin.remaining(h.r.uid),120000);assert.equal(h.controller.automaticRelogin.jobs.size,0);
});
test('manual cancellation while automatic login is pending prevents subsequent queue start',async t=>{
 const h=setup(t),pending=gate(),entered=gate();h.hooks.request=async(_method,url)=>{if(url==='/api/session/login'){entered.resolve();await pending.promise;return{logged_in:true};}};
 h.send('integration.risk-blocked',{resume:true});const attempt=h.timers[0].fn();await entered.promise;h.send('integration.recovery-cancel');pending.resolve();await attempt;
 assert.equal(h.posts('/api/run/start').length,0);assert.equal(h.controller.watchdog.state(h.r).held,true);assert.equal(h.controller.automaticRelogin.jobs.size,0);
});
test('manual stop wins when an already-sent automatic relogin queue-start response arrives late',async t=>{
 const h=setup(t),pending=gate(),entered=gate();h.hooks.request=async(_method,url)=>{if(url==='/api/run/start'){entered.resolve();await pending.promise;h.run.running=true;return{accepted:true};}};
 h.send('integration.risk-blocked',{resume:true});const attempt=h.timers[0].fn();await entered.promise;
 h.send('integration.recovery-cancel');await h.controller.request(h.r,'POST','/api/run/stop');pending.resolve();await attempt;
 assert.equal(h.run.running,false);assert.equal(h.controller.watchdog.state(h.r).held,true);
});
test('a newer explicit start supersedes cancellation without a stale relogin cleanup stopping it',async t=>{
 const h=setup(t),pending=gate(),entered=gate();let starts=0;
 h.hooks.request=async(_method,url)=>{if(url==='/api/run/start'&&++starts===1){entered.resolve();await pending.promise;h.run.running=true;return{accepted:true};}};
 h.send('integration.risk-blocked',{resume:true});const attempt=h.timers[0].fn();await entered.promise;
 h.send('integration.recovery-cancel');await h.controller.request(h.r,'POST','/api/run/stop');
 h.controller.armRecovery(h.r.uid);await h.controller.request(h.r,'POST','/api/run/start');pending.resolve();await attempt;
 assert.equal(h.run.running,true);assert.equal(h.controller.watchdog.state(h.r).held,false);assert.equal(h.posts('/api/run/stop').length,2);
});
test('rejected duplicate main-monitor start cannot clear a manual watchdog hold',async t=>{
 const h=setup(t),monitor=new StarMonitor(h.controller);h.controller.watchdog.state(h.r);h.controller.watchdog.cancel(h.r.uid);monitor.state(h.r).command=true;
 await assert.rejects(monitor.action({uid:h.r.uid,action:'start'}),/上一个任务操作/);
 assert.equal(h.controller.watchdog.state(h.r).held,true);assert.equal(h.posts('/api/run/start').length,0);
});
test('cancelled startup monitor callback cannot re-arm watchdog or start a course',async t=>{
 const h=setup(t),monitor=new StarMonitor(h.controller);h.controller.watchdog.state(h.r);h.controller.watchdog.cancel(h.r.uid);
 const startup={cancel(){}};h.r.startupSetup=startup;
 const result=await monitor.action({uid:h.r.uid,action:'start'},{current:()=>false,startup});
 assert.equal(result.cancelled,true);assert.equal(h.controller.watchdog.state(h.r).held,true);assert.equal(h.posts('/api/run/start').length,0);
});
test('actual Python answer-policy events cross controller WebSocket into watchdog progress and bounded wait',async t=>{
 const runtime=process.env.XBT_RUNTIME_ROOT,qa=process.env.XBT_QA_ROOT;
 assert(runtime&&qa,'Set XBT_RUNTIME_ROOT and XBT_QA_ROOT for actual Python producer check');
 const script=String.raw`import json,runpy,sys
ns=runpy.run_path(sys.argv[1],run_name='fixture_export')
case=ns['ActivityTests']();case.setUp();case.test_unique_hit_and_miss_advance_but_repeated_question_does_not()
ns['policy'].wait_before_submission(case.state,9999)
print('XBT_EVENTS='+json.dumps(case.events))`;
 const stdout=require('node:child_process').execFileSync(path.join(runtime,'python3144/python.exe'),['-I','-S','-B','-X','utf8','-c',script,path.join(__dirname,'test_answer_activity_runtime.py')],{encoding:'utf8',windowsHide:true,timeout:30000,env:process.env});
 const line=stdout.split(/\r?\n/).find(value=>value.startsWith('XBT_EVENTS='));assert(line,'Python producer emitted its structured event fixture');const events=JSON.parse(line.slice('XBT_EVENTS='.length));
 assert.deepEqual(events.map(event=>event.type),['integration.answer-progress','integration.answer-progress','integration.task-wait','integration.task-wait']);
 const h=setup(t);h.run.active_index=2;h.send('run.state',{...h.run});await h.controller.watchdog.inspect(h.r);
 h.setTime(h.getTime()+120000);h.send(events[0].type,events[0].payload);const state=h.controller.watchdog.state(h.r);assert.equal(state.changedAt,h.getTime());
 h.setTime(h.getTime()+120000);h.send(events[0].type,events[0].payload);assert.equal(state.changedAt,h.getTime()-120000);
 h.send(events[1].type,events[1].payload);assert.equal(state.changedAt,h.getTime());
 h.send(events[2].type,events[2].payload);assert.equal(state.wait.until,h.getTime()+9999000);
 h.send(events[3].type,events[3].payload);assert.equal(state.wait,null);
});
