'use strict';
// Real MV3 worker + production observer. Synthetic response only, never a live login.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {setTimeout:delay}=require('node:timers/promises');
const {EXTENSION_ID,classifyError}=require('../src/fusion/soutijiang.cjs');
const {watch}=require('../src/fusion/soutijiang-browser-quota.cjs');
const root=process.env.XBT_RUNTIME_ROOT,qa=process.env.XBT_QA_ROOT;
if(!root||!qa)throw Error('Set XBT_RUNTIME_ROOT and XBT_QA_ROOT');
const extension=path.resolve(process.env.XBT_STJ_OFFICIAL_1176||path.join(root,'ocs-profile/downloads/extensions/daxuesoutijiang'));
const workerSource=fs.readFileSync(path.join(__dirname,'../src/ocs-app/lib/src/worker/index.js'),'utf8');
const startup=workerSource.slice(workerSource.indexOf('function launchBrowser('),workerSource.indexOf('chromium.launchPersistentContext('));
assert.match(startup,/if\s*\(config\?\.browserScript\s*===\s*['"]soutijiang['"]\)\s*process\.env\.PW_EXPERIMENTAL_SERVICE_WORKER_NETWORK_EVENTS\s*=\s*['"]1['"]/,'enable network events before launching the extension');
const endpoint='https://www.daxuesoutijiang.com/dxai/submit/exercise/solve';
const response={errNo:4002,errstr:'今日VIP所享答题次数已达上限。'};
process.env.PW_EXPERIMENTAL_SERVICE_WORKER_NETWORK_EVENTS='1';
const {chromium}=require(path.join(root,'ocs-lab/resources/app/node_modules/playwright-core'));

async function run(){
 const profile=fs.mkdtempSync(path.join(qa,'quota-worker-')),events=[];
 let context,observer,worker,fulfilled=0;
 try{
  context=await chromium.launchPersistentContext(profile,{
   executablePath:path.join(root,'ocs-lab/resources/bin/chrome/chrome/chrome.exe'),
   headless:false,offline:true,ignoreDefaultArgs:['--disable-extensions'],
   args:['--headless=new','--no-proxy-server','--host-resolver-rules=MAP * ~NOTFOUND','--disable-background-networking',
    '--disable-component-update','--disable-extensions-except='+extension,'--load-extension='+extension]
  });
  await context.route(/^https?:/,route=>{
   const request=route.request();
   if(!worker||request.serviceWorker()!==worker||request.url()!==endpoint||request.method()!=='POST'||request.postData()!=='offline-fixture')return route.abort();
   fulfilled++;
   return route.fulfill({status:200,json:response});
  });
  const official=w=>w.url()==='chrome-extension://'+EXTENSION_ID+'/static/background/index.js';
  worker=context.serviceWorkers().find(official)||await context.waitForEvent('serviceworker',{predicate:official,timeout:15000});
  // Chromium can publish the worker target just before the runtime bindings exist.
  let version;
  for(let n=0;n<60&&!version;n++){
   version=await worker.evaluate(()=>globalThis.chrome?.runtime?.getManifest?.().version);
   if(!version)await delay(50);
  }
  assert.equal(version,'1.17.6');
  observer=watch(context,{identity:()=>'fixture',onQuota:event=>events.push(event)});
  const reply=await worker.evaluate(async url=>{
   const res=await fetch(url,{method:'POST',body:'offline-fixture',credentials:'omit',signal:AbortSignal.timeout(5000)});
   return res.json();
  },endpoint);
  assert.deepEqual(reply,response);
  for(let n=0;n<100&&!events.length;n++)await delay(50);
  assert.equal(fulfilled,1);
  assert.equal(events.length,1,'expected one service-worker quota event');
  const event=events[0];
  assert.equal(event.identity,'fixture');
  assert.equal(event.method,'solve');
  assert.equal(event.error,response.errNo);
  assert.equal(classifyError(event),'quota','VIP wording cannot override official solve error 4002');
  return {passed:true,offline:true,version,fulfilled,events:events.length,method:event.method,code:event.error,classification:classifyError(event)};
 }finally{
  observer?.dispose();
  await context?.close();
  if(path.dirname(path.resolve(profile))!==path.resolve(qa))throw Error('unsafe test directory');
  fs.rmSync(profile,{recursive:true,force:true,maxRetries:5});
 }
}
run().then(report=>{
 fs.writeFileSync(path.join(qa,'soutijiang-quota-worker.json'),JSON.stringify(report,null,2)+'\n');
 console.log(JSON.stringify(report));
}).catch(error=>{console.error(error);process.exitCode=1;});
