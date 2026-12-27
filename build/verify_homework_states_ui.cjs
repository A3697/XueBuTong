'use strict';
// Actual panel UI with an isolated HTTP fixture. No login, platform requests or submissions.
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),assert=require('node:assert/strict');
const source=path.resolve(__dirname,'..'),runtime=process.env.XBT_RUNTIME_ROOT,record=process.env.XBT_QA_ROOT;
if(!runtime||!record)throw Error('Set XBT_RUNTIME_ROOT and XBT_QA_ROOT');
const {chromium}=require(path.join(runtime,'ocs-lab/resources/app/node_modules/playwright-core'));
const item=(suffix='A',extra={})=>({course_id:'course-'+suffix,clazz_id:'class-'+suffix,name:'合成课程 '+suffix,label:'合成课程 '+suffix,mode:'homework',status:'ready',error:'',task_count:0,todo_chapters:[],...extra});
const tasks=(prefix,count=2)=>Array.from({length:count},(_,i)=>({index:i,name:prefix+'作业 '+(i+1),task_type:'homework',status:i===0?'done':'pending',finished:i===0,completion_verified:i===0}));
let queue=[],response={tasks:[]},homeworks={tasks:[]},httpStatus=200,homeworkStatus=200,releaseTask=null,holdNext=false,heldCount=0,reloadOutcome='ready';
const result={checks:[],errors:[],network:[],synthetic:true};
const server=http.createServer(async(req,res)=>{
 const url=new URL(req.url,'http://localhost');
 res.setHeader('Content-Type','application/json; charset=utf-8');
 const send=(value,status=200)=>{res.writeHead(status);res.end(JSON.stringify(value));};
 if(url.pathname.startsWith('/api/')){
  if(/\/queue\/0\/reload$/.test(url.pathname)){
   queue[0]={...queue[0],status:'loading',error:''};response={tasks:[]};
   setTimeout(()=>{queue[0]={...queue[0],status:reloadOutcome,error:reloadOutcome==='failed'?'HomeworkListError: 作业读取仍在等待安全验证；完成验证后刷新。':''};response={tasks:reloadOutcome==='ready'?tasks('恢复后',3):[]};},180);
   send({ok:true});return;
  }
  if(url.pathname==='/api/queue'){send({items:queue});return;}
  const selected=/\/queue\/(\d+)\/tasks$/.exec(url.pathname);
  if(selected){
   const index=Number(selected[1]),payload=typeof response==='function'?response(index):response;
   if(holdNext){holdNext=false;heldCount++;await new Promise(resolve=>releaseTask=resolve);}
   send({course:queue[index]?.name||'',chapters:[],...payload},httpStatus);return;
  }
  if(/\/queue\/\d+\/homeworks$/.test(url.pathname)){send(homeworks,homeworkStatus);return;}
  if(url.pathname.endsWith('/chapters')){send({course:'合成课程',chapters:[{id:'chapter',label:'1',name:'合成章节',state:'done',tasks:[],has_points:false}],unfinish_count:0});return;}
  if(url.pathname.includes('/session')){send({logged_in:false});return;}
  send({ok:true,items:[],courses:[],chapters:[],categories:[],settings:{}});return;
 }
 const name=url.pathname==='/'?'index.html':url.pathname.slice(1),file=path.resolve(source,'src/star-panel',name);
 if(!file.startsWith(path.join(source,'src/star-panel')+path.sep)||!fs.existsSync(file)){res.writeHead(404).end();return;}
 res.setHeader('Content-Type',name.endsWith('.js')?'text/javascript; charset=utf-8':name.endsWith('.css')?'text/css':'text/html; charset=utf-8');
 let body=fs.readFileSync(file);if(name==='app.js')body=body.toString()+'\nglobalThis.__qa={S,refreshQueue,refreshTasks,renderTasks,queueReload,renderSession};';res.end(body);
});
(async()=>{let browser;try{
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 browser=await chromium.launch({executablePath:path.join(runtime,'ocs-lab/resources/bin/chrome/chrome/chrome.exe'),headless:true});
 const page=await browser.newPage({viewport:{width:1450,height:950}});page.setDefaultTimeout(7000);page.on('pageerror',error=>result.errors.push(error.message));
 await page.route('**/*',route=>{const url=new URL(route.request().url());if(url.hostname!=='127.0.0.1'){result.network.push(url.origin);return route.abort();}return route.continue();});
 await page.addInitScript(()=>window.WebSocket=class{close(){}});
 await page.goto('http://127.0.0.1:'+server.address().port+'/#t=fixture');await page.waitForFunction(()=>!!window.__qa);await page.waitForTimeout(150);
 await page.evaluate(()=>{__qa.S.sessionKnown=true;__qa.S.session={logged_in:true,name:'合成用户'};__qa.renderSession();});
 const text=()=>page.locator('#taskBody').innerText();
 async function refresh(){await page.evaluate(async()=>{await __qa.refreshQueue();__qa.S.taskIndex=0;__qa.S.taskPinned=true;await __qa.refreshTasks();});}
 async function notEmpty(state,match){assert.equal(await page.locator('.homework-unavailable').getAttribute('data-load-state'),state);const value=await text();assert.match(value,match);assert(!/已完成\s*0\/0|没有待执行的作业|暂无作业/.test(value));}
 const check=name=>result.checks.push(name);

 const card=page.locator('#queueList .row[data-i="0"] .sub');
 for(const [state,status,expected] of [
   [undefined,'pending',/作业列表尚未读取/],['waiting','loading',/当前队列结束后读取作业/],
   ['loading','loading',/正在读取作业/],['empty','done',/没有待执行的作业/],
   [undefined,'done',/没有待执行的作业/],['failed','failed',/读取失败/],
   ['stopped','stopped',/读取已停止/],['ready','ready',/2 份作业/]
 ]){
   const count=state==='ready'?2:0;
   queue=[item('A',{status,homework_state:state,task_count:count})];response={tasks:tasks('卡片',count)};
   await refresh();assert.match(await card.innerText(),expected);
   check('homework card '+(state||'legacy')+' / '+status);
 }

 queue=[item('A',{status:'pending'})];response={tasks:[]};await refresh();await notEmpty('idle',/尚未加载/);check('empty pending response stays unknown');
 queue[0].status='loading';await refresh();await notEmpty('loading',/正在加载/);check('loading never appears as an empty successful list');
 queue[0]={...queue[0],status:'failed',error:'HomeworkListError: 作业读取仍在等待安全验证；两分钟内暂停重复请求，完成验证或重新登录后可刷新。'};await refresh();await notEmpty('verification',/等待验证[\s\S]*两分钟内暂停重复请求/);check('HTTP 200 empty tasks with failed verification queue retains exact failure reason');
 await page.locator('#onlyFailed').check();await notEmpty('verification',/安全验证/);check('only-failed filtering keeps unknown homework state');await page.locator('#onlyFailed').uncheck();
 await page.screenshot({path:path.join(record,'homework-verification.png')});
 queue[0].error='网络失败 <img src=x onerror="globalThis.__injected=true">';await refresh();await notEmpty('failed',/网络失败 <img/);assert.equal(await page.locator('.homework-unavailable img').count(),0);check('ordinary catalogue failure is shown as text and safely escaped');
 queue=[item()];httpStatus=503;response={detail:'合成目录服务不可用'};await refresh();await notEmpty('failed',/合成目录服务不可用/);check('HTTP failure does not produce a success count');
 httpStatus=200;response={};await refresh();await notEmpty('failed',/未成功加载/);check('malformed success response does not establish an empty list');
 response={tasks:[]};await refresh();assert.match(await text(),/已完成 0\/0[\s\S]*没有待执行的作业/);assert.equal(await page.locator('.homework-unavailable').count(),0);check('verified ready empty queue renders its real empty state');
 assert.match(await card.innerText(),/没有待执行的作业/);check('a confirmed empty legacy detail also updates its ready card');
 response={tasks:tasks('正常')};await refresh();assert.equal(await page.locator('.homework-row').count(),2);assert.match(await text(),/已完成 1\/2/);check('loaded homework progress and rows remain visible');
 assert.match(await card.innerText(),/2 份作业/);check('the legacy card follows a newly loaded list when the queue snapshot still says zero');
 queue[0].status='failed';queue[0].error='合成执行失败';response={tasks:[{index:0,name:'执行失败作业',task_type:'homework',status:'failed'}]};await refresh();assert.equal(await page.locator('.homework-row[data-status="failed"]').count(),1);check('a task execution failure with known rows remains visible as a failed task');

 reloadOutcome='failed';await page.locator('#queueList .row').first().hover();await page.locator('.act-reload').first().click();
 await page.waitForFunction(()=>__qa.S.homeworkLoad.state==='loading');await notEmpty('loading',/正在加载/);
 await page.waitForFunction(()=>!__qa.S.status.busy);await notEmpty('verification',/安全验证/);check('failed reload updates details after leaving the loading state');
 reloadOutcome='ready';await page.locator('.act-reload').first().click();await page.waitForFunction(()=>!__qa.S.status.busy);assert.equal(await page.locator('.homework-row').count(),3);assert.match(await text(),/恢复后作业/);check('successful retry replaces the previous verification state with loaded work');
 await page.screenshot({path:path.join(record,'homework-recovered.png')});

 queue=[item('A',{mode:'both'})];response={tasks:[]};homeworks={tasks:[]};await refresh();await notEmpty('idle',/执行到作业阶段后显示/);check('combined mode before the homework stage is unknown, not zero work');
 await page.locator('#onlyFailed').check();await notEmpty('idle',/尚未加载/);check('combined-mode only-failed filter does not hide an unknown homework section');
 homeworkStatus=503;homeworks={detail:'合成作业端点不可用'};await refresh();await notEmpty('failed',/合成作业端点不可用/);check('combined-mode homework endpoint failures remain visible under filtering');
 await page.locator('#onlyFailed').uncheck();homeworkStatus=200;homeworks={tasks:tasks('混合')};await refresh();assert.equal(await page.locator('.homework-row').count(),2);check('combined-mode successful homework response recovers the list');
 queue[0].status='done';homeworks={tasks:[]};await refresh();assert.match(await text(),/已完成 0\/0/);check('finished combined queue can display a known empty homework section');

 queue=[item('A'),item('B')];response=index=>({tasks:tasks(index===0?'当前 A ':'当前 B ',1)});await refresh();
 holdNext=true;response=index=>({tasks:tasks(index===0?'过期 A ':'当前 B ',1)});const before=heldCount;
 await page.evaluate(()=>{void __qa.refreshTasks();});await page.waitForFunction(()=>__qa.S.taskIndex===0);
 while(heldCount===before)await new Promise(resolve=>setTimeout(resolve,20));
 await page.locator('#queueList .row[data-i="1"] .body').click();await notEmpty('loading',/正在加载/);assert(!/当前 A|过期 A/.test(await text()));
 releaseTask();releaseTask=null;await page.waitForFunction(()=>document.querySelector('#taskBody').textContent.includes('当前 B'));
 assert(!/过期 A/.test(await text()));check('switching to another course clears old rows immediately and discards the late response');

 await page.locator('#queueList .row[data-i="0"] .body').click();await page.waitForFunction(()=>__qa.S.homeworkLoad.state==='ready');
 response=index=>({tasks:tasks(index===0?'过期 ABA ':'当前 B ',1)});holdNext=true;const abaBefore=heldCount;
 await page.evaluate(()=>{globalThis.__seen=[];globalThis.__observer=new MutationObserver(()=>__seen.push(document.querySelector('#taskBody').textContent));__observer.observe(document.querySelector('#taskBody'),{childList:true,subtree:true,characterData:true});void __qa.refreshTasks();});
 while(heldCount===abaBefore)await new Promise(resolve=>setTimeout(resolve,20));
 await page.locator('#queueList .row[data-i="1"] .body').click();await page.locator('#queueList .row[data-i="0"] .body').click();
 response=index=>({tasks:tasks(index===0?'新 A ':'当前 B ',1)});releaseTask();releaseTask=null;
 await page.waitForFunction(()=>document.querySelector('#taskBody').textContent.includes('新 A '));
 assert(!(await page.evaluate(()=>__seen)).some(value=>value.includes('过期 ABA')));await page.evaluate(()=>__observer.disconnect());check('A to B to A rejects the original A response by view revision');
 await page.screenshot({path:path.join(record,'homework-switch-current.png')});
 assert.deepEqual(result.errors,[]);assert.deepEqual(result.network,[]);result.passed=true;
}catch(error){result.error=error.stack;process.exitCode=1;}finally{releaseTask?.();await browser?.close();await new Promise(resolve=>server.close(resolve));fs.writeFileSync(path.join(record,'homework-states-ui.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));}})();
