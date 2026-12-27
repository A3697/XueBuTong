'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const source=path.resolve(__dirname,'..'),runtime=process.env.XBT_RUNTIME_ROOT,record=process.env.XBT_QA_ROOT;
const {chromium}=require(path.join(runtime,'ocs-lab/resources/app/node_modules/playwright-core'));
const report={passed:false,checks:[],errors:[]};
(async()=>{let browser;try{
 browser=await chromium.launch({executablePath:path.join(runtime,'ocs-lab/resources/bin/chrome/chrome/chrome.exe'),headless:true});
 const page=await browser.newPage();await page.route('**/*',route=>route.abort());page.on('pageerror',error=>report.errors.push(error.message));
 await page.setContent('<main id="host"></main>');
 for(const name of ['scroll-follow.js','task-state.js'])await page.addScriptTag({path:path.join(source,'src/star-panel',name)});
 await page.addScriptTag({path:path.join(source,'src/fusion/star-monitor-ui.js')});
 await page.evaluate(async()=>{
  window.snapshot={revision:1,queue:[{name:'已移除课程',pending_removal:true},{name:'当前课程',mode:'task'}],queueIndex:1,run:{running:true,active_index:1},tree:[],tasks:[]};
  window.view=FusionStarMonitor.mount({host:document.querySelector('#host'),uid:'fixture',bridge:{getStarMonitor:async()=>snapshot}});
  await view.refresh(true);
 });
 const select=page.getByRole('combobox',{name:'监控课程'});
 assert.equal(await select.locator('option').count(),1);assert.equal(await select.inputValue(),'1');
 assert.match(await select.locator('option').textContent(),/当前课程/);
 report.checks.push('removed courses are absent while the active course keeps its backend index');
 await page.evaluate(async()=>{snapshot={revision:2,queue:[{name:'已移除课程',pending_removal:true}],queueIndex:-1,run:{running:false,active_index:-1},tree:[],tasks:[]};await view.refresh(true);});
 assert(await select.isHidden());assert.equal(await select.locator('option').count(),0);
 assert.match(await page.locator('.fusion-task-empty').textContent(),/队列为空/);
 report.checks.push('all-removed queue shows empty state without a blank dropdown');
 assert.deepEqual(report.errors,[]);report.passed=true;
}finally{await browser?.close();fs.writeFileSync(path.join(record,'queue-removed-monitor-ui.json'),JSON.stringify(report,null,2)+'\n');}console.log(JSON.stringify(report));})().catch(error=>{console.error(error);process.exitCode=1;});
