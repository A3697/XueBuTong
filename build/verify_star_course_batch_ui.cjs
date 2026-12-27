'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const source=path.resolve(__dirname,'..'),runtime=process.env.XBT_RUNTIME_ROOT,record=process.env.XBT_QA_ROOT;
const {chromium}=require(path.join(runtime,'ocs-lab/resources/app/node_modules/playwright-core'));
const report={passed:false,checks:[],errors:[]};
(async()=>{let browser;try{
 browser=await chromium.launch({executablePath:path.join(runtime,'ocs-lab/resources/bin/chrome/chrome/chrome.exe'),headless:true});
 const page=await browser.newPage({viewport:{width:1280,height:860}});await page.route('**/*',route=>route.abort());page.on('pageerror',e=>report.errors.push(e.message));
 await page.setContent('<body style="margin:20px"><main class="fusion-browser-list" id="host"></main></body>');
 for(const name of ['workspace-ui.css','application-ui.css','dialogs.css'])await page.addStyleTag({path:path.join(source,'src/fusion',name)});
 await page.evaluate(()=>{
  window.calls=[];window.testCommon=['共同课程甲','共同课程乙'];window.scanFailure=false;
  window.XingchanOCSFusion={model:{listBrowsers:()=>[{uid:'a',name:'测试账号甲'},{uid:'b',name:'测试账号乙'},{uid:'c',name:'未配置账号'},{uid:'d',name:'浏览器运行账号'}]}};
  const bridge={
   async beginStarCourseBatch(value){calls.push(['begin',value]);return {id:'fixture'};},
   async scanStarCourseBatch(value){calls.push(['scan',value]);if(scanFailure&&value.uid==='b')throw Error("Error invoking remote method 'internal:scan': Error: 模拟登录失败");return {common:testCommon};},
   async applyStarCourseBatch(value){calls.push(['apply',value]);return value.uid==='a'
    ?{added:1,completed:1,existing:0,unknown:[],failed:[],started:true,runStatus:'queued'}
    :{added:1,completed:0,existing:0,unknown:['共同课程乙'],failed:[],started:false,runStatus:'idle',issue:'未确认启动，请打开控制面板检查。'};},
   async openHtml(value){calls.push(['panel',value]);},
   async closeStarCourseBatch(value){calls.push(['close',value]);return {closed:true};}
  };
  window.FusionWorkspace={state:{bridge,prefs:{},native:{f:{from:uid=>uid==='d'?{status:'launched'}:null}}},canStartStar:uid=>uid!=='c',isStarActive:()=>false,flushCredentials:async()=>{},notify(){},notifyError(){}};
 });
 for(const name of ['star-course-batch-ui.js','launch-plans-ui.js'])await page.addScriptTag({path:path.join(source,'src/fusion',name)});
 await page.evaluate(()=>FusionLaunchPlans.mount(document.querySelector('#host')));
 const entry=page.getByRole('button',{name:'批量添加课程',exact:true});
 const left=await entry.boundingBox(),right=await page.getByRole('button',{name:'启动浏览器',exact:true}).boundingBox();assert(left.x+left.width<=right.x);
 await entry.click();assert(await page.getByRole('button',{name:'扫描共有课程'}).isDisabled());
 assert(await page.getByRole('checkbox',{name:'未配置账号',exact:true}).isDisabled());assert(await page.getByRole('checkbox',{name:'浏览器运行账号',exact:true}).isDisabled());
 report.checks.push('entry sits left of one-click launch; unsupported and busy-browser accounts cannot be selected');
 await page.getByRole('button',{name:'全选',exact:true}).click();await page.getByRole('button',{name:'扫描共有课程'}).click();
 await page.getByRole('checkbox',{name:'共同课程甲',exact:true}).waitFor();
 assert.equal((await page.evaluate(()=>calls.filter(c=>c[0]==='apply'))).length,0);
 assert(await page.getByRole('button',{name:'添加并开始刷课'}).isDisabled());
 for(const theme of ['light','dark']){
  await page.evaluate(value=>document.body.setAttribute('arco-theme',value),theme);
  await page.screenshot({path:path.join(record,'batch-courses-'+theme+'.png')});
 }
 await page.getByRole('button',{name:'全选',exact:true}).click();await page.getByRole('button',{name:'添加并开始刷课'}).click();
 await page.getByRole('button',{name:'完成',exact:true}).waitFor();
 assert.match(await page.locator('.fusion-batch-list').innerText(),/新增 1 门.*跳过已完成 1 门/s);
 assert.match(await page.locator('.fusion-batch-list').innerText(),/进度未确认，未添加：共同课程乙/);
 assert.match(await page.locator('.fusion-batch-result').first().innerText(),/原任务继续运行，本轮结束后自动接续新增课程/);
 assert.match(await page.locator('.fusion-batch-result').last().innerText(),/新增 1 门.*当前未运行.*未确认启动/s);
 await page.getByRole('button',{name:'测试账号乙 · 打开控制面板'}).click();
 assert.deepEqual(await page.evaluate(()=>calls.filter(c=>c[0]==='panel')),[['panel',{uid:'b'}]]);
 await page.screenshot({path:path.join(record,'batch-courses-results.png')});
 report.checks.push('running and interrupted states show counts and the correct account control-panel action');
 assert.deepEqual(await page.evaluate(()=>calls.filter(c=>c[0]==='apply').map(c=>c[1].names)),[['共同课程甲','共同课程乙'],['共同课程甲','共同课程乙']]);
 await page.getByRole('button',{name:'完成',exact:true}).click();assert.equal(await page.getByRole('dialog').count(),0);
 report.checks.push('account selection, names-only phase, confirmation, per-account results and focus cleanup work');
 await page.evaluate(()=>{scanFailure=true;calls=[];});await entry.click();await page.getByRole('button',{name:'全选',exact:true}).click();await page.getByRole('button',{name:'扫描共有课程'}).click();
 await page.getByText(/以下账号扫描失败/).waitFor();assert.equal(await page.getByRole('button',{name:'添加并开始刷课'}).count(),0);
 assert.match(await page.locator('.fusion-batch-status').innerText(),/模拟登录失败/);
 assert.doesNotMatch(await page.locator('.fusion-batch-status').innerText(),/Error|remote method|internal:scan/);
 await page.getByRole('button',{name:'取消',exact:true}).click();assert((await page.evaluate(()=>calls)).some(c=>c[0]==='close'));
 report.checks.push('partial account scan failure cannot silently shrink the intersection; cancel closes the session');
 await page.evaluate(()=>{scanFailure=false;testCommon=[];});await entry.click();await page.getByRole('checkbox',{name:'测试账号甲',exact:true}).check();await page.getByRole('button',{name:'扫描共有课程'}).click();
 await page.getByText(/这些账号没有名称相同的课程/).waitFor();assert(await page.getByRole('button',{name:'添加并开始刷课'}).isDisabled());
 await page.getByRole('button',{name:'上一步'}).click();await page.getByRole('checkbox',{name:'测试账号甲',exact:true}).waitFor();
 await page.keyboard.press('Escape');await page.getByRole('dialog').waitFor({state:'detached'});
 for(const width of [720,980,1440]){await page.setViewportSize({width,height:820});assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));}
 report.checks.push('empty intersection, back, Escape and narrow-window layout work');
 assert.deepEqual(report.errors,[]);report.passed=true;
}finally{await browser?.close();fs.writeFileSync(path.join(record,'batch-courses-ui.json'),JSON.stringify(report,null,2)+'\n');}console.log(JSON.stringify(report));})().catch(error=>{console.error(error);process.exitCode=1;});
