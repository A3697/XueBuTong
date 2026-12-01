'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {createRequire}=require('node:module'),{EventEmitter}=require('node:events');
const controllerFile=path.join(__dirname,'../src/fusion/live-controller.cjs');

async function fixture(t){
 const root=fs.mkdtempSync(path.join(process.env.XBT_QA_ROOT||process.cwd(),'controller-cleanup-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const calls=[],timers=new Set(),uid='cleanup_fixture',profile={loginKind:'cx-phone',username:'fixture',revision:1,starEnhancementsEnabled:false};
 const child=new EventEmitter();Object.assign(child,{pid:24680,exitCode:null,stdout:{resume(){}},stderr:{resume(){}},stdin:{end(){calls.push('stop-request');}},kill(){throw Error('Unexpected forced stop');}});
 const localRequire=createRequire(controllerFile),module={exports:{}};
 const schedule=(fn,ms)=>{const timer={fn,ms,unref(){}};timers.add(timer);return timer;};
 const context={module,exports:module.exports,console,process,Buffer,AbortController,AbortSignal,
  setTimeout:schedule,setInterval:schedule,clearTimeout:timer=>timers.delete(timer),clearInterval:timer=>timers.delete(timer),
  require(name){
   if(name==='node:child_process')return {spawn(_python,args){
    const session=args[args.indexOf('--session')+1],home=path.join(root,'instances',uid,'sessions',session);
    fs.mkdirSync(home,{recursive:true});fs.writeFileSync(path.join(home,'startup-state.json'),JSON.stringify({state:'listening',pid:child.pid,uid,session}));
    return child;
   }};
   return localRequire(name);
  },
  WebSocket:class{constructor(){this.readyState=1;}close(){calls.push('socket-close');this.onclose?.();}}
 };
 vm.runInNewContext(fs.readFileSync(controllerFile,'utf8'),context,{filename:controllerFile});
 const controller=Object.create(module.exports.IntegrationController.prototype);
 Object.assign(controller,{labRoot:root,python:'synthetic-python',runtimes:new Map(),stoppedAt:new Map(),
  automaticRelogin:{cancel(){calls.push('cancel-relogin');}},base:()=>profile,plainSecret:()=>'',aiConfigurations:()=>[],bankConfig:()=>({banks:[]}),
  appendLog(_uid,_level,message){calls.push(message);},status:()=>({state:'running'}),persist(){},
  machineJson:async()=>({pid:child.pid,host:'127.0.0.1',uid,port:1,token:'fixture-only'}),
  request:async(_r,_method,route)=>{assert(['/api/session/login','/api/session'].includes(route));return {logged_in:true};}
 });
 controller.plainSecret=(_uid,key)=>key==='password'?'fixture-password':'';
 await controller.startRuntime(uid);
 const runtime=controller.runtimes.get(uid);runtime.reconnect=schedule(()=>{throw Error('Disposed reconnect fired');},3000);
 runtime.gateway={close:async()=>calls.push('gateway-close')};
 t.after(()=>{runtime.stopping=true;for(const timer of timers)timers.delete(timer);});
 return {controller,runtime,child,calls,timers,uid,root};
}

test('manual stop disposes observation resources but waits for actual child exit',async t=>{
 const f=await fixture(t),{controller,runtime,child,calls,timers,uid}=f;
 controller.onCloseHtml=async()=>calls.push('close-panel');
 let completed=false;const stopped=controller.stopRuntime(uid).then(()=>{completed=true;});
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(completed,false);assert.equal(runtime.stopping,true);assert.equal(runtime.abort.signal.aborted,true);
 assert.equal(timers.size,0);assert.equal(calls.filter(x=>x==='stop-request').length,1);assert(controller.runtimes.has(uid));
 assert(calls.indexOf('close-panel')<calls.indexOf('socket-close'));
 assert(!calls.includes('gateway-close'),'Gateway survives until backend exit');
 child.exitCode=0;child.emit('exit',0,null);await stopped;
 assert.equal(completed,true);assert.equal(controller.runtimes.has(uid),false);assert(controller.stoppedAt.has(uid));
 assert.equal(timers.size,0);assert(calls.includes('gateway-close'));
});

test('natural exit cleans runtime resources and records an unconfirmed shutdown as failure',async t=>{
 const {controller,runtime,child,calls,timers,uid}=await fixture(t);
 child.exitCode=1;child.emit('exit',1,null);
 assert.equal(runtime.exited,true);assert.equal(runtime.abort.signal.aborted,true);assert.equal(timers.size,0);
 assert.equal(controller.runtimes.has(uid),false);assert(controller.stoppedAt.has(uid));
 assert(calls.includes('cancel-relogin'));assert(calls.includes('gateway-close'));
 const state=JSON.parse(fs.readFileSync(path.join(runtime.home,'startup-state.json'),'utf8'));
 assert.equal(state.state,'failed');assert.equal(state.error,'process_exited_before_final_state');
});

test('old child exit cleans only its resources and keeps a replacement runtime registered',async t=>{
 const {controller,runtime,child,calls,timers,uid}=await fixture(t),replacement={uid,state:'running'};
 controller.runtimes.set(uid,replacement);child.exitCode=0;child.emit('exit',0,null);
 assert.equal(controller.runtimes.get(uid),replacement);assert.equal(runtime.exited,true);assert.equal(timers.size,0);
 assert(calls.includes('socket-close'));assert(calls.includes('gateway-close'));
 assert(!calls.includes('cancel-relogin'));assert.equal(controller.stoppedAt.has(uid),false);
});
