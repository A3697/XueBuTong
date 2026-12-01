'use strict';
// Real desktop monitor DOM and controller, with a synthetic local backend.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {StarMonitor}=require('../src/fusion/star-monitor.cjs');
const source=path.resolve(__dirname,'..'),runtime=process.env.XBT_RUNTIME_ROOT,qa=process.env.XBT_QA_ROOT;
if(!runtime||!qa)throw Error('Set XBT_RUNTIME_ROOT and XBT_QA_ROOT');
const record=fs.mkdtempSync(path.join(qa,'monitor-stop-ui-'));
const {chromium}=require(path.join(runtime,'ocs-lab/resources/app/node_modules/playwright-core'));
const report={passed:false,checks:[],pageErrors:[],record};
const queue=[{course_id:'1',clazz_id:'2',mode:'task',label:'合成课程',status:'ready'}];
const tasks=[{chapter_id:'c',index:0,name:'中断的合成任务',type:'workid',status:'cancelled',finished:false}];
const r={uid:'synthetic',port:1,loggedIn:true,enhanced:false,socket:{readyState:1}};
let backendRun={running:true,paused:false,stopping:false,active_index:0,task_index:0},starts=0;
const controller={runtimes:new Map([['synthetic',r]]),getNativeRunOptions:async()=>({beisu:1,auto_submit:false}),
 request:async(_r,method,url)=>{
  if(url==='/api/queue')return {items:queue};
  if(url==='/api/run')return {...backendRun};
  if(url.endsWith('/tasks'))return {tasks,chapters:[{id:'c'}],current_chapter:'c'};
  if(url.endsWith('/chapters'))return {chapters:[],course:'合成课程'};
  if(url==='/api/run/start'){starts++;backendRun={...backendRun,running:true,stopping:false};monitor.observe(r,{type:'run.state',payload:{...backendRun}});return {accepted:true};}
  throw Error('Unexpected request '+method+' '+url);
 }};
const monitor=new StarMonitor(controller);
(async()=>{let browser;try{
 browser=await chromium.launch({executablePath:path.join(runtime,'ocs-lab/resources/bin/chrome/chrome/chrome.exe'),headless:true,args:['--no-proxy-server']});
 const page=await browser.newPage({viewport:{width:1100,height:760}});page.on('pageerror',error=>report.pageErrors.push(error.message));
 await page.route('**/*',route=>route.abort());
 await page.setContent('<html lang="zh-CN"><main id="host" style="padding:24px"></main></html>');
 await page.addStyleTag({path:path.join(source,'src/fusion/workspace-ui.css')});
 for(const name of ['scroll-follow.js','task-state.js'])await page.addScriptTag({path:path.join(source,'src/star-panel',name)});
 await page.addScriptTag({path:path.join(source,'src/fusion/star-monitor-ui.js')});
 await page.exposeFunction('getMonitor',input=>monitor.snapshot(input));
 await page.exposeFunction('taskAction',input=>monitor.action(input));
 monitor.observe(r,{type:'snapshot',payload:{queue,run:{...backendRun}}});
 await page.evaluate(async()=>{window.view=FusionStarMonitor.mount({host:document.querySelector('#host'),uid:'synthetic',bridge:{getStarMonitor:window.getMonitor,starTaskAction:window.taskAction},onError:error=>{throw error;}});await view.refresh();});
 assert.match(await page.locator('.fusion-task-run-info').innerText(),/执行中/);
 backendRun={...backendRun,stopping:true};monitor.observe(r,{type:'run.state',payload:{...backendRun}});await page.evaluate(()=>view.refresh());
 assert.match(await page.locator('.fusion-task-run-info').innerText(),/正在停止/);
 assert(await page.getByRole('button',{name:'停止当前账号',exact:true}).isDisabled());
 report.checks.push('active worker stop request disables controls until completion');
 backendRun={...backendRun,running:false,stopping:true};monitor.observe(r,{type:'run.done',payload:{done:0,total:1}});
 await page.evaluate(()=>view.refresh());
 const start=page.getByRole('button',{name:'开始刷课当前账号',exact:true});
 assert(await start.isVisible());assert(await start.isEnabled());
 assert.equal(await page.locator('.fusion-task-run-info').innerText(),'未在执行');
 assert.match(await page.locator('.fusion-task-table').innerText(),/已中断/);
 assert(!(await page.locator('.fusion-task-table').innerText()).includes('cancelled'));
 report.checks.push('panel run.done restores idle and start button, cancelled badge is Chinese');
 await page.evaluate(()=>view.refresh(true));
 assert(await start.isEnabled());assert.equal(await page.locator('.fusion-task-run-info').innerText(),'未在执行');
 report.checks.push('manual refresh of upstream running=false/stopping=true remains idle');
 await start.click();await page.waitForFunction(()=>document.querySelector('.fusion-task-run-info').textContent.includes('执行中'));
 assert.equal(starts,1);assert.equal(r.loggedIn,true);
 report.checks.push('main monitor starts again without restarting or logging into the account');
 backendRun={...backendRun,running:false,stopping:true};monitor.state(r).lastLocalRead=Date.now()-5001;
 await page.evaluate(()=>view.refresh());assert(await start.isEnabled());
 report.checks.push('missed terminal event recovers through throttled local state read with socket open');
 await page.screenshot({path:path.join(record,'stopped-monitor.png')});
 assert.deepEqual(report.pageErrors,[]);report.passed=true;
}finally{if(browser)await browser.close();fs.writeFileSync(path.join(record,'result.json'),JSON.stringify(report,null,2)+'\n');}
console.log(JSON.stringify(report));})().catch(error=>{console.error(error);process.exitCode=1;});
