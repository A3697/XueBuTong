'use strict';
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),assert=require('node:assert/strict');
const source=path.resolve(__dirname,'..'),record=process.env.XBT_QA_ROOT,runtime=process.env.XBT_RUNTIME_ROOT;
const {chromium}=require(path.join(runtime,'ocs-lab/resources/app/node_modules/playwright-core'));
let queue=[],posts=0,adds=0,readds=0,failNext=false,failReadd=false,compactBeforeReadd=false,running=false;const result={checks:[],errors:[]};
const make=(id,status)=>({course_id:String(id),clazz_id:String(id+100),chapter_id:'0',mode:'task',label:'合成课程 '+id,status,lazy:true,todo_chapters:1});
const server=http.createServer(async(req,res)=>{
 const u=new URL(req.url,'http://localhost');res.setHeader('Content-Type','application/json; charset=utf-8');
 if(u.pathname.startsWith('/api/')){
  if(u.pathname==='/api/integration/queue/readd-removed'){
   readds++;let raw='';for await(const chunk of req)raw+=chunk;const body=JSON.parse(raw);
   if(failReadd){failReadd=false;res.writeHead(500).end(JSON.stringify({detail:'Fixture re-add failure'}));return;}
   if(compactBeforeReadd){queue=queue.filter(item=>!item.pending_removal);compactBeforeReadd=false;}
   const index=queue.findIndex(item=>item.pending_removal&&item.course_id===body.course_id&&item.clazz_id===body.clazz_id);
   if(index>=0)queue[index]={...queue[index],mode:body.mode,status:'ready',pending_removal:false};
   res.end(JSON.stringify({restored:index>=0,index}));return;
  }
  if(u.pathname==='/api/queue'&&req.method==='POST'){
   adds++;let raw='';for await(const chunk of req)raw+=chunk;const body=JSON.parse(raw);
   queue.push({...body,label:'重新加入的合成课程',status:'ready'});
   res.end(JSON.stringify({ok:true}));return;
  }
  if(u.pathname==='/api/integration/queue/prune-completed'){
   posts++;await new Promise(r=>setTimeout(r,150));
   if(failNext){failNext=false;res.writeHead(500).end(JSON.stringify({detail:'Fixture failure'}));return;}
   const completed=queue.filter(v=>(v.status==='done'||v.status==='course_ended'||v.course_ended===true)&&!v.pending_removal);
   if(running)completed.forEach(v=>v.pending_removal=true);else queue=queue.filter(v=>!completed.includes(v));
   res.end(JSON.stringify({removed:completed.length,deferred:running}));return;
  }
  res.end(JSON.stringify(u.pathname==='/api/queue'?{items:queue}:u.pathname.includes('session')?{logged_in:false}:{ok:true,items:[],chapters:[],categories:[]}));return;
 }
 const name=u.pathname==='/'?'index.html':u.pathname.slice(1),file=path.resolve(source,'src/star-panel',name);
 if(!file.startsWith(path.resolve(source,'src/star-panel')+path.sep)||!fs.existsSync(file)){res.writeHead(404).end();return;}
 res.setHeader('Content-Type',name.endsWith('.js')?'text/javascript; charset=utf-8':name.endsWith('.css')?'text/css':'text/html; charset=utf-8');
 let body=fs.readFileSync(name==='app.js'&&process.env.XBT_PANEL_APP_FILE?process.env.XBT_PANEL_APP_FILE:file);if(name==='app.js')body=body.toString().replace(/^init\(\);\r?$/m,'globalThis.__queueInit=init();')+'\nglobalThis.__qa={S,get pruning(){return queueRemovingCompleted;},renderQueue,renderSession,refreshQueue,queueRemoveCompleted,toggleCourseQueue};';res.end(body);
});
(async()=>{let browser;try{
 await new Promise(r=>server.listen(0,'127.0.0.1',r));browser=await chromium.launch({executablePath:path.join(runtime,'ocs-lab/resources/bin/chrome/chrome/chrome.exe'),headless:true});const page=await browser.newPage({viewport:{width:1500,height:950}});page.on('pageerror',e=>result.errors.push(e.message));await page.addInitScript(()=>window.WebSocket=class{close(){}});await page.route('**/*',route=>new URL(route.request().url()).hostname==='127.0.0.1'?route.continue():route.abort());await page.goto('http://127.0.0.1:'+server.address().port+'/#t=fixture');await page.waitForFunction(()=>!!window.__qa);
 // The mock /api/session starts logged out. Finish the initial reads before simulating login.
 await page.evaluate(async()=>{if(!window.__queueInit)throw new Error('Missing panel init promise');await window.__queueInit;});
 assert.equal(await page.evaluate(()=>__qa.S.sessionKnown&&!__qa.S.session.logged_in),true);
 await page.evaluate(()=>{__qa.S.sessionKnown=true;__qa.S.session={logged_in:true,name:'合成用户'};__qa.renderSession();});
 const button=page.getByRole('button',{name:'移除已完成项目',exact:true});assert(await button.isDisabled());
 queue=[make(1,'done'),make(2,'running'),make(3,'failed'),make(4,'partial'),make(5,'course_ended'),make(6,'ready')];running=true;
 await page.evaluate(courses=>{__qa.S.courses=courses;__qa.S.run={running:true,active_index:1};__qa.S.taskIndex=1;__qa.S.taskPinned=true;return __qa.refreshQueue();},queue.map(item=>({...item,name:item.label})));
 await button.click();await page.evaluate(()=>__qa.queueRemoveCompleted());await page.waitForFunction(()=>document.querySelectorAll('#queueList .row').length===4);
 assert.equal(posts,1);assert(await button.isDisabled());assert.equal(await page.evaluate(()=>__qa.S.queue[__qa.S.taskIndex].course_id),'2');assert.equal(await page.locator('#queueCount').textContent(),'(4)');result.checks.push('one request removes done and ended rows; running selection and other incomplete rows retained');
 const removedButton=page.locator('[data-cid="1"][data-clz="101"] .act-add');
 assert.equal(await removedButton.textContent(),'加入队列');assert(await removedButton.isEnabled());
 assert.equal(await page.getByText('移除中…',{exact:true}).count(),0);
 result.checks.push('completed removal immediately restores the course add button while another task runs');
 await page.locator('#inQueueMode').selectOption('both');await removedButton.click();
 await page.evaluate(()=>{__qa.toggleCourseQueue('1','101');__qa.toggleCourseQueue('1','101');});
 await page.waitForFunction(()=>document.querySelector('[data-cid="1"] .act-add').textContent==='移除');
 assert.equal(readds,1);assert.equal(adds,0);assert.equal(queue[0].mode,'both');
 assert.equal(await page.evaluate(()=>__qa.S.queue[__qa.S.taskIndex].course_id),'2');
 assert.equal(await page.locator('#queueCount').textContent(),'(5)');
 result.checks.push('re-add uses the selected mode once without changing the running course');
 const endedButton=page.locator('[data-cid="5"][data-clz="105"] .act-add');
 failReadd=true;await endedButton.click();
 await page.waitForFunction(()=>!document.querySelector('[data-cid="5"] .act-add').disabled);
 assert.equal(await endedButton.textContent(),'加入队列');assert.equal(queue[4].pending_removal,true);assert.equal(adds,0);
 result.checks.push('failed re-add remains removed and unlocks retry');
 queue=[make(7,'done'),make(8,'ready')];running=false;await page.evaluate(()=>{__qa.S.run={running:false,active_index:-1};return __qa.refreshQueue();});failNext=true;await button.click();await page.waitForFunction(()=>!document.querySelector('#btnQueueRemoveCompleted').disabled);assert.equal(queue.length,2);assert.match(await page.locator('#toasts').textContent(),/移除未完成/);await button.click();await page.waitForFunction(()=>!__qa.pruning&&document.querySelectorAll('#queueList .row').length===1);result.checks.push('failed request retains rows and unlocks retry; idle cleanup updates count');
 for(const value of [make(9,'course_ended'),{...make(9,'ready'),course_ended:true}]){queue=[value];await page.evaluate(()=>__qa.refreshQueue());assert(await button.isEnabled());assert.match(await button.getAttribute('title'),/已结课失效/);await button.click();await page.waitForFunction(()=>!__qa.pruning&&document.querySelector('#queueList .empty'));assert(await button.isDisabled());}result.checks.push('only-ended status or flag enables cleanup and produces empty state');
 queue=[{...make(10,'done'),pending_removal:true}];await page.evaluate(()=>__qa.refreshQueue());assert(await page.locator('#queueList .empty').isVisible());
 queue=[make(11,'done'),make(12,'ready')];await page.evaluate(()=>__qa.refreshQueue());await page.setViewportSize({width:920,height:800});await page.waitForTimeout(100);const bounds=await button.boundingBox(),panel=await page.locator('#queuePanel').boundingBox();assert(bounds.x>=panel.x&&bounds.x+bounds.width<=panel.x+panel.width);result.checks.push('deferred-empty state and narrow queue header render correctly');
 queue=[{...make(1,'done'),pending_removal:true}];await page.evaluate(()=>__qa.refreshQueue());
 await page.waitForFunction(()=>!document.querySelector('[data-cid="1"] .act-add').disabled);
 compactBeforeReadd=true;await removedButton.click();
 await page.waitForFunction(()=>document.querySelector('[data-cid="1"] .act-add').textContent==='移除');
 assert.equal(adds,1);assert.equal(queue.length,1);assert.equal(queue[0].mode,'both');
 result.checks.push('re-add falls back to normal addition if the worker already cleaned the removed slot');
 queue=[{...make(1,'done'),pending_removal:true},make(2,'running'),{...make(5,'course_ended'),pending_removal:true}];
 await page.evaluate(()=>{__qa.S.run={running:true,active_index:1};return __qa.refreshQueue();});
 await page.setViewportSize({width:1500,height:950});await page.screenshot({path:path.join(record,'queue-completed-ui.png')});
 assert.deepEqual(result.errors,[]);result.passed=true;
}catch(e){result.error=e.stack;process.exitCode=1;}finally{await browser?.close();await new Promise(r=>server.close(r));fs.writeFileSync(path.join(record,'queue-completed-ui.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));}})();
