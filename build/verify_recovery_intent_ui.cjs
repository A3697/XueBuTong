'use strict';
// Actual panel and main-monitor DOM, with real controller WebSocket routing and
// a synthetic loopback backend. No account profiles, login or external traffic.
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),assert=require('node:assert/strict');
const {IntegrationController}=require('../src/fusion/live-controller.cjs');
const {AutomaticRelogin}=require('../src/fusion/automatic-relogin.cjs');
const {TaskWatchdog}=require('../src/fusion/task-watchdog.cjs');
const {StarMonitor}=require('../src/fusion/star-monitor.cjs');
const source=path.resolve(__dirname,'..'),runtime=process.env.XBT_RUNTIME_ROOT,qa=process.env.XBT_QA_ROOT;
if(!runtime||!qa)throw Error('Set XBT_RUNTIME_ROOT and XBT_QA_ROOT');
const record=fs.mkdtempSync(path.join(qa,'recovery-intent-ui-'));
const {chromium}=require(path.join(runtime,'ocs-lab/resources/app/node_modules/playwright-core'));
const result={passed:false,checks:[],errors:[],network:[],synthetic:true,record};
const controller=Object.create(IntegrationController.prototype),calls=[];
const r={uid:'synthetic',port:1,token:'fixture',loggedIn:true,enhanced:true,state:'running',socket:{readyState:1}};
let run={running:true,paused:false,stopping:false,active_index:0,task_index:0},panelPage,monitorPage,failIntent=false;
const queue=[{course_id:'1',clazz_id:'2',mode:'task',label:'合成课程',status:'ready'}];
controller.runtimes=new Map([[r.uid,r]]);controller.appendLog=()=>{};
controller.automaticRelogin=new AutomaticRelogin({root:record});
controller.watchdog=new TaskWatchdog(controller,{setTimer:()=>({unref(){}}),clearTimer(){}});
const priorSocket=globalThis.WebSocket;globalThis.WebSocket=class{constructor(){this.readyState=1;}close(){}};
controller.connectEvents(r);globalThis.WebSocket=priorSocket;
const monitor=new StarMonitor(controller);
function emit(type,payload={}){r.socket.onmessage({data:JSON.stringify({type,payload})});}
async function emitRun(){emit('run.state',{...run});if(panelPage)await panelPage.evaluate(value=>globalThis.__qa?.onEvent('run.state',value),{...run});}
async function api(method,url,body){
 calls.push({method,url,body});
 if(url==='/api/integration/recovery/cancel'||url==='/api/integration/recovery/resume'){
  if(failIntent)throw Error('fixture intent unavailable');emit(url.endsWith('/cancel')?'integration.recovery-cancel':'integration.recovery-resume');return{ok:true};
 }
 if(url==='/api/integration/run-options')return body||{beisu:1,ignore_progress:false,auto_submit:false};
 if(url==='/api/run')return{...run};
 if(url.startsWith('/api/run/')){const action=url.slice('/api/run/'.length);if(action==='stop')run={...run,running:false,paused:false,stopping:false};else if(action==='pause')run={...run,paused:true};else if(action==='start'||action==='resume')run={...run,running:true,paused:false,stopping:false};else throw Error('unknown run action');await emitRun();return{accepted:true};}
 if(url==='/api/integration/monitor-progress')return{revision:1,queue:{restore_ready:true},video:{active:false}};
 if(url==='/api/queue')return{items:queue};
 if(url.endsWith('/tasks'))return{tasks:[],chapters:[]};
 if(url.endsWith('/chapters'))return{chapters:[],course:'合成课程'};
 if(url.includes('/session'))return{logged_in:true,name:'合成用户'};
 if(url==='/api/courses'||url==='/api/courses/reload')return{courses:[]};
 return{courses:{},tasks:[],chapters:[],items:[],categories:[],settings:{},ok:true};
}
controller.request=(_r,method,url,body)=>api(method,url,body);
const server=http.createServer(async(req,res)=>{
 const u=new URL(req.url,'http://127.0.0.1');
 if(u.pathname.startsWith('/api/')){let raw='';for await(const part of req)raw+=part;let value;try{value=await api(req.method,u.pathname,raw?JSON.parse(raw):undefined);}catch(error){res.statusCode=503;value={detail:error.message};}res.setHeader('Content-Type','application/json; charset=utf-8');res.end(JSON.stringify(value));return;}
 const name=u.pathname==='/'?'index.html':u.pathname.slice(1),file=path.resolve(source,'src/star-panel',name);
 if(!file.startsWith(path.join(source,'src/star-panel')+path.sep)||!fs.existsSync(file)){res.writeHead(404).end();return;}
 res.setHeader('Content-Type',name.endsWith('.js')?'text/javascript; charset=utf-8':name.endsWith('.css')?'text/css':'text/html; charset=utf-8');
 let body=fs.readFileSync(file);if(name==='app.js')body=body.toString()+'\nglobalThis.__qa={S,onEvent,renderRun,renderSession};';res.end(body);
});
const methods=()=>calls.filter(x=>x.method==='POST'||x.method==='PUT').map(x=>x.method+' '+x.url);
function expect(sequence){assert.deepEqual(methods(),sequence);calls.length=0;}
(async()=>{let browser;try{
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 browser=await chromium.launch({executablePath:path.join(runtime,'ocs-lab/resources/bin/chrome/chrome/chrome.exe'),headless:true,args:['--no-proxy-server']});
 panelPage=await browser.newPage({viewport:{width:1450,height:950}});panelPage.setDefaultTimeout(7000);panelPage.on('pageerror',error=>result.errors.push(error.message));
 await panelPage.route('**/*',route=>{const address=new URL(route.request().url());if(address.hostname!=='127.0.0.1'){result.network.push(route.request().url());return route.abort();}return route.continue();});
 await panelPage.addInitScript(()=>globalThis.WebSocket=class{close(){}});
 await panelPage.goto('http://127.0.0.1:'+server.address().port+'/#t=fixture');await panelPage.waitForFunction(()=>!!globalThis.__qa);await emitRun();calls.length=0;
 await panelPage.locator('#btnRunPause').click();await panelPage.waitForFunction(()=>__qa.S.run.paused===true);
 expect(['POST /api/integration/recovery/cancel','POST /api/run/pause']);assert.equal(controller.watchdog.state(r).held,true);result.checks.push('actual panel pause cancels recovery before pausing runner');
 await panelPage.locator('#btnRunPause').click();await panelPage.waitForFunction(()=>__qa.S.run.paused===false);
 expect(['POST /api/integration/recovery/resume','POST /api/run/resume']);assert.equal(controller.watchdog.state(r).held,false);result.checks.push('actual continue button re-arms watchdog through backend event before resume');
 await panelPage.locator('#btnRunStop').click();await panelPage.waitForFunction(()=>__qa.S.run.running===false);
 expect(['POST /api/integration/recovery/cancel','POST /api/run/stop']);assert.equal(controller.watchdog.state(r).held,true);result.checks.push('actual stop button cancels automatic recovery and restores start control');
 await panelPage.locator('#btnRunStart').click();await panelPage.waitForFunction(()=>__qa.S.run.running===true);
 expect(['PUT /api/integration/run-options','POST /api/integration/recovery/resume','POST /api/run/start']);assert.equal(controller.watchdog.state(r).held,false);result.checks.push('actual start saves run options and sends explicit new recovery intent');
 failIntent=true;await panelPage.locator('#btnRunPause').click();await panelPage.waitForTimeout(150);
 expect(['POST /api/integration/recovery/cancel']);assert.equal(run.paused,false);failIntent=false;result.checks.push('failed intent endpoint does not silently execute the subsequent runner command');
 await panelPage.screenshot({path:path.join(record,'panel-intent-controls.png')});
 monitorPage=await browser.newPage({viewport:{width:1100,height:760}});monitorPage.setDefaultTimeout(7000);monitorPage.on('pageerror',error=>result.errors.push(error.message));await monitorPage.route('**/*',route=>route.abort());
 await monitorPage.setContent('<html lang="zh-CN"><main id="host" style="padding:24px"></main></html>');await monitorPage.addStyleTag({path:path.join(source,'src/fusion/workspace-ui.css')});
 for(const name of ['scroll-follow.js','task-state.js'])await monitorPage.addScriptTag({path:path.join(source,'src/star-panel',name)});
 await monitorPage.addScriptTag({path:path.join(source,'src/fusion/star-monitor-ui.js')});await monitorPage.exposeFunction('getMonitor',input=>monitor.snapshot(input));await monitorPage.exposeFunction('taskAction',input=>monitor.action(input));
 monitor.observe(r,{type:'snapshot',payload:{queue,run:{...run}}});
 await monitorPage.evaluate(async()=>{globalThis.view=FusionStarMonitor.mount({host:document.querySelector('#host'),uid:'synthetic',bridge:{getStarMonitor:globalThis.getMonitor,starTaskAction:globalThis.taskAction},onError:error=>{throw error;}});await view.refresh();});calls.length=0;
 await monitorPage.getByRole('button',{name:'暂停当前账号',exact:true}).click();await monitorPage.waitForFunction(()=>document.querySelector('.fusion-task-run-info').textContent.includes('暂停'));
 expect(['POST /api/integration/recovery/cancel','POST /api/run/pause']);assert.equal(controller.watchdog.state(r).held,true);
 await monitorPage.getByRole('button',{name:'继续当前账号',exact:true}).click();await monitorPage.waitForFunction(()=>document.querySelector('.fusion-task-run-info').textContent.includes('执行中'));
 expect(['POST /api/run/resume']);assert.equal(controller.watchdog.state(r).held,false);result.checks.push('actual main monitor pause/continue buttons control the same recovery gates');
 await monitorPage.getByRole('button',{name:'停止当前账号',exact:true}).click();await monitorPage.waitForFunction(()=>document.querySelector('.fusion-task-run-info').textContent==='未在执行');
 expect(['POST /api/integration/recovery/cancel','POST /api/run/stop']);assert.equal(controller.watchdog.state(r).held,true);
 await monitorPage.getByRole('button',{name:'开始刷课当前账号',exact:true}).click();await monitorPage.waitForFunction(()=>document.querySelector('.fusion-task-run-info').textContent.includes('执行中'));
 expect(['POST /api/run/start']);assert.equal(controller.watchdog.state(r).held,false);result.checks.push('actual main monitor stop/start re-arms without relogin, duplicate queue insertion or account restart');
 await monitorPage.screenshot({path:path.join(record,'main-monitor-intent-controls.png')});
 assert.deepEqual(result.errors,[]);assert.deepEqual(result.network,[]);result.passed=true;
}catch(error){result.error=error.stack;process.exitCode=1;}finally{
 r.stopping=true;controller.watchdog.dispose();controller.automaticRelogin.dispose();await browser?.close();await new Promise(resolve=>server.close(resolve));fs.writeFileSync(path.join(record,'result.json'),JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify(result));
}})();
