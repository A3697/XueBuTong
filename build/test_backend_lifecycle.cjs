'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {stopChild,recordExit,shutdownError}=require('../src/fusion/backend-lifecycle.cjs');

test('stop must confirm account writes for this child before reporting success',t=>{
 const home=fs.mkdtempSync(path.join(process.cwd(),'xbt-save-'));
 t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
 const r={...fixture(),enhanced:true,port:18080,home};
 const write=values=>fs.writeFileSync(path.join(home,'startup-state.json'),JSON.stringify({
  uid:r.uid,pid:r.child.pid,session:r.session,state:'stopped',engine_stopped:true,state_saved:true,...values
 }));
 assert.equal(shutdownError(r).code,'XBT_SHUTDOWN_UNCONFIRMED');
 write({});assert.equal(shutdownError(r),null);
 for(const state of [{state:'failed'},{pid:11},{uid:'other'},{session:'old'},{engine_stopped:false},{state_saved:null}]){
  write(state);assert(shutdownError(r));
 }
 write({state:'failed',state_saved:false});assert.match(shutdownError(r).message,/已停止.*无法确认/);
 r.enhanced=false;assert.equal(shutdownError(r),null);
});
test('dispose waits for every pending write before surfacing a failure',async()=>{
 const {IntegrationController}=require('../src/fusion/controller.cjs');
 let release;
 const pending=new Promise(r=>{release=r;});
 const ctrl=Object.assign(Object.create(IntegrationController.prototype),{secretCache:new Map(),redactorCache:new Map(),
  runtimes:new Map([['a',{}],['b',{}]]),pendingStarts:new Map(),
  stop:async({uid})=>{if(uid==='a')throw Error('write failed');await pending;}
 });
 let finished=false;
 const done=ctrl.dispose().finally(()=>{finished=true;});
 await new Promise(r=>setImmediate(r));assert(!finished);release();
 await assert.rejects(done,/write failed/);
});
test('actual renderer speed handler preserves preferences after either store rejects the change',async()=>{
 const vm=require('node:vm');
 const text=fs.readFileSync(path.join(__dirname,'../src/fusion/electron-bootstrap.cjs'),'utf8');
 const body=text.slice(text.indexOf(' setPlayback:async'),text.indexOf(' finishClose:async'));
 const uid='fixture';let backend=6,speed=6,fail='server',revision=0;
 const context={lab:'.',path,require:()=>({uidOf(){}}),workspacePreferences:{get:()=>({speeds:{[uid]:speed}}),set:v=>{if(fail==='prefs')throw Error('locked');speed=v.speeds[uid];}},
  controller:{runtimes:new Map([[uid,{loggedIn:true,enhanced:true}]]),request:async(_r,method,_url,config)=>{
   if(method==='GET')return {beisu:backend,revision};
   if(fail==='server'||config.expected_revision!==revision)throw Error('locked');
   backend=config.beisu;const written={beisu:backend,revision:++revision};
   if(fail==='aba'){backend=2;revision++;backend=3;revision++;}
   return written;
  }}};
 const apply=vm.runInNewContext('({'+body+'}).setPlayback',context);
 for(fail of ['server','prefs']){
  await assert.rejects(apply({uid,mode:'xingchan',speed:3}));
  assert.equal(backend,6);assert.equal(speed,6);
 }
 fail='';await apply({uid,mode:'xingchan',speed:3});assert.equal(backend,3);assert.equal(speed,3);
 fail='aba';await assert.rejects(apply({uid,mode:'xingchan',speed:4}));assert.equal(backend,3);
 fail='';const stale=revision-1;
 await assert.rejects(apply({uid,mode:'xingchan',speed:6,expectedRevision:stale}));
 assert.equal(backend,3);assert.equal(speed,3);
});
function waitingHost(){
 const r=fixture(),sent=[];
 r.enhanced=true;r.port=18202;r.child.stdout=new EventEmitter();
 r.child.stdin=Object.assign(new EventEmitter(),{write:x=>sent.push(x.trim())});
 return {r,sent,blocked:()=>r.child.stdout.emit('data',Buffer.from('XBT_SAVE_PENDING\n'))};
}
test('retained host survives cancellation, retries on the same child and confirms actual exit',async()=>{
 const {r,sent,blocked}=waitingHost();
 const first=stopChild(r,{onPending:async()=>'cancel'});blocked();
 await assert.rejects(first,{code:'XBT_SAVE_PENDING'});
 assert.deepEqual(sent,['stop-confirm']);assert.equal(r.forcedStop,undefined);
 const next=stopChild(r,{onPending:async()=>'retry'});blocked();await new Promise(r=>setImmediate(r));
 assert.deepEqual(sent,['stop-confirm','retry','retry']);r.child.emit('exit',0);await next;
 assert.equal(r.child.stdout.listenerCount('data'),0);
});
test('failed save prompt, timeout and explicit discard are distinct',async()=>{
 const {r,sent,blocked}=waitingHost();
 const first=stopChild(r,{onPending:async()=>{throw Error('no window');}});blocked();
 await assert.rejects(first,{code:'XBT_SAVE_PENDING'});
 await assert.rejects(stopChild(r,{graceMs:10}),{code:'XBT_SAVE_PENDING'});
 assert.equal(r.forcedStop,undefined);assert(!r.discardConfirmed);
 const last=stopChild(r,{onPending:async()=>'discard'});blocked();await new Promise(r=>setImmediate(r));
 assert.deepEqual(sent,['stop-confirm','retry','retry','discard']);assert(r.discardConfirmed);
 r.child.emit('exit',1);await last;
});
function fixture(){const child=new EventEmitter();child.pid=1234;child.exitCode=null;child.stdin={end(){}};child.kill=()=>true;return {child,uid:'QA_stop',session:'one',exited:false};}
test('graceful stop waits for exit; repeated idle time does not invent completion',async()=>{const r=fixture();let done=false;const wait=stopChild(r,{graceMs:200}).then(()=>done=true);await new Promise(r=>setTimeout(r,15));assert.equal(done,false);r.child.emit('exit',0);await wait;assert.equal(r.forcedStop,undefined);});
test('forced timeout waits for actual process exit before completing',async()=>{const r=fixture();let killed=false,done=false;r.child.kill=()=>{killed=true;return true;};const wait=stopChild(r,{graceMs:10,killMs:100}).then(()=>done=true);await new Promise(r=>setTimeout(r,25));assert(killed);assert(!done);r.child.emit('exit',1);await wait;assert(r.forcedStop);});
test('failed kill cannot falsely report a stopped runtime',async()=>{const r=fixture();await assert.rejects(stopChild(r,{graceMs:5,killMs:10}),/尚未退出/);});

