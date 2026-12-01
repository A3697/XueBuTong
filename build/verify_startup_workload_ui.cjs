'use strict';
// Actual panel, synthetic local server. Count real completion requests and UI
// states; never start an account or call a learning platform.
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),assert=require('node:assert/strict');
const source=path.resolve(__dirname,'..'),runtime=process.env.XBT_RUNTIME_ROOT,qa=process.env.XBT_QA_ROOT;
if(!runtime||!qa)throw Error('Set XBT_RUNTIME_ROOT and XBT_QA_ROOT');
const record=fs.mkdtempSync(path.join(qa,'startup-workload-ui-'));
const {chromium}=require(path.join(runtime,'ocs-lab/resources/app/node_modules/playwright-core'));
const result={checks:[],errors:[],network:[],synthetic:true};
let courses=[],queue=[],requests=[],posts=[],held=[],hold=false,homeworkUnknown=false,completionFailure=false;
const course=i=>({course_id:String(100+i),clazz_id:String(200+i),name:i===29?'唯一目标课程':'合成课程 '+i});
const server=http.createServer(async(req,res)=>{
 const u=new URL(req.url,'http://127.0.0.1');res.setHeader('Content-Type','application/json; charset=utf-8');
 const send=value=>res.end(JSON.stringify(value));
 if(u.pathname.startsWith('/api/')){
  if(u.pathname==='/api/integration/course-completion'){
   requests.push({id:u.searchParams.get('course_id'),homework:u.searchParams.get('homework')});
   if(hold)await new Promise(resolve=>held.push(resolve));
   if(completionFailure){res.writeHead(500);send({detail:'Fixture completion failure'});return;}
   send({task:{known:true,total:3,done:2,complete:false},...(u.searchParams.get('homework')==='1'?{homework:homeworkUnknown?{known:false,complete:null,error:'verification_required',message:'Fixture verification'}:{known:true,total:2,done:1,complete:false}}:{})});return;
  }
  if(u.pathname==='/api/courses'||u.pathname==='/api/courses/reload'){send({courses});return;}
  if(u.pathname==='/api/queue'){
   if(req.method==='POST'){let text='';for await(const part of req)text+=part;const input=JSON.parse(text);posts.push(input);queue.push({...input,name:'合成课程',status:'ready',task_count:0,todo_chapters:[]});}
   send({items:queue});return;
  }
  if(u.pathname.includes('/session')){send({logged_in:false});return;}
  send({courses:{},tasks:[],chapters:[],items:[],categories:[],settings:{},ok:true});return;
 }
 const name=u.pathname==='/'?'index.html':u.pathname.slice(1),file=path.resolve(source,'src/star-panel',name);
 if(!file.startsWith(path.join(source,'src/star-panel')+path.sep)||!fs.existsSync(file)){res.writeHead(404).end();return;}
 res.setHeader('Content-Type',name.endsWith('.js')?'text/javascript; charset=utf-8':name.endsWith('.css')?'text/css':'text/html; charset=utf-8');
 let body=fs.readFileSync(file);if(name==='app.js')body=body.toString()+'\nglobalThis.__qa={S,onEvent,refreshCachedCourses,refreshCompletionList,readCourseCompletion,addAllUnfinished,addToQueue,renderCourses,renderSession,renderTasks,pending:()=>completionPending.size,waiting:()=>completionWaiting.map(i=>({key:i.key,automatic:i.automatic,homework:i.includeHomework}))};';res.end(body);
});
(async()=>{let browser,page;try{
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 browser=await chromium.launch({executablePath:path.join(runtime,'ocs-lab/resources/bin/chrome/chrome/chrome.exe'),headless:true});
 async function fresh(count=30){
  await page?.close();courses=Array.from({length:count},(_,i)=>course(i));queue=[];requests=[];posts=[];held=[];hold=false;homeworkUnknown=false;completionFailure=false;
  page=await browser.newPage({viewport:{width:1450,height:950}});page.setDefaultTimeout(7000);page.on('pageerror',e=>result.errors.push(e.message));
  await page.route('**/*',route=>{if(new URL(route.request().url()).hostname!=='127.0.0.1'){result.network.push(route.request().url());return route.abort();}return route.continue();});
  await page.addInitScript(()=>window.WebSocket=class{close(){}});await page.goto('http://127.0.0.1:'+server.address().port+'/#t=fixture');await page.waitForFunction(()=>!!globalThis.__qa);await page.waitForTimeout(150);
  await page.evaluate(list=>{__qa.S.sessionKnown=true;__qa.S.session={logged_in:true,name:'合成用户'};__qa.S.courses=list;__qa.renderSession();__qa.renderCourses();},courses);
 }
 async function settled(){await page.waitForFunction(()=>__qa.pending()===0);}
 const check=name=>result.checks.push(name);
 await fresh();await page.evaluate(()=>{__qa.S.completion={'100:200':{homework:{known:true,total:4,done:3,complete:false}}};return __qa.refreshCachedCourses();});await settled();
 assert.equal(requests.length,30);assert(requests.every(r=>r.homework==='0'));assert.equal((await page.evaluate(()=>__qa.S.completion['100:200'].homework)).done,3);assert.match(await page.locator('[data-cid="129"] .body > .sub:last-child > .pill').innerText(),/进度未确认/);
 check('cached-course startup checks all task summaries but issues zero homework reads; known homework survives and unknown never becomes zero');
 await fresh();hold=true;await page.evaluate(courses=>__qa.onEvent('courses.changed',{courses}),courses);await page.waitForFunction(()=>__qa.waiting().length===28);
 await page.locator('#inSearch').fill('唯一目标');assert.equal(await page.evaluate(()=>__qa.waiting().length),1);hold=false;held.splice(0).forEach(resolve=>resolve());await settled();
 assert.deepEqual(requests.map(r=>r.id),['100','101','129']);assert(requests.every(r=>r.homework==='0'));check('search changes discard 27 unsent automatic requests, keeping only two in flight and the newly visible course');
 await fresh();hold=true;await page.evaluate(()=>{__qa.S.courses.forEach((c,i)=>c.end_date=i===29?'2099-01-01':'2020-01-01');void __qa.refreshCompletionList();});await page.waitForFunction(()=>__qa.waiting().length===28);
 await page.locator('#btnCourseFilter').click();await page.getByRole('switch',{name:'展示已结课课程'}).uncheck();await page.waitForFunction(()=>__qa.waiting().length===1);await page.getByRole('button',{name:'关闭',exact:true}).click();hold=false;held.splice(0).forEach(resolve=>resolve());await settled();assert.deepEqual(requests.map(r=>r.id),['100','101','129']);check('actual course-filter dialog also drops unsent work for hidden ended courses');
 await fresh(1);hold=true;await page.evaluate(()=>{void __qa.refreshCompletionList();});await page.waitForFunction(()=>__qa.pending()===1);
 assert.match(await page.locator('[data-cid="100"] .body > .sub:last-child > .pill').innerText(),/作业进度未确认/);assert.match(await page.locator('[data-cid="100"] .body > .sub:last-child > .pill').getAttribute('title'),/按作业方式添加未完成/);
 await page.evaluate(()=>{globalThis.explicitRead=__qa.readCourseCompletion(__qa.S.courses[0],true,true);});hold=false;held.splice(0).forEach(resolve=>resolve());await page.evaluate(()=>explicitRead);await settled();
 assert.deepEqual(requests.map(r=>r.homework),['0','1']);check('task-only checking leaves homework visibly unknown, then an explicit homework request performs its own required read');
 await fresh(1);hold=true;await page.evaluate(()=>{void __qa.refreshCompletionList();});await page.waitForFunction(()=>__qa.pending()===1);await page.selectOption('#inQueueMode','homework');await page.evaluate(()=>{globalThis.explicitBatch=__qa.addAllUnfinished();});hold=false;held.splice(0).forEach(resolve=>resolve());await page.evaluate(()=>explicitBatch);await settled();assert.deepEqual(requests.map(r=>r.homework),['0','1']);assert.equal(posts[0].mode,'homework');check('actual add-unfinished action still reads homework after an automatic task request already started');
 await fresh();hold=true;await page.evaluate(()=>{void __qa.refreshCompletionList();});await page.waitForFunction(()=>__qa.waiting().length===28);
 await page.evaluate(()=>{globalThis.explicitRead=__qa.readCourseCompletion(__qa.S.courses[2],true,true);});await page.locator('#inSearch').fill('唯一目标');
 assert.equal(await page.evaluate(()=>__qa.waiting().length),2);hold=false;held.splice(0).forEach(resolve=>resolve());await page.evaluate(()=>explicitRead);await settled();
 assert.equal(requests.filter(r=>r.id==='102').length,1);assert.equal(requests.find(r=>r.id==='102').homework,'1');check('queued task-only work upgrades once for an explicit homework intent and is not discarded by a later filter');
 await fresh(1);await page.evaluate(()=>__qa.refreshCompletionList());await settled();await page.evaluate(()=>__qa.readCourseCompletion(__qa.S.courses[0],false,true));await settled();assert.deepEqual(requests.map(r=>r.homework),['0','1']);check('fresh task-only cache does not falsely satisfy the homework cache scope');
 await fresh(1);completionFailure=true;await page.evaluate(()=>{__qa.S.completion={'100:200':{homework:{known:true,total:4,done:3,complete:false}}};return __qa.refreshCompletionList();});await settled();await page.evaluate(()=>{__qa.onEvent('courses.changed',{courses:__qa.S.courses});return __qa.refreshCompletionList();});await page.locator('#inSearch').fill('合成');await settled();assert.equal(requests.length,1);assert.equal((await page.evaluate(()=>__qa.S.completion['100:200'].homework)).done,3);await page.evaluate(()=>__qa.refreshCompletionList(true));await settled();assert.equal(requests.length,2);check('failed automatic reads preserve known homework and obey the existing TTL across events and filtering; explicit refresh retries');
 for(const mode of ['task','homework','both']){
  await fresh(1);await page.selectOption('#inQueueMode',mode);await page.evaluate(()=>__qa.addAllUnfinished());await settled();assert.equal(requests.length,1);assert.equal(requests[0].homework,mode==='task'?'0':'1');assert.equal(posts.length,1);assert.equal(posts[0].mode,mode);check('explicit add-unfinished requests only required completion data for '+mode);
 }
 await fresh(1);homeworkUnknown=true;await page.selectOption('#inQueueMode','homework');await page.evaluate(()=>__qa.addAllUnfinished());assert.equal(posts.length,0);assert.match(await page.locator('[data-cid="100"] .body > .sub:last-child > .pill').innerText(),/进度未确认/);check('verification-blocked explicit homework remains unknown and is not silently added as unfinished or zero');
 for(const mode of ['homework','both']){await fresh(1);await page.selectOption('#inQueueMode',mode);await page.evaluate(()=>__qa.addToQueue('100','200'));assert.equal(posts[0].mode,mode);assert.equal(requests.length,0);check('direct '+mode+' addition still reaches the real queue-loading entry without a redundant completion pre-scan');}
 for(const mode of ['task','homework','both']){await fresh(1);await page.evaluate(mode=>{__qa.S.queue=[{course_id:'100',clazz_id:'200',mode,status:'running',todo_chapters:[]}];__qa.onEvent('queue.item',{index:0,item:{status:'done'}});},mode);await settled();assert.equal(requests[0].homework,mode==='task'?'0':'1');}check('completion of an executed homework or combined queue still refreshes that course homework progress');
 await fresh(1);const before=requests.length;
 for(const [status,error,body,head] of [['ready','',/章节尚未加载，开始执行或重新加载后显示/,/章节尚未加载/],['loading','',/正在加载章节列表/,/章节正在加载/],['failed','Fixture catalogue error',/未成功加载.*Fixture catalogue error/,/未成功加载/],['waiting_face','',/等待人脸验证/,/等待人脸验证/]]){
  await page.evaluate(({status,error})=>{Object.assign(__qa.S,{queue:[{course_id:'100',clazz_id:'200',mode:'task',lazy:true,status,error}],taskIndex:0,taskCourse:'合成懒加载课程',tree:[],chapters:[],taskRows:{},homeworkTasks:[]});__qa.renderTasks();},{status,error});assert.match(await page.locator('#taskBody').innerText(),body);assert.match(await page.locator('#taskHead').innerText(),head);assert(!/暂无任务点/.test(await page.locator('#taskHead').innerText()));
 }
 assert.equal(requests.length,before);check('unread lazy-ready chapter view is idle, while actual loading, failure and face verification keep distinct messages without triggering network');
 await page.screenshot({path:path.join(record,'lazy-unread-states.png')});assert.deepEqual(result.errors,[]);assert.deepEqual(result.network,[]);result.passed=true;
}catch(error){result.error=error.stack;process.exitCode=1;}finally{held.splice(0).forEach(resolve=>resolve());await browser?.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));fs.writeFileSync(path.join(record,'result.json'),JSON.stringify(result,null,2));console.log(JSON.stringify({...result,record}));}})();
