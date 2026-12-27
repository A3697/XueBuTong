'use strict';
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),assert=require('node:assert/strict');
const source=path.resolve(process.env.XBT_SOURCE_ROOT||path.join(__dirname,'..')),record=path.resolve(process.env.XBT_QA_ROOT||path.join(source,'..','XueBuTong_验收')),runtime=path.resolve(process.env.XBT_RUNTIME_ROOT||path.join(source,'..','XueBuTong_构建依赖/runtime'));fs.mkdirSync(path.join(record,'ui-evidence'),{recursive:true});
const {chromium}=require(path.join(runtime,'ocs-lab/resources/app/node_modules/playwright-core'));
const sleep=ms=>new Promise(r=>setTimeout(r,ms)),result={checks:[],errors:[]};
const server=http.createServer((req,res)=>{
 const u=new URL(req.url,'http://localhost');if(u.pathname.startsWith('/api/')){res.setHeader('Content-Type','application/json');res.end(JSON.stringify(u.pathname.includes('session')?{logged_in:false}:u.pathname==='/api/queue'?{items:[]}:{ok:true,items:[],categories:[]}));return;}
 const name=u.pathname==='/'?'index.html':u.pathname.slice(1),file=path.resolve(source,'src/star-panel',name);if(!file.startsWith(path.resolve(source,'src/star-panel')+path.sep)||!fs.existsSync(file)){res.writeHead(404).end();return;}
 res.setHeader('Content-Type',name.endsWith('.js')?'application/javascript; charset=utf-8':name.endsWith('.css')?'text/css':'text/html; charset=utf-8');let body=fs.readFileSync(file);if(name==='app.js')body=body.toString()+'\nglobalThis.__qa={S,onEvent,renderTasks,setLogShown,renderLog};';res.end(body);
});
(async()=>{await new Promise(r=>server.listen(0,'127.0.0.1',r));let browser;try{
 browser=await chromium.launch({executablePath:path.join(runtime,'ocs-lab/resources/bin/chrome/chrome/chrome.exe'),headless:true});const page=await browser.newPage({viewport:{width:1500,height:950}});page.on('pageerror',e=>result.errors.push(e.message));
 await page.addInitScript(()=>{window.WebSocket=class{close(){}};});await page.goto('http://127.0.0.1:'+server.address().port+'/#t=synthetic');await page.waitForFunction(()=>!!globalThis.__qa);await sleep(500);
 await page.evaluate(()=>{__qa.setLogShown(true);__qa.onEvent('log.history',{lines:Array.from({length:200},(_,i)=>({text:'合成日志 '+i,category:'测试',ts:Date.now()}))});});await sleep(150);
 const bottom=()=>page.locator('#runLog').evaluate(e=>e.scrollHeight-e.scrollTop-e.clientHeight<3);assert(await bottom());
 await page.evaluate(()=>{window.firstLog=document.querySelector('#runLog .log-line');__qa.onEvent('log.line',{text:'合成追加日志',category:'测试'});});await sleep(100);assert(await page.evaluate(()=>firstLog===document.querySelector('#runLog .log-line')));result.checks.push('incremental log rows preserved');
 const row=await page.locator('#runLog .log-line').first().evaluate(e=>e.getBoundingClientRect().height);await page.locator('#runLog').hover();await page.mouse.wheel(0,-row*8);await sleep(180);assert(await page.locator('#logFollow').isChecked());await sleep(1600);assert(await bottom());result.checks.push('log small review keeps follow and resumes');
 await page.mouse.wheel(0,-row*55);await sleep(350);assert(!await page.locator('#logFollow').isChecked());await page.locator('#logFollow').check();result.checks.push('log over 20 rows disables follow');
 await page.evaluate(()=>__qa.onEvent('answer',{title:'界面合成题目',answer:'合成答案',source:'隔离测试'}));await page.locator('#btnAnswerTab').click();assert((await page.locator('#runLog').innerText()).includes('合成答案'));await page.locator('#btnLogTab').click();await sleep(100);assert.equal(await page.locator('#runLog .log-line').count(),201);assert(await bottom());result.checks.push('answer and log tabs retain content');
 await page.locator('#btnLogToggle').click();await page.evaluate(()=>__qa.onEvent('log.line',{text:'隐藏期间日志',category:'测试'}));await sleep(100);assert.equal(await page.locator('#runLog .log-line').count(),201);await page.locator('#btnLogToggle').click();await sleep(100);assert.equal(await page.locator('#runLog .log-line').count(),202);result.checks.push('hidden log render pauses and resumes');
 await page.evaluate(()=>{const s=__qa.S;s.queue=[{mode:'task'}];s.taskIndex=0;s.taskChapter='c90';s.run={running:true,active_index:0,task_index:0};s.tree=Array.from({length:100},(_,i)=>({id:'c'+i,label:String(i+1),name:'合成章节 '+i,has_points:true,state:i<90?'done':'pending',tasks:[{name:'合成视频',type:'video',index:0,finished:i<90,status:i===90?'running':'pending'}]}));__qa.renderTasks();});await sleep(200);
 const follow=page.getByRole('checkbox',{name:'跟随当前任务'}),scroll=page.locator('#taskBody').locator('..').locator('..');
 assert(await follow.isChecked());assert.equal(await page.locator('#taskBody tr.kid').count(),1);
 await scroll.hover();await page.mouse.wheel(0,-250);await sleep(300);assert(await follow.isChecked());await sleep(1550);await scroll.hover();await page.mouse.wheel(0,-2300);await sleep(350);assert(!await follow.isChecked());await follow.check();result.checks.push('panel task 25-row review threshold');
 await page.evaluate(()=>{__qa.S.taskChapter='c91';__qa.S.tree[90].tasks[0].status='done';__qa.S.tree[90].tasks[0].finished=true;__qa.S.tree[91].tasks[0].status='running';__qa.renderTasks();});await sleep(100);assert.equal(await page.locator('#taskBody tr.kid').count(),1);assert((await page.locator('#taskBody tr.kid').innerText()).includes('执行中'));result.checks.push('previous subsection collapses and current expands');
 await page.screenshot({path:path.join(record,'ui-evidence/synthetic-panel-follow.png')});
 const monitor=await browser.newPage({viewport:{width:1000,height:700}});monitor.on('pageerror',e=>result.errors.push(e.message));await monitor.setContent('<html><body><div id="host" style="height:600px"></div></body></html>');await monitor.addStyleTag({path:path.join(source,'src/fusion/workspace-ui.css')});for(const file of ['src/star-panel/scroll-follow.js','src/star-panel/task-state.js','src/fusion/star-monitor-ui.js'])await monitor.addScriptTag({path:path.join(source,file)});
 await monitor.evaluate(async()=>{window.fixture={queue:[{name:'合成课程',mode:'task'}],queueIndex:0,currentChapter:'c90',run:{running:true,active_index:0,task_index:0},tree:Array.from({length:100},(_,i)=>({id:'c'+i,label:String(i+1),name:'合成章节 '+i,has_points:true,tasks:[{name:'合成视频',type:'video',index:0,finished:i<90,status:i===90?'running':'pending'}]}))};window.view=FusionStarMonitor.mount({host:document.querySelector('#host'),uid:'synthetic',bridge:{getStarMonitor:async()=>fixture},onError:e=>{throw e;}});await view.refresh();});await sleep(200);
 const mt=monitor.getByRole('button',{name:'跟随当前任务'}),ms=monitor.getByLabel('账号任务列表');assert.equal(await mt.getAttribute('aria-pressed'),'true');await ms.hover();await monitor.mouse.wheel(0,-180);await sleep(250);assert.equal(await mt.getAttribute('aria-pressed'),'true');await sleep(1500);await ms.hover();await monitor.mouse.wheel(0,-1400);await sleep(300);assert.equal(await mt.getAttribute('aria-pressed'),'false');assert(await follow.isChecked());result.checks.push('monitor 10-row threshold independent of panel');
 await mt.click();await monitor.evaluate(async()=>{fixture.currentChapter='c91';fixture.tree[90].tasks[0].status='done';fixture.tree[90].tasks[0].finished=true;fixture.tree[91].tasks[0].status='running';await view.refresh(true);});await sleep(100);assert.equal(await monitor.locator('.fusion-task-child').count(),1);result.checks.push('monitor current subsection auto folds');
 // Navigation may rebuild a hidden monitor card before the route is shown.
 // The unchanged runner may not trigger another render once it becomes visible.
 await monitor.evaluate(async()=>{
  const host=document.querySelector('#host');
  host.classList.add('fusion-monitor-card');
  host.hidden=true;
  view.dispose();
  globalThis.view=FusionStarMonitor.mount({host,uid:'synthetic',bridge:{getStarMonitor:async()=>fixture}});
  await view.refresh();
  await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
  host.hidden=false;
 });
 await monitor.waitForFunction(()=>{
  const list=document.querySelector('.fusion-task-scroll'),row=list.querySelector('[data-current-task=true]');
  const box=list.getBoundingClientRect(),rect=row.getBoundingClientRect();
  return rect.height>0&&rect.top>=box.top&&rect.bottom<=box.bottom;
 },null,{timeout:3000});
 assert.equal(await mt.getAttribute('aria-pressed'),'true');
 result.checks.push('monitor restores the current row on navigation without another data refresh');
 // A reorder detaches and reattaches a card synchronously. Verify the real
 // dashboard buttons with no fresh task data or periodic redraw to help.
 const board=await browser.newPage({viewport:{width:1450,height:975}});
 board.on('pageerror',err=>result.errors.push(err.message));
 await board.route('**/*',req=>req.fulfill({contentType:'text/html',body:'<html><body><main id="host"></main></body></html>'}));
 await board.goto('http://127.0.0.1:'+server.address().port+'/#/dashboard');
 await board.addStyleTag({path:path.join(source,'src/fusion/workspace-ui.css')});
 for(const file of ['star-panel/scroll-follow.js','star-panel/task-state.js','fusion/monitor-layout.js','fusion/star-monitor-ui.js','fusion/workspace-ui.js']){
  await board.addScriptTag({path:path.join(source,'src',file)});
 }
 await board.evaluate(data=>{
  const users=[{uid:'a',name:'甲'},{uid:'b',name:'乙'}],s=FusionWorkspace.state;
  window.XingchanOCSFusion={model:{listBrowsers:()=>users}};
  for(const user of users){
   s.seen.set(user.uid,'xingchan');
   s.statuses.set(user.uid,{...user,state:'running',mode:'live',loggedIn:true});
  }
  s.bridge={
   getLogs:async({uid})=>({uid,cursor:1,lines:[]}),
   getStarMonitor:async({uid,knownRevision})=>knownRevision===1?{notModified:true}:{...structuredClone(data),uid,revision:1},
   saveWorkspacePreferences:async()=>{}
  };
  globalThis.dashboard=FusionWorkspace.mountDashboard(document.querySelector('#host'));
  globalThis.following=()=>{
   const table=document.querySelector('[data-account-uid="b"] .fusion-task-scroll');
   const row=table?.querySelector('[data-current-task=true]');
   if(!row)return false;
   const rect=row.getBoundingClientRect(),box=table.getBoundingClientRect();
   return rect.height>0&&rect.top>=box.top&&rect.bottom<=box.bottom;
  };
 },await monitor.evaluate(()=>fixture));
 await board.waitForFunction(()=>following(),null,{timeout:6000});
 await board.evaluate(()=>{FusionWorkspace.state.prefs.previewEnabled=false;});
 await board.getByRole('button',{name:'前移乙的监控卡片'}).click();
 await board.waitForFunction(()=>document.querySelector('.fusion-monitor-card').dataset.accountUid==='b'&&following(),null,{timeout:3000});
 assert.equal(await board.locator('[data-account-uid="b"] [aria-label="跟随当前任务"]').getAttribute('aria-pressed'),'true');
 await board.evaluate(()=>dashboard.dispose());
 await board.close();
 result.checks.push('reordering a monitor card preserves its current task without new data');
 await monitor.screenshot({path:path.join(record,'ui-evidence/synthetic-monitor-follow.png')});assert.deepEqual(result.errors,[]);result.passed=true;
}catch(e){result.error=e.stack;process.exitCode=1;}finally{if(browser)await browser.close();await new Promise(r=>server.close(r));fs.writeFileSync(path.join(record,'ui-follow-results.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));}})();

