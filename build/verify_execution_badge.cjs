'use strict';
// Real Chromium rendering with local fixtures; no platform requests or account changes.
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),assert=require('node:assert/strict');
const source=path.resolve(__dirname,'..'),runtime=process.env.XBT_RUNTIME_ROOT,record=process.env.XBT_QA_ROOT;
if(!runtime||!record)throw Error('Set XBT_RUNTIME_ROOT and XBT_QA_ROOT');
const {chromium}=require(path.join(runtime,'ocs-lab/resources/app/node_modules/playwright-core'));
const report={checks:[],errors:[]};
const run={running:true,paused:false,stopping:false,active_index:0,task_index:0,task_total:2,task_name:'视频甲',active_label:'合成课程'};
const queue=[{course_id:'1',clazz_id:'2',label:'合成课程',status:'running',mode:'task',current_chapter:'37'}];
const tree=[{id:'36',label:'1',name:'已完成章节',has_points:true,tasks:[{name:'之前的视频',type:'video',done:true}]},{id:'37',label:'2',name:'当前章节',has_points:true,state:'running',tasks:[{name:'视频甲',type:'video',done:false},{name:'测验乙',type:'workid',done:false}]}];
const taskData={current_chapter:'37',course:'合成课程',chapters:tree,tasks:tree.flatMap(c=>c.tasks.map((t,index)=>({...t,index,chapter_id:c.id})))};
const server=http.createServer((req,res)=>{
 const url=new URL(req.url,'http://localhost'),name=url.pathname==='/'?'index.html':url.pathname.slice(1);
 if(url.pathname.startsWith('/api/')){
  const value=url.pathname==='/api/queue'?{items:queue}:url.pathname.endsWith('/tasks')?taskData:url.pathname.endsWith('/chapters')?{chapters:tree,course:'合成课程',unfinish_count:2}:url.pathname==='/api/run'?run:{ok:true,logged_in:true,name:'合成用户',items:[],courses:[],categories:[]};
  res.setHeader('Content-Type','application/json');res.end(JSON.stringify(value));return;
 }
 const file=path.resolve(source,'src/star-panel',name),base=path.resolve(source,'src/star-panel');
 if(!file.startsWith(base+path.sep)||!fs.existsSync(file)){res.writeHead(404).end();return;}
 res.setHeader('Content-Type',name.endsWith('.js')?'text/javascript':name.endsWith('.css')?'text/css':'text/html');
 let body=fs.readFileSync(file);if(name==='app.js')body=body.toString()+'\nglobalThis.__qa={S,onEvent,refreshTasks};';res.end(body);
});
(async()=>{let browser;try{
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 browser=await chromium.launch({executablePath:path.join(runtime,'ocs-lab/resources/bin/chrome/chrome/chrome.exe'),headless:true,args:['--no-proxy-server']});
 const page=await browser.newPage({viewport:{width:1500,height:900}});page.on('pageerror',e=>report.errors.push(e.message));
 await page.addInitScript(()=>window.WebSocket=class{close(){}});await page.goto('http://127.0.0.1:'+server.address().port+'/#t=synthetic');await page.waitForFunction(()=>!!window.__qa);
 await page.evaluate(async({run,queue})=>{__qa.onEvent('snapshot',{session:{logged_in:true,name:'合成用户'},courses:[],queue,run});await __qa.refreshTasks();},{run,queue});
 const chapter=page.locator('tr.chap[data-cid="37"]'),task=page.locator('tr.kid[data-fusion-current-task="true"]');
 assert.match(await chapter.textContent(),/执行中/);assert.match(await task.textContent(),/视频甲.*执行中/);report.checks.push('reopen snapshot without historical task events shows current chapter and task');
 for(const state of ['paused','stopping']){
  await page.evaluate(({run,state})=>__qa.onEvent('run.state',{...run,[state]:true}),{run,state});
  assert.match(await task.textContent(),state==='paused'?/已暂停/:/正在停止/);
 }
 report.checks.push('pause and stopping replace running status');
 await page.evaluate(run=>__qa.onEvent('run.state',{...run,task_index:1,task_name:'测验乙'}),run);
 assert.match(await task.textContent(),/测验乙.*执行中/);assert.equal(await page.locator('tr.kid[data-status="running"]').count(),1);report.checks.push('same chapter next task updates from run snapshot alone');
 await page.evaluate(()=>__qa.onEvent('task.event',{queue_index:0,chapter_id:'37',index:1,name:'测验乙',status:'ok'}));
 assert.equal(await page.locator('tr.kid[data-status="running"]').count(),0);report.checks.push('completion event removes running badge');
 await page.evaluate(()=>__qa.onEvent('run.done',{}));assert.equal(await page.locator('#runState').innerText(),'空闲');
 await page.evaluate(async({run,queue})=>{__qa.S.live={};__qa.onEvent('snapshot',{session:{logged_in:true,name:'合成用户'},courses:[],queue,run});await __qa.refreshTasks();},{run,queue});
 for(const width of [980,1500]){await page.setViewportSize({width,height:900});await task.waitFor({state:'visible'});assert.match(await task.textContent(),/执行中/);const bounds=await task.evaluate(e=>({w:e.getBoundingClientRect().width,visible:getComputedStyle(e).visibility}));assert(bounds.w>0&&bounds.visible==='visible');}
 await page.locator('#taskColumn').screenshot({path:path.join(record,'synthetic-execution-badge.png')});
 report.checks.push('reconnect and two window widths retain visible execution status');
 const monitor=await browser.newPage();await monitor.setContent('<main id="host"></main>');monitor.on('pageerror',e=>report.errors.push(e.message));
 for(const name of ['scroll-follow.js','task-state.js'])await monitor.addScriptTag({path:path.join(source,'src/star-panel',name)});
 await monitor.addScriptTag({path:path.join(source,'src/fusion/star-monitor-ui.js')});
 await monitor.evaluate(async({run,queue,tree})=>{window.fixture={queue,run,tree,currentChapter:'37',queueIndex:0,live:[],mode:'task'};window.view=FusionStarMonitor.mount({host:document.getElementById('host'),uid:'synthetic',bridge:{getStarMonitor:async()=>structuredClone(fixture)},onError:e=>{throw e;}});await view.refresh();},{run,queue,tree});
 assert.match(await monitor.locator('[data-current-task="true"]').innerText(),/视频甲.*执行中/);
 await monitor.evaluate(async()=>{fixture.run.paused=true;await view.refresh();});assert.match(await monitor.locator('[data-current-task="true"]').innerText(),/已暂停/);
 report.checks.push('monitor uses same snapshot and pause state as control panel');
 for(const [verified,status,expected] of [[true,'skipped','已完成'],[true,'partial','未完成'],[false,'skipped','待确认']]){
  tree[1].state='done';tree[1].tasks=[{name:'视频甲',type:'video',done:true},{name:'测验乙',type:'workid',done:true,completion_verified:verified,status}];
  taskData.tasks=tree.flatMap(c=>c.tasks.map((t,index)=>({...t,index,chapter_id:c.id})));
  await page.reload();await page.waitForFunction(()=>!!window.__qa);
  await page.evaluate(async({run,queue})=>{__qa.onEvent('snapshot',{session:{logged_in:true,name:'合成用户'},courses:[],queue,run:{...run,running:false,task_index:-1}});await __qa.refreshTasks();},{run,queue});
  assert.match(await chapter.textContent(),new RegExp(expected));
  report.checks.push({scenario:'reopen without live events',verified,status,expected});
 }
 await monitor.evaluate(async()=>{fixture.progress={video:{active:true,beisu:2,auto_enabled:true,decision_reason:'non_job_video_allowed'}};await view.refresh();});
 assert.match(await monitor.locator('#host').innerText(),/本视频 2×.*非任务点视频允许倍速/);
 await monitor.evaluate(async()=>{fixture.progress.video={active:true,beisu:1,auto_enabled:true,decision_reason:'school_disallowed'};await view.refresh();});
 assert.match(await monitor.locator('#host').innerText(),/本视频 1×.*学校未开放倍速/);
 await monitor.screenshot({path:path.join(record,'synthetic-speed-reason.png')});
 report.checks.push('actual selected speed and platform fallback reason are rendered');
 assert.deepEqual(report.errors,[]);report.passed=true;
}catch(e){report.error=e.stack;process.exitCode=1;}finally{await browser?.close();await new Promise(r=>server.close(r));fs.writeFileSync(path.join(record,'execution-badge-ui.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));}})();
