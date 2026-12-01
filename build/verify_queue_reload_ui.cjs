'use strict';
// Real panel code and controls; synthetic HTTP queue only, no account login.
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),assert=require('node:assert/strict');
const source=path.resolve(__dirname,'..'),runtime=process.env.XBT_RUNTIME_ROOT,record=process.env.XBT_QA_ROOT;
if(!runtime||!record)throw Error('Set XBT_RUNTIME_ROOT and XBT_QA_ROOT');
const {chromium}=require(path.join(runtime,'ocs-lab/resources/app/node_modules/playwright-core'));
const item=()=>({course_id:'101',clazz_id:'201',name:'合成作业课程',mode:'homework',status:'ready',task_count:3,error:'',todo_chapters:[]});
let queue=[item()],scenario='delayed',reloadCount=0;
const result={checks:[],errors:[]};
const server=http.createServer(async(req,res)=>{
 const url=new URL(req.url,'http://localhost');
 res.setHeader('Content-Type','application/json; charset=utf-8');
 const send=data=>res.end(JSON.stringify(data));
 if(url.pathname.startsWith('/api/')){
  if(/\/queue\/0\/reload$/.test(url.pathname)){
   reloadCount++;
   if(scenario==='http-error'){res.writeHead(503);send({detail:'合成网络故障'});return;}
   queue[0].status='loading';
   const complete=()=>{
    if(scenario==='removed'){queue=[];return;}
    queue[0].status=scenario==='backend-error'?'failed':scenario==='face'?'waiting_face':'ready';
    queue[0].error=scenario==='backend-error'?'合成作业列表读取失败':'';
   };
   if(scenario==='fast')complete();else setTimeout(complete,250);
   send({ok:true});return;
  }
  if(url.pathname==='/api/queue'){send({items:queue});return;}
  if(url.pathname.endsWith('/tasks')){send({course:'合成作业课程',tasks:queue[0]?.status==='ready'?Array.from({length:3},(_,index)=>({index,name:'合成作业 '+(index+1),type:'homework',finished:false})):[],chapters:[]});return;}
  if(url.pathname.includes('/session')){send({logged_in:false});return;}
  send({ok:true,items:[],courses:[],chapters:[],categories:[],settings:{}});return;
 }
 const name=url.pathname==='/'?'index.html':url.pathname.slice(1),file=path.resolve(source,'src/star-panel',name);
 if(!file.startsWith(path.join(source,'src/star-panel')+path.sep)||!fs.existsSync(file)){res.writeHead(404).end();return;}
 res.setHeader('Content-Type',name.endsWith('.js')?'text/javascript; charset=utf-8':name.endsWith('.css')?'text/css':'text/html; charset=utf-8');
 let body=fs.readFileSync(file);if(name==='app.js')body=body.toString()+'\nglobalThis.__qa={S,refreshQueue,refreshTasks,queueReload,setStatus,renderSession};';res.end(body);
});
(async()=>{let browser;try{
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 browser=await chromium.launch({executablePath:path.join(runtime,'ocs-lab/resources/bin/chrome/chrome/chrome.exe'),headless:true});
 const page=await browser.newPage({viewport:{width:1450,height:950}});page.setDefaultTimeout(6000);page.on('pageerror',e=>result.errors.push(e.message));
 await page.addInitScript(()=>window.WebSocket=class{close(){}});
 await page.goto('http://127.0.0.1:'+server.address().port+'/#t=fixture');await page.waitForFunction(()=>!!window.__qa);
 await page.evaluate(async()=>{__qa.S.sessionKnown=true;__qa.S.session={logged_in:true,name:'合成用户'};__qa.renderSession();await __qa.refreshQueue();await __qa.refreshTasks();});
 for(const mode of ['delayed','fast','backend-error','http-error','face','removed','later-action']){
  scenario=mode;queue=[item()];await page.evaluate(async()=>{await __qa.refreshQueue();__qa.setStatus('','就绪',false);});
  const before=reloadCount;if(mode==='delayed')await page.screenshot({path:path.join(record,'queue-before-reload.png')});await page.locator('#queueList .row').first().hover();await page.locator('.act-reload').click();
  if(mode==='delayed'){
   await page.waitForFunction(()=>__qa.S.status.text==='正在重新加载…');
   await page.evaluate(()=>{void __qa.queueReload(0);});
  }
  if(mode==='later-action')await page.evaluate(()=>__qa.setStatus('执行','正在执行另一个操作',true));
  if(mode==='later-action')await page.waitForTimeout(1100);
  else await page.waitForFunction(()=>!__qa.S.status.busy,{},{timeout:5000});
  const status=await page.evaluate(()=>__qa.S.status);
  assert.equal(reloadCount,before+1,'No duplicate reload while pending');
  if(['delayed','fast'].includes(mode)){assert.equal(status.text,'重新加载完成');assert.equal(status.cat,'作业');assert.equal(await page.locator('.homework-row').count(),3);}
  else if(mode==='backend-error')assert.match(status.text,/合成作业列表读取失败/);
  else if(mode==='http-error')assert.match(status.text,/合成网络故障/);
  else if(mode==='face')assert.match(status.text,/等待人脸验证/);
  else if(mode==='removed')assert.equal(status.text,'队列项已移除');
  else assert.equal(status.text,'正在执行另一个操作');
  result.checks.push({scenario:mode,status});
  if(mode==='delayed')await page.screenshot({path:path.join(record,'queue-reload-completed.png')});
 }
 assert.deepEqual(result.errors,[]);result.passed=true;
}catch(error){result.error=error.stack;process.exitCode=1;}finally{await browser?.close();await new Promise(r=>server.close(r));fs.writeFileSync(path.join(record,'queue-reload-ui.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));}})();
