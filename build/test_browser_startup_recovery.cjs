'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {runStage,loadNavigation,openExtensionDeveloperMode}=require('../src/ocs-app/lib/src/browser-startup');
const Switch=require('../src/ocs-app/lib/src/ocs-script-switch');
const Runtime=require('../src/ocs-app/lib/src/extension-runtime');

test('an unresponsive stage fails with its name and a later attempt can succeed',async()=>{
 await assert.rejects(runStage('合成失联阶段',()=>new Promise(()=>{}),20),error=>error.code==='BROWSER_STAGE_TIMEOUT'&&error.message.includes('合成失联阶段'));
 assert.equal(await runStage('重试',()=>Promise.resolve('ready'),100),'ready');
 await assert.rejects(runStage('配置读取',()=>{throw Error('invalid config');},100),/invalid config/);
});

test('a stalled navigation falls back, but closing the browser never creates a new page',async()=>{
 const visited=[];let content;
 const page={async goto(url,options){visited.push({url,...options});if(visited.length===1)throw Error('navigation timeout');},isClosed:()=>false,async setContent(html){content=html;}};
 await loadNavigation(page,'http://localhost/index.html');
 assert.equal(visited[0].waitUntil,'domcontentloaded');assert(visited[0].timeout<=5000);
 assert.equal(visited[1].url,'about:blank');assert.match(content,/正在初始化浏览器/);
 page.isClosed=()=>true;page.goto=async()=>{throw Error('closed');};
 await assert.rejects(loadNavigation(page,'http://localhost/index.html'),/closed/);
});

test('ScriptCat list does not wait for its starting messaging service and checks real registrations',async()=>{
 let messageCalls=0;
 const context={setTimeout,clearTimeout,chrome:{
  runtime:{sendMessage(){messageCalls++;}},
  storage:{local:{getKeys:async()=>['script:official','script:unrelated','other'],get:async()=>({
   'script:official':{uuid:'official',name:'OCS 网课助手',namespace:'https://enncy.cn',status:1},
   'script:unrelated':{uuid:'unrelated',name:'OCS 网课助手',namespace:'https://another.example',status:1}
  })}},userScripts:{getScripts:async()=>[]}
 }};
 vm.createContext(context);const operation=vm.runInContext('('+Switch.managerOperation.toString()+')',context);
 assert.deepEqual(JSON.parse(JSON.stringify(await operation({kind:'scriptcat',action:'list'}))),[{uuid:'official',enabled:true,registered:false}]);
 assert.equal(messageCalls,0);
});

function fixture(t,{persistent=false,appliedBeforeFailure=false,permanent=false}={}){
 const root=path.resolve(process.env.XBT_TEST_TMP||__dirname),directory=fs.mkdtempSync(path.join(root,'startup-switch-'));
 t.after(()=>{assert.equal(path.dirname(directory),root);fs.rmSync(directory,{recursive:true,force:true});});
 const receiptFile=path.join(directory,'receipt.json'),state={enabled:true,registered:true},events=[];let failure=true,reloads=0;
 const original=Runtime.reloadManager;
 Runtime.reloadManager=async(_context,id)=>{assert.equal(id,'ndcooeababalnlpkfedmmbbbgkljhpjf');reloads++;return {applied:true};};
 t.after(()=>{Runtime.reloadManager=original;});
 const context={async newPage(){return {async goto(){},async close(){events.push('close');},async waitForTimeout(){},async evaluate(_fn,input){
  if(input.action==='list')return [{uuid:'official',...state}];
  events.push('set');
  if(failure){if(appliedBeforeFailure)state.enabled=state.registered=input.enabled;if(!persistent)failure=false;throw Error(permanent?'脚本管理器拒绝操作':'脚本管理器未响应');}
  state.enabled=state.registered=input.enabled;return true;
 }};}};
 const options={managers:[{id:'scriptcat',chromeId:'ndcooeababalnlpkfedmmbbbgkljhpjf',applied:true,requestedEnabled:true,enabled:true}],enabled:false,receiptFile};
 return {context,options,state,events,reloads:()=>reloads};
}

for(const appliedBeforeFailure of [false,true])test('transient manager failure recovers once and verifies the final state; committed='+appliedBeforeFailure,async t=>{
 const f=fixture(t,{appliedBeforeFailure});const result=await Switch.apply(f.context,f.options);
 assert(result.applied);assert.equal(result.results[0].recovered,true);assert.equal(f.reloads(),1);
 assert.equal(f.state.enabled,false);assert.equal(f.state.registered,false);
 assert.equal(Switch.readReceipt(f.options.receiptFile).suspended.length,1);
 assert.equal(f.events.filter(event=>event==='set').length,appliedBeforeFailure?1:2);
 await Switch.apply(f.context,{...f.options,enabled:true});assert.equal(f.state.enabled,true);
 assert.equal(Switch.readReceipt(f.options.receiptFile).suspended.length,0);
});

