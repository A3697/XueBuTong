'use strict';
// Actual monitor DOM; all data is synthetic and every external request is blocked.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const source=path.resolve(__dirname,'..'),runtime=process.env.XBT_RUNTIME_ROOT,qa=process.env.XBT_QA_ROOT;
if(!runtime||!qa)throw Error('Set XBT_RUNTIME_ROOT and XBT_QA_ROOT');
const {chromium}=require(path.join(runtime,'ocs-lab/resources/app/node_modules/playwright-core'));
const record=fs.mkdtempSync(path.join(qa,'monitor-request-order-'));
const report={passed:false,checks:[],pageErrors:[],externalRequests:[],record};
(async()=>{let browser;try{
 browser=await chromium.launch({executablePath:path.join(runtime,'ocs-lab/resources/bin/chrome/chrome/chrome.exe'),headless:true,args:['--no-proxy-server']});
 const page=await browser.newPage({viewport:{width:1100,height:760}});page.setDefaultTimeout(5000);
 page.on('pageerror',e=>report.pageErrors.push(e.message));
 await page.route('**/*',route=>{report.externalRequests.push(route.request().url());return route.abort();});
 await page.setContent('<html lang="zh-CN"><main id="host" style="padding:24px"></main></html>');
 await page.addStyleTag({path:path.join(source,'src/fusion/workspace-ui.css')});
 for(const name of ['scroll-follow.js','task-state.js'])await page.addScriptTag({path:path.join(source,'src/star-panel',name)});
 await page.addScriptTag({path:process.env.XBT_MONITOR_UI_FILE||path.join(source,'src/fusion/star-monitor-ui.js')});
 await page.evaluate(async()=>{
  const queue=['A','B'].map(name=>({course_id:name,clazz_id:name,mode:'task',name:'课程'+name}));
  globalThis.fixture={calls:[],actions:[],held:[],errors:[],revision:0,queue,
   snapshot(index=0,run={running:false,active_index:0}){return{uid:'synthetic',revision:++this.revision,queue:this.queue,queueIndex:index,course:'课程'+['A','B'][index],run,tree:[{id:'chapter'+index,name:'小节'+index,has_points:true,tasks:[{index:0,task_type:'video',name:'视频'+index,status:'pending'}]}],tasks:[],live:[],...this.override};}};
  const bridge={getStarMonitor(input){fixture.calls.push(input);if(fixture.hold){fixture.hold=false;return new Promise((resolve,reject)=>fixture.held.push({resolve,reject,input}));}return Promise.resolve(fixture.snapshot(input.queueIndex));},starTaskAction:async input=>{fixture.actions.push(input);return{accepted:true};}};
  globalThis.view=FusionStarMonitor.mount({host:document.querySelector('#host'),uid:'synthetic',bridge,onError:e=>fixture.errors.push(e.message)});
  const visit=document.createElement('button');visit.textContent='补空章节';visit.id='fixture-visit';visit.onclick=()=>view.visitEmpty().catch(e=>fixture.errors.push(e.message));document.querySelector('#host').append(visit);
  await view.refresh();
 });
 const select=page.getByRole('combobox',{name:'监控课程'});
 await page.evaluate(()=>{fixture.hold=true;globalThis.slow=view.refresh(true,0);});
 await select.selectOption('1');
 await page.waitForFunction(()=>document.querySelector('.fusion-task-summary').textContent.includes('课程B'));
 await page.evaluate(async()=>{fixture.held.shift().resolve(fixture.snapshot(0));await slow;});
 assert.equal(await select.inputValue(),'1','late course A response must not replace a newer selection B');
 assert.match(await page.locator('.fusion-task-summary').innerText(),/课程B/);
 report.checks.push('late A response cannot overwrite the newer manual selection B');

 await page.evaluate(()=>{fixture.hold=true;globalThis.slow=view.refresh(false);});
 await select.selectOption('0');
 await page.waitForFunction(()=>document.querySelector('.fusion-task-summary').textContent.includes('课程A'));
 await page.evaluate(async()=>{fixture.held.shift().resolve(fixture.snapshot(1));await slow;});
 assert.equal(await select.inputValue(),'0','late automatic B refresh must not replace a newer A selection');
 report.checks.push('late automatic poll preserves the newer manual selection A');

 await page.evaluate(()=>{fixture.hold=true;});
 await select.selectOption('1');
 await page.waitForFunction(()=>fixture.held.length===1);
 await page.locator('#fixture-visit').click();
 await page.waitForFunction(()=>fixture.errors.length>0);
 assert.match(await page.evaluate(()=>fixture.errors.at(-1)),/所选课程正在加载/);
 assert.equal(await page.evaluate(()=>fixture.actions.length),0,'a course-specific command must not act on old A while B is loading');
 await page.evaluate(()=>fixture.errors=[]);
 report.checks.push('course-specific visit is held with an explanation until the selected course is loaded');
 await page.evaluate(()=>view.refresh(false));
 assert.equal(await page.evaluate(()=>fixture.calls.at(-1).queueIndex),1,'poll during B loading must request the selected B, not the previously displayed A');
 assert.equal(await select.inputValue(),'1');
 await page.evaluate(()=>fixture.held.shift().resolve(fixture.snapshot(1)));
 report.checks.push('polling during a manual selection uses its pending course intent');
 await page.locator('#fixture-visit').click();
 await page.waitForFunction(()=>fixture.actions.length===1);
 assert.equal(await page.evaluate(()=>fixture.actions[0].queueIndex),1);
 assert.equal(await page.evaluate(()=>fixture.actions[0].action),'visitEmpty');
 report.checks.push('after selection loads the same visit command targets B exactly once');

 await page.evaluate(()=>{fixture.hold=true;globalThis.slow=view.refresh(true).catch(e=>fixture.errors.push(e.message));});
 await select.selectOption('1');
 await page.waitForFunction(()=>document.querySelector('.fusion-task-summary').textContent.includes('课程B'));
 await page.evaluate(async()=>{fixture.held.shift().reject(Error('obsolete failure'));await slow;});
 assert.deepEqual(await page.evaluate(()=>fixture.errors),[],'obsolete request errors must not surface after a newer success');
 assert.equal(await select.inputValue(),'1');
 report.checks.push('an obsolete request failure cannot replace a successful newer request or show a stale error');

 await page.evaluate(()=>{fixture.hold=true;globalThis.slow=view.refresh(true).catch(e=>fixture.errors.push(e.message));});
 await page.evaluate(async()=>{fixture.held.shift().reject(Error('current failure'));await slow;});
 assert.deepEqual(await page.evaluate(()=>fixture.errors),['current failure']);
 assert.equal(await select.inputValue(),'1');
 await page.evaluate(()=>view.refresh(true));
 assert.equal(await select.inputValue(),'1');
 report.checks.push('current failure stays visible while preserving the last snapshot, then can be retried');

 await page.evaluate(async()=>{
  fixture.override={currentChapter:'mixed',run:{running:true,active_index:0,task_index:0},live:[],tree:[{id:'mixed',name:'混合状态小节',has_points:true,tasks:[{index:0,task_type:'video',name:'正在执行的视频',status:'pending'},{index:1,task_type:'workid',name:'失败的章节测试',status:'failed'}]}]};
  await view.refresh(true,0);view.setOnlyFailed(true);
 });
 assert.equal(await page.locator('.fusion-task-chapter').count(),1,'failed-only keeps a chapter with a loaded failed child even without past events');
 assert.equal(await page.locator('.fusion-task-chapter').getAttribute('data-status'),'running');
 assert.equal(await page.locator('.fusion-task-child').count(),1);
 assert.match(await page.locator('.fusion-task-child').innerText(),/失败的章节测试.*失败/);
 report.checks.push('failed-only finds loaded failures without events while the parent remains running');

 for(const flag of ['paused','stopping']){
  await page.evaluate(async flag=>{
   view.setOnlyFailed(false);
   fixture.override.run={running:true,active_index:0,task_index:1,[flag]:true};
   fixture.override.tree[0].tasks=[{index:0,task_type:'video',name:'已完成旧视频',status:'pending',done:true},{index:1,task_type:'workid',name:'当前章节测试',status:'pending'}];
   fixture.override.live=[{chapter_id:'mixed',queue_index:0,index:0,status:'running'},{chapter_id:'mixed',queue_index:0,index:1,status:'running'}];
   await view.refresh(true,0);
  },flag);
  assert.equal(await page.locator('.fusion-task-chapter').getAttribute('data-status'),flag);
  assert.equal(await page.locator('.fusion-task-child').nth(0).getAttribute('data-status'),'done');
  assert.equal(await page.locator('.fusion-task-child').nth(1).getAttribute('data-status'),flag);
 }
 report.checks.push('missed old terminal events cannot keep the chapter running after the current task pauses or stops');

 await page.evaluate(async()=>{
  const chapter=id=>({id,name:'小节'+id,label:id,has_points:true,tasks:[0,1].map(index=>({index,task_type:'video',name:id+' 视频'+index,done:id==='7.1'}))});
  fixture.override={currentChapter:'8.1',tree:[chapter('7.1'),chapter('8.1')],live:[],
   run:{running:true,active_index:0,task_index:1,task_name:'7.1 视频1'}};
  await view.refresh(true,0);
 });
 const currentRow=page.locator('tr[data-current-task=true]'),title=page.locator('.fusion-task-run-info');
 assert.equal(await currentRow.count(),0);
 assert.equal(await page.locator('.fusion-task-chapter[data-current=true]').count(),0);
 assert.match(await title.innerText(),/切换任务/);
 await page.evaluate(async()=>{fixture.override.run.task_index=-1;await view.refresh();});
 assert.doesNotMatch(await title.innerText(),/7\.1 视频1/);
 await page.evaluate(()=>{fixture.override.run.task_index=1;});
 await page.evaluate(async()=>{fixture.override.run.task_name='8.1 视频1';await view.refresh();});
 assert.match(await currentRow.innerText(),/8\.1 视频1.*执行中/);
 assert.equal(await page.locator('.fusion-task-chapter').first().getAttribute('data-status'),'done');
 await page.evaluate(async()=>{
  fixture.override.run.task_name='7.1 视频1';
  fixture.override.live=[{chapter_id:'8.1',queue_index:0,index:0,status:'running',name:'8.1 视频0'}];
  await view.refresh();
 });
 assert.match(await title.innerText(),/8\.1 视频0/);
 assert.match(await currentRow.innerText(),/8\.1 视频0.*执行中/);
 assert.equal(await page.locator('.fusion-task-child[data-status=running]').count(),1);
 report.checks.push('chapter changes wait for matching run evidence and follow an earlier live event even with equal task counts');

 await page.evaluate(()=>{fixture.hold=true;globalThis.slow=view.refresh(true);});
 await page.evaluate(async()=>{view.dispose();fixture.held.shift().resolve(fixture.snapshot(0));await slow;});
 assert.equal(await page.locator('.fusion-star-tasks').count(),0);
 report.checks.push('disposing a monitor prevents late results from recreating or updating its UI');
 assert.deepEqual(report.pageErrors,[]);assert.deepEqual(report.externalRequests,[]);report.passed=true;
}catch(error){report.error=error.stack;process.exitCode=1;}finally{await browser?.close();fs.writeFileSync(path.join(record,'result.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report));}})();
