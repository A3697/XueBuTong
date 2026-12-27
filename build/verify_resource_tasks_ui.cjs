'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const source=path.resolve(__dirname,'..'),runtime=process.env.XBT_RUNTIME_ROOT,qa=process.env.XBT_QA_ROOT;
if(!runtime||!qa)throw Error('Set XBT_RUNTIME_ROOT and XBT_QA_ROOT');
const {chromium}=require(path.join(runtime,'ocs-lab/resources/app/node_modules/playwright-core'));
const report={passed:false,checks:[],pageErrors:[]};
(async()=>{let browser;try{
 browser=await chromium.launch({executablePath:path.join(runtime,'ocs-lab/resources/bin/chrome/chrome/chrome.exe'),headless:true,args:['--no-proxy-server']});
 const page=await browser.newPage({viewport:{width:1050,height:700}});page.on('pageerror',e=>report.pageErrors.push(e.message));await page.route('**/*',r=>r.abort());
 await page.setContent('<main id="host" style="padding:20px"></main>');
 await page.addStyleTag({path:path.join(source,'src/fusion/workspace-ui.css')});
 for(const name of ['scroll-follow.js','task-state.js'])await page.addScriptTag({path:path.join(source,'src/star-panel',name)});
 await page.addScriptTag({path:path.join(source,'src/fusion/star-monitor-ui.js')});
 await page.evaluate(()=>{
  window.snapshot={revision:1,queue:[{name:'资料与视频回归样本',mode:'task'}],queueIndex:0,currentChapter:'c',course:'资料与视频回归样本',run:{running:true,active_index:0,task_index:1},
   tree:[{id:'c',name:'含图片与附件的章节',label:'1.1',has_points:true,jobcount:1,tasks:[
    {index:0,name:'示意图片',type:'image_resource',done:true,status:'server_done'},
    {index:1,name:'视频样本',type:'video',done:false},
    {index:2,name:'下载资料.zip',type:'attachment_resource',done:true}]}],
   progress:{queue:{task_total:1,task_done:0,task_percent:0,task_counts_complete:true}}};
  window.view=FusionStarMonitor.mount({host:document.querySelector('#host'),uid:'fixture',bridge:{getStarMonitor:async()=>snapshot}});
 });
 await page.evaluate(()=>view.refresh(true));
 await page.waitForFunction(()=>document.querySelectorAll('tbody tr').length===4);
 assert.equal(await page.getByText('无需处理',{exact:true}).count(),2);
 assert.equal(await page.getByText('图片资料',{exact:true}).count(),1);
 assert.equal(await page.getByText('下载附件',{exact:true}).count(),1);
 assert.equal(await page.getByText('失败',{exact:true}).count(),0);
 assert.equal(await page.locator('tbody tr[data-status="running"]').count(),2);
 report.checks.push('ordinary resources have neutral badges and the actual media remains running');
 assert.match(await page.locator('[data-progress-kind="queue"]').getAttribute('aria-valuetext'),/0 \/ 1/);
 report.checks.push('resource rows do not inflate task progress');
 await page.screenshot({path:path.join(qa,'resource-monitor.png')});
 await page.evaluate(async()=>{snapshot.run.running=false;snapshot.tree[0].tasks[0]={index:0,name:'需完成的图片任务',type:'image',status:'manual'};snapshot.revision++;await view.refresh(true);});
 assert.equal(await page.getByText('图片任务',{exact:true}).count(),1);
 assert.equal(await page.getByText('待人工',{exact:true}).count(),2);
 report.checks.push('explicitly required image remains manual and keeps the chapter unfinished');
 assert.deepEqual(report.pageErrors,[]);report.passed=true;
}finally{await browser?.close();fs.writeFileSync(path.join(qa,'resource-ui-verification.json'),JSON.stringify(report,null,2)+'\n');}console.log(JSON.stringify(report));})().catch(error=>{console.error(error);process.exitCode=1;});
