'use strict';
// Serve the complete real panel against a synthetic loopback backend. Tests
// never start an installed account or send requests to a remote service.
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),assert=require('node:assert/strict');
const source=path.resolve(process.env.XBT_SOURCE_ROOT||path.join(__dirname,'..'));
const runtime=process.env.XBT_RUNTIME_ROOT,qa=process.env.XBT_QA_ROOT;
if(!runtime||!qa)throw Error('Set XBT_RUNTIME_ROOT and XBT_QA_ROOT');
const record=fs.mkdtempSync(path.join(qa,'chapter-status-ui-'));
const {chromium}=require(path.join(runtime,'ocs-lab/resources/app/node_modules/playwright-core'));
const result={passed:false,checks:[],errors:[],externalRequests:[],synthetic:true,source,record};
const course={course_id:'fixture-course',clazz_id:'fixture-class',name:'状态一致性合成课程'};
const queue=[{course,...course,label:course.name,status:'running',mode:'task',task_count:2,current_chapter:'chapter-21-1'}];
const server=http.createServer(async(req,res)=>{
 const url=new URL(req.url,'http://127.0.0.1');
 if(url.pathname.startsWith('/api/')){
  let value={items:[],courses:[],tasks:[],chapters:[],categories:[],settings:{},ok:true};
  if(url.pathname==='/api/queue')value={items:queue};
  if(url.pathname==='/api/run')value={running:false,paused:false,stopping:false,active_index:0,task_index:0};
  if(url.pathname.includes('/session'))value={logged_in:true,name:'合成用户'};
  res.setHeader('Content-Type','application/json; charset=utf-8');res.end(JSON.stringify(value));return;
 }
 const name=url.pathname==='/'?'index.html':url.pathname.slice(1),file=path.resolve(source,'src/star-panel',name);
 if(!file.startsWith(path.join(source,'src/star-panel')+path.sep)||!fs.existsSync(file)){res.writeHead(404).end();return;}
 res.setHeader('Content-Type',name.endsWith('.js')?'text/javascript; charset=utf-8':name.endsWith('.css')?'text/css':'text/html; charset=utf-8');
 let body=fs.readFileSync(file);if(name==='app.js')body=body.toString()+'\nglobalThis.__qa={S,onEvent,renderTasks,renderRun};';res.end(body);
});
const cases=[
 {name:'video running does not make its subsection failed',run:{running:true},tasks:['running','failed'],expected:'执行中',children:['执行中','失败'],failureHint:true},
 {name:'pause dominates a sibling quiz failure',run:{running:true,paused:true},tasks:['running','failed'],expected:'已暂停',children:['已暂停','失败'],failureHint:true},
 {name:'stop in progress dominates a sibling quiz failure',run:{running:true,stopping:true},tasks:['running','failed'],expected:'正在停止',children:['正在停止','失败'],failureHint:true},
 {name:'terminal failure is retained after runner stops',run:{running:false},tasks:['done','failed'],expected:'失败',children:['已完成','失败']},
 {name:'retry changes failed task to active without completing it',run:{running:true,task_index:1},tasks:['done','running'],expected:'执行中',children:['已完成','执行中']},
 {name:'all confirmed tasks reconcile stale failed chapter',run:{running:false},tasks:['done','done'],expected:'已完成',children:['已完成','已完成']},
 {name:'an old running event is not active after stop',run:{running:false},tasks:['running','failed'],expected:'失败',children:['未完成','失败']},
 {name:'failure-only filter retains ongoing chapter status and failed child',run:{running:true},tasks:['running','failed'],onlyFailed:true,expected:'执行中',children:['失败'],failureHint:true},
 {name:'pending tasks with no execution stay incomplete',run:{running:false},tasks:['pending','pending'],expected:'待完成 2',children:['未完成','未完成']},
 {name:'unconfirmed quiz completion never becomes complete',run:{running:false},tasks:['done','unverified'],expected:'待确认',children:['已完成','待确认']},
 {name:'manual task remains incomplete beside completed video',run:{running:false},tasks:['done','manual'],expected:'待完成 1',children:['已完成','待人工']},
 {name:'blocked event immediately pauses chapter and child badges',run:{running:true},tasks:['running','pending'],expected:'已暂停',children:['已暂停','未完成'],event:{type:'run.blocked',payload:{message:'合成平台暂停'}}},
 {name:'chapter task failure keeps the actionable event reason',run:{running:false},tasks:['done','pending'],expected:'失败',children:['已完成','失败'],event:{type:'task.event',payload:{queue_index:0,chapter_id:'chapter-21-1',index:1,status:'failed',message:'合成题目结构不完整，请检查页面'}},failureMessage:'合成题目结构不完整，请检查页面'},
 {name:'missed terminal event cannot hide the current task pause',run:{running:true},tasks:['pending','pending'],expected:'已暂停',children:['已完成','已暂停'],missedTerminalPhase:'paused'},
 {name:'missed terminal event cannot hide the current task stopping state',run:{running:true},tasks:['pending','pending'],expected:'正在停止',children:['已完成','正在停止'],missedTerminalPhase:'stopping'},
];
(async()=>{let browser;try{
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 browser=await chromium.launch({executablePath:path.join(runtime,'ocs-lab/resources/bin/chrome/chrome/chrome.exe'),headless:true,args:['--no-proxy-server']});
 const page=await browser.newPage({viewport:{width:1450,height:1100}});page.setDefaultTimeout(7000);
 page.on('pageerror',error=>result.errors.push(error.message));
 await page.route('**/*',route=>{const address=new URL(route.request().url());if(address.hostname!=='127.0.0.1'){result.externalRequests.push(route.request().url());return route.abort();}return route.continue();});
 await page.addInitScript(()=>globalThis.WebSocket=class{close(){}});
 await page.goto('http://127.0.0.1:'+server.address().port+'/#t=fixture');await page.waitForFunction(()=>!!globalThis.__qa);await page.waitForTimeout(200);
 await page.locator('#btnTheme').selectOption('dark');
 const selected=process.env.XBT_UI_CASE?cases.filter(item=>item.name.includes(process.env.XBT_UI_CASE)):cases;
 assert(selected.length,'Requested UI case must exist');
 for(const scenario of selected){
  await page.evaluate(({scenario,queue,course})=>{
   const {S,renderTasks,renderRun}=globalThis.__qa;
   S.queue=queue;S.taskIndex=0;S.taskRowsOwner=0;S.taskCourse=course.name;S.treeCourse=course.name;S.taskChapter='chapter-21-1';S.taskPinned=true;
   S.run={running:false,paused:false,stopping:false,active_index:0,task_index:0,...scenario.run};S.live={};S.tasks=[];S.taskRows={};
   S.tree=[{id:S.taskChapter,label:'21.1',name:'先秦君子对理想的追求',state:'failed',has_points:true,catalog_state:'pending',catalog_unfinished:2,
    tasks:scenario.tasks.map((status,index)=>({index,name:index?'先秦君子对理想的追求':'TS007A1-43A43.mp4',task_type:index?'workid':'video',status,completion_verified:status==='done'}))}];
   S.expanded={[S.taskChapter]:true};S.onlyFailed=!!scenario.onlyFailed;renderRun();renderTasks();
   if(scenario.event)globalThis.__qa.onEvent(scenario.event.type,scenario.event.payload);
   if(scenario.missedTerminalPhase){
    const event=index=>({queue_index:0,chapter_id:S.taskChapter,index,status:'running'});
    globalThis.__qa.onEvent('task.event',event(0));
    // A refreshed task snapshot confirms task 0, but its terminal event was
    // missed. Both old and current running events remain in the event cache.
    Object.assign(S.tree[0].tasks[0],{status:'done',finished:true,completion_verified:true});
    globalThis.__qa.onEvent('task.event',event(1));
    S.runSig=[S.run.active_index,S.run.task_total,S.run.active_label,S.taskIndex].join('|');
    globalThis.__qa.onEvent('run.state',{...S.run,task_index:1,[scenario.missedTerminalPhase]:true});
   }
  },{scenario,queue,course});
  const row=page.locator('tr.chap[data-cid="chapter-21-1"]');
  assert.equal(await row.locator('td').last().locator('.pill').first().innerText(),scenario.expected,scenario.name);
  // Completion folds the finished subsection. Its normal expand action must
  // still reveal both child results for inspection.
  if(!await page.locator('tr.kid').count())await row.click();
  assert.deepEqual(await page.locator('tr.kid td:last-child .pill').allTextContents(),scenario.children,scenario.name+' children');
  if(scenario.failureHint)assert.match(await row.innerText(),/含 1 项失败/,scenario.name+' exposes sibling failure');
  if(scenario.failureMessage)assert.equal(await page.locator('tr.kid[data-status="failed"]').getAttribute('title'),scenario.failureMessage);
  result.checks.push(scenario.name);
  if(result.checks.length===1||scenario.onlyFailed)await page.screenshot({path:path.join(record,scenario.onlyFailed?'failed-filter.png':'running-with-failed-quiz.png')});
 }
 assert.deepEqual(result.errors,[]);assert.deepEqual(result.externalRequests,[]);result.passed=true;
}catch(error){result.error=error.stack;process.exitCode=1;}finally{
 await browser?.close();await new Promise(resolve=>server.close(resolve));fs.writeFileSync(path.join(record,'result.json'),JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify(result));
}})();