test('persistent manager failure stops after one recovery and retains the restoration record',async t=>{
 const f=fixture(t,{persistent:true});await assert.rejects(Switch.apply(f.context,f.options),/未响应/);
 assert.equal(f.reloads(),1);assert.equal(Switch.readReceipt(f.options.receiptFile).suspended.length,1);
});

test('a real manager rejection is not masked by automatic reload',async t=>{
 const f=fixture(t,{permanent:true});await assert.rejects(Switch.apply(f.context,f.options),/拒绝操作/);assert.equal(f.reloads(),0);
});

function extensionsFixture({initial=false,delay=0,timeouts=0,disabled=false,clickFailure=false,close=false,edge=false}={}){
 const calls={visits:0,clicks:0,reloads:0,closed:0,reads:0,waits:[],enabled:initial};
 const timeout=()=>Object.assign(Error('\x1b[2mTimeout waiting for #devMode\x1b[22m'),{name:'TimeoutError'});
 const toggle={
  isVisible:async()=>true,
  async waitFor({state,timeout:ms}){
   calls.waits.push(ms);assert.equal(state,'visible');
   if(timeouts-- > 0||delay>=ms||close)throw timeout();
  },
  async evaluate(fn,isEdge){
   assert.equal(isEdge,edge);
   if(calls.clicks&&++calls.reads===2)calls.enabled=true;
   return fn({disabled,checked:calls.enabled,getAttribute:name=>name==='aria-pressed'?String(calls.enabled):null},isEdge);
  },
  async click(){calls.clicks++;if(clickFailure)throw timeout();}
 };
 const page={
  locator(selector){assert.ok(selector.includes(edge?'#developer-mode':'#devMode'));return toggle;},
  async goto(url,{waitUntil}){assert.equal(url,'chrome://extensions/');assert.equal(waitUntil,'domcontentloaded');calls.visits++;},
  isClosed:()=>close,async close(){calls.closed++;},async waitForTimeout(){},
  async $$(selector){assert.equal(selector,'[id="dev-reload-button"]');assert.ok(calls.enabled);return [{async click(){calls.reloads++;}}];}
 };
 return {run:()=>openExtensionDeveloperMode({newPage:async()=>page},edge),calls};
}
test('slow Chromium toolbar, delayed confirmation and repeat starts never switch an enabled mode off',async()=>{
 for(const edge of [false,true]){
  const first=extensionsFixture({delay:1800,edge});await first.run();
  assert.equal(first.calls.visits,1);assert.equal(first.calls.clicks,1);assert.equal(first.calls.reloads,edge?0:1);
  assert.equal(first.calls.enabled,true);assert.equal(first.calls.closed,1);
  const again=extensionsFixture({initial:true,edge});
  for(let i=0;i<4;i++)await again.run();
  assert.equal(again.calls.clicks,0);assert.equal(again.calls.reloads,0);assert.equal(again.calls.closed,4);
 }
});
test('one extensions-page readiness timeout recovers on the same tab',async()=>{
 const f=extensionsFixture({timeouts:1,initial:true});await f.run();
 assert.equal(f.calls.visits,2);assert.equal(f.calls.closed,1);assert.equal(f.calls.clicks,0);
 assert.ok(f.calls.waits.every(ms=>ms>1000&&ms<=5500));
});
test('persistent timeout, managed control and uncertain click fail safely without replaying a click',async()=>{
 for(const options of [{timeouts:2},{disabled:true},{clickFailure:true}]){
  const f=extensionsFixture(options);
  await assert.rejects(f.run(),e=>e.code==='BROWSER_EXTENSION_MODE'&&/重试/.test(e.message)&&!/[#\x00-\x1f]/.test(e.message));
  assert.equal(f.calls.visits,options.timeouts?2:1);assert.equal(f.calls.closed,1);
  assert.equal(f.calls.clicks,options.clickFailure?1:0);assert.equal(f.calls.reloads,0);
 }
});
test('closing an extensions tab during startup does not retry or reopen it',async()=>{
 const f=extensionsFixture({close:true});await assert.rejects(f.run(),{name:'TimeoutError'});
 assert.equal(f.calls.visits,1);assert.equal(f.calls.clicks,0);assert.equal(f.calls.closed,1);
});

// Stub the native helper's pipes, keeping the real guard startup and cancellation logic.
function guardFixture(events){
 const {EventEmitter}=require('node:events'),context=new EventEmitter();
 const calls=[],warnings=[];
 const browser={isConnected:()=>!context.disconnected,
  newBrowserCDPSession:async()=>({send:async()=>({processInfo:[{id:1234,type:'browser'}]}),detach:async()=>{}})};
 context.browser=()=>browser;
 const ready={ready:true,version:4,windows:1,groupedWindows:1};
 function spawn(file,args){
  calls.push([file,...args]);
  const event=events.shift();
  assert.ok(event,'unexpected extra guard attempt');
  const child=new EventEmitter();
  child.stdin=new EventEmitter();child.stdout=new EventEmitter();child.stderr={resume(){}};
  function exit(code,late){
   child.exitCode=code;child.emit('exit',code,null);
   if(late)child.stdout.emit('data',JSON.stringify(late)+'\n');
   child.emit('close',code,null);
  }
  child.stdin.end=()=>exit(0);
  child.stdin.write=value=>{
   if(value.startsWith('show\t'))child.stdout.emit('data',JSON.stringify({showRequest:Number(value.slice(5)),shown:true})+'\n');
  };
  process.nextTick(()=>{
   if(typeof event==='number')return exit(event);
   if(event==='late')return exit(6,ready);
   if(event==='mismatch')return exit(6,{...ready,version:3});
   if(event==='empty')return exit(6,{ready:true,version:4});
   if(event==='close')return context.emit('close');
   if(event==='cancel'){context.cancelled=true;return exit(6);}
   if(event==='disconnect'){context.disconnected=true;return exit(6);}
   if(event==='closeBetween'){exit(6);setImmediate(()=>context.emit('close'));return;}
   if(event==='cancelBetween'){exit(6);setImmediate(()=>context.cancelled=true);return;}
   const text=JSON.stringify(ready)+'\n';
   child.stdout.emit('data',text.slice(0,8));
   child.stdout.emit('data',text.slice(8));
  });
  return child;
 }
 const sandbox={module:{},__dirname,require:id=>id==='node:child_process'?{spawn}:require(id),process:{platform:'win32'},
  setTimeout,clearTimeout,setInterval,clearInterval,console:{warn:m=>warnings.push(m)}};
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../src/ocs-app/lib/src/browser-window-guard.js'),'utf8'),sandbox);
 const start=()=>sandbox.module.exports.attachWindowGuard(context,{toolRoot:__dirname,executablePath:'fixture.exe',isCancelled:()=>context.cancelled});
 return {calls,warnings,start,context};
}

test('native startup retries one unconfirmed frame check on the same browser and releases every listener',async()=>{
 for(const events of [['ready'],[6,'ready']]){
  const count=events.length,f=guardFixture(events);
  const guard=await f.start();
  assert.equal(guard.pid,1234);
  assert.equal(f.calls.length,count);
  assert.equal(f.warnings.length,count-1);
  assert.deepEqual(f.calls[0],f.calls.at(-1));
  assert.equal(f.context.listenerCount('close'),1);
  await guard.show();
  await guard.dispose();
  assert.equal(f.context.listenerCount('close'),0);
  await assert.rejects(guard.show(),/关闭/);
 }
});

test('native helper diagnostics keep the last exit code and never retry non-frame errors or a drained ready message',async()=>{
 for(const code of [2,3,4,5,6,'late','mismatch','empty']){
  const f=guardFixture(code===6?[6,6]:[code]);
  if(['mismatch','empty'].includes(code))await assert.rejects(f.start(),/版本不匹配/);
  else await assert.rejects(f.start(),err=>err.guardExitCode===(code==='late'?6:code)&&err.message.includes('退出码 '+err.guardExitCode));
  assert.equal(f.calls.length,code===6?2:1);
  assert.equal(f.context.listenerCount('close'),0);
 }
});

test('native helper startup stops on worker cancellation, context close or browser disconnect, including during backoff',async()=>{
 for(const event of ['close','cancel','disconnect','closeBetween','cancelBetween']){
  const f=guardFixture([event]);
  await assert.rejects(f.start(),/已取消|退出码 6/);
  assert.equal(f.calls.length,1);
  assert.equal(f.context.listenerCount('close'),0);
 }
 const f=guardFixture([]);
 f.context.cancelled=true;
 await assert.rejects(f.start(),/已取消/);
 assert.equal(f.calls.length,0);
 assert.equal(f.context.listenerCount('close'),0);
});

