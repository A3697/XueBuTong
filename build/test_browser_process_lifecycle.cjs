'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path'),{EventEmitter}=require('node:events');
const source=fs.readFileSync(path.join(__dirname,'../src/ocs-app/public/assets/index.c87a5b08.js'),'utf8');
const code=source.slice(source.indexOf('class Process extends '),source.indexOf('const processes = reactive([]);'));
test('late old-worker close/exit never removes the replacement process or releases its lease',async()=>{
 const processes=[],released=[],shells=[];
 const context={events:{exports:EventEmitter},__publicField:(obj,key,value)=>obj[key]=value,processes,process:{env:{}},console,AbortController,setTimeout,clearTimeout,
  child_process:{fork(){const shell=new EventEmitter();shell.connected=true;shells.push(shell);return shell;}},
  createRemoteScriptWorker:()=>()=>{},remote:{path:{call:async()=> 'fixture-script.js'},app:{call:async()=> 'fixture-root'}},
  store:{paths:{},render:{setting:{browser:{}}}},window:{xingchanBridge:{releaseBrowser:async x=>released.push(x)}}};
 vm.createContext(context);vm.runInContext(code+';this.Process=Process;',context);const Process=context.Process;
 const browser={uid:'fixture',cachePath:'fixture',playwrightScripts:[]},old=new Process(browser,{});old.fusionLease={id:'old'};processes.push(old);await old.init();
 const closed=old.close();old.emit('browser-closed');await closed;
 const replacement=new Process(browser,{});replacement.fusionLease={id:'new'};processes.push(replacement);await replacement.init();
 shells[0].emit('exit',0);shells[0].emit('message',{event:'browser-closed',args:[]});
 assert.equal(Process.from('fixture'),replacement);assert.deepEqual(released.map(x=>x.id),['old']);
 shells[1].emit('exit',0);assert.equal(Process.from('fixture'),undefined);assert.deepEqual(released.map(x=>x.id),['old','new']);
});

for(const browserOnly of [false,true])test((browserOnly?'browser-only':'normal')+' restarts keep launch mode and one card across failure and retry; stopping clears it',async()=>{
 const workspace=fs.readFileSync(path.join(__dirname,'../src/fusion/workspace-ui.js'),'utf8');
 const tracking=workspace.slice(workspace.indexOf(' const browserRestarts='),workspace.indexOf(' async function initialize('));
 const entities=source.slice(source.indexOf('class Entity {'),source.indexOf('function formatExtensionArguments('));
 const processes=[],released=[],snapshots=[],state={native:{x:processes},seen:new Map(),prefs:{speeds:{}}};
 let count=0,fail=false,account;
 const launchOptions=[],initScripts=[];
 const error={code:'BROWSER_EXTENSION_MODE',message:'扩展页未就绪，请重试。'};
 const context={state,events:{exports:EventEmitter},__publicField:(obj,key,value)=>obj[key]=value,processes,process:{env:{}},console,AbortController,setTimeout,clearTimeout,
  child_process:{fork(){return Object.assign(new EventEmitter(),{connected:true});}},
  remote:{path:{call:async()=> 'fixture-script.js'},app:{call:async()=> 'fixture-root'},fs:{call:async()=>true}},
  store:{paths:{},render:{scripts:[{enable:true,isLocalScript:true,url:'demo.user.js'}],setting:{browser:{},launchOptions:{executablePath:'fixture.exe'}}}},
  window:{FusionWorkspace:{state},xingchanBridge:{claimBrowser:async()=>({id:++count}),releaseBrowser:async x=>released.push(x.id)}},
  profile:()=>account,nativeProcess:uid=>context.Process.from(uid),emit:()=>snapshots.push(state.seen.has('fixture')),
  createRemoteScriptWorker:shell=>(event,args)=>queueMicrotask(()=>{
   if(event==='init')initScripts.push(args.playwrightScripts.length);
   if(event==='launch')launchOptions.push([args.withoutAutomation,args.userscripts.length]);
   if(event==='launch')shell.emit('message',fail?{event:'startup-failed',args:[error]}:{event:'launched',args:[]});
   // Real worker shutdown can arrive before the launch rejection has unwound.
   if(event==='close'||(event==='launch'&&fail))shell.emit('message',{event:'browser-closed',args:[]});
   if(event==='launch'&&fail)shell.emit('exit',1);
   context.nativeChanged();
  })
 };
 vm.createContext(context);
 vm.runInContext(code+entities+tracking+';Object.assign(this,{Process,Browser,browserRestarts,nativeChanged,startBrowserFromCard});window.FusionWorkspace.trackBrowserRestart=trackBrowserRestart;',context);
 account=new context.Browser({uid:'fixture',name:'合成',cachePath:'fixture',histories:[],playwrightScripts:[{name:'fixture'}]});
 await (browserOnly?account.onlyLaunch():account.launch());assert.equal(context.Process.from('fixture').status,'launched');
 await Promise.all([account.relaunch(),account.relaunch()]);assert.equal(count,2);assert.deepEqual(released,[1]);
 assert.equal(context.Process.from('fixture').launchOptions.withoutAutomation,browserOnly);
 fail=true;await assert.rejects(account.relaunch(),error);
 assert.equal(context.Process.from('fixture'),undefined);assert.deepEqual(released,[1,2,3]);
 assert.equal(context.browserRestarts.get('fixture').failure,error.message);assert.ok(snapshots.every(Boolean));
 assert.equal(context.browserRestarts.get('fixture').withoutAutomation,browserOnly);
 fail=false;await Promise.all([context.startBrowserFromCard('fixture'),context.startBrowserFromCard('fixture')]);
 assert.equal(context.Process.from('fixture').status,'launched');assert.equal(context.browserRestarts.size,0);
 assert.ok(snapshots.every(Boolean));await account.close();assert.equal(state.seen.has('fixture'),false);
 assert.deepEqual(released,[1,2,3,4]);
 assert.deepEqual(initScripts,Array(4).fill(browserOnly?0:1));
 assert.deepEqual(launchOptions,Array(4).fill([browserOnly,browserOnly?0:1]));
});