test('controller retries a failed stop instead of keeping a rejected promise',async()=>{
 const lifecycle=require('../src/fusion/backend-lifecycle.cjs'),original=lifecycle.stopChild;
 const {IntegrationController}=require('../src/fusion/live-controller.cjs');
 const controller=Object.create(IntegrationController.prototype),uid='QA_retry',runtime={abort:new AbortController()};
 Object.assign(controller,{automaticRelogin:{cancel(){}},runtimes:new Map([[uid,runtime]]),stoppedAt:new Map()});
 let attempts=0;lifecycle.stopChild=async()=>{if(++attempts===1)throw Error('still alive');runtime.exited=true;};
 try{await assert.rejects(controller.stopRuntime(uid),/still alive/);assert(controller.runtimes.has(uid));assert.equal(runtime.stopPromise,null);await controller.stopRuntime(uid);assert.equal(attempts,2);assert(!controller.runtimes.has(uid));assert(controller.stoppedAt.has(uid));}
 finally{lifecycle.stopChild=original;}
});
test('an exit state is repaired only for the same child session, after exit',()=>{const home=fs.mkdtempSync(path.join(process.cwd(),'xbt-exit-'));try{const r={...fixture(),home},file=path.join(home,'startup-state.json');const state={state:'listening',pid:1234,session:'one',uid:'QA_stop'};fs.writeFileSync(file,JSON.stringify(state));recordExit(r,1,null);assert.equal(JSON.parse(fs.readFileSync(file)).state,'failed');assert.equal(JSON.parse(fs.readFileSync(file)).error,'process_exited_before_final_state');for(const finished of ['stopped','failed']){fs.writeFileSync(file,JSON.stringify({...state,state:finished}));const before=fs.readFileSync(file);recordExit(r,0,null);assert.deepEqual(fs.readFileSync(file),before);}fs.writeFileSync(file,JSON.stringify({...state,session:'newer'}));recordExit(r,1,null);assert.equal(JSON.parse(fs.readFileSync(file)).state,'listening');}finally{fs.rmSync(home,{recursive:true,force:true});}});
