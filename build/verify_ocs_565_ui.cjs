'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..'),runtime=process.env.XBT_RUNTIME_ROOT,record=process.env.XBT_QA_ROOT;
if(!runtime||!record)throw Error('Set XBT_RUNTIME_ROOT and XBT_QA_ROOT');
const {chromium}=require(path.join(runtime,'ocs-lab/resources/app/node_modules/playwright-core'));
const adapter=require('../src/fusion/ocs-enhancement.cjs');
const baseline=require('../assets/defaults/ocs-script.json').upstreamVersion;
const version=process.env.XBT_OCS_UI_VERSION||baseline;
assert(/^\d+\.\d+\.\d+$/.test(version));
const bytes=fs.readFileSync(version===baseline?path.join(root,'assets/defaults/ocs.upstream.user.js'):path.join(__dirname,'fixtures/ocs-'+version+'.upstream.user.js'));
assert.equal(adapter.hash(bytes),require('./fixtures/ocs-'+version+'.upstream.json').sha256);
assert.equal(adapter.metadata(bytes).version,version);
const result={version,checks:[],errors:[],consoleErrors:[],network:[]};
(async()=>{let browser,lastPage;try{
 browser=await chromium.launch({executablePath:path.join(runtime,'ocs-lab/resources/bin/chrome/chrome/chrome.exe'),headless:true});
 for(const enhanced of [true,false]){
  const page=lastPage=await browser.newPage({viewport:{width:1350,height:950}});page.setDefaultTimeout(8000);page.on('pageerror',e=>result.errors.push(e.message));page.on('console',m=>{if(m.type()==='error')result.consoleErrors.push(m.text().slice(0,350));});page.on('request',r=>result.network.push(r.url()));
  await page.route('**/*',route=>{
   const url=new URL(route.request().url());
   if(url.hostname==='xbt-fixture.test')return route.fulfill({contentType:url.pathname==='/ocs-environment'?'application/json':'text/html; charset=utf-8',body:url.pathname==='/ocs-environment'?JSON.stringify({environment:'playwright',accountConfigSync:enhanced}):'<!doctype html><html><meta charset="utf-8"><body><h1>OCS '+version+' 合成环境</h1><p>仅检查脚本与配置界面，无真实课程。</p></body></html>'});
   return route.abort();
  });
  await page.addInitScript(({enhanced,version})=>{
   const values=new Map([['background.update.autoNotify',false]]),listeners=new Map();let nextId=1;const tab={};
   globalThis.__qaValues=values;globalThis.__qaRequests=[];
   globalThis.GM_info={script:{name:'OCS 网课助手',version,namespace:'https://enncy.cn'},scriptHandler:'Tampermonkey',version:'5.0'};
   globalThis.unsafeWindow=window;
   // Userscript managers expose window-bound browser APIs in their sandbox.
   globalThis.fetch=window.fetch.bind(window);
   globalThis.GM_getValue=(key,fallback)=>values.has(key)?values.get(key):fallback;
   globalThis.GM_setValue=(key,value)=>{const old=values.get(key);values.set(key,value);if(JSON.stringify(old)!==JSON.stringify(value))for(const listener of listeners.values())if(listener.key===key)listener.fn(key,old,value,false);};
   globalThis.GM_listValues=()=>Array.from(values.keys());globalThis.GM_deleteValue=key=>values.delete(key);
   globalThis.GM_addValueChangeListener=(key,fn)=>{const id=nextId++;listeners.set(id,{key,fn});return id;};
   globalThis.GM_removeValueChangeListener=id=>listeners.delete(id);
   globalThis.GM_getTab=callback=>callback(tab);globalThis.GM_saveTab=value=>Object.assign(tab,value);
   globalThis.GM_notification=()=>{};globalThis.GM_getResourceText=()=>'';
   globalThis.GM_xmlhttpRequest=options=>{
    const url=new URL(options.url,location.href);__qaRequests.push(url.pathname);
    const bank={'common.settings.thread':3,'common.settings.upload':'save','common.settings.work-when-no-job':false,'common.settings.answererWrappers':[], 'fusion.managedAnswers':true,'fusion.managedAnswerKeys':['common.settings.thread','common.settings.upload','common.settings.work-when-no-job','common.settings.answererWrappers'],'fusion.hasUsableAnswerSource':true};
    if(['/browser','/is-browser-config-sync','/get-actions-key'].includes(url.pathname))queueMicrotask(()=>{const data=url.pathname==='/browser'?bank:url.pathname==='/get-actions-key'?'synthetic-key':'true';options.onload?.({status:200,response:data,responseText:typeof data==='string'?data:JSON.stringify(data),responseHeaders:'Content-Type: application/json\r\nX-XueBuTong-Account-Sync: 1\r\n'});});
    else queueMicrotask(()=>options.onerror?.({error:'No external requests in synthetic test'}));
    return {abort(){}};
   };
  },{enhanced,version});
  await page.goto('http://xbt-fixture.test/');
  await page.addScriptTag({content:'(function(){\n'+adapter.compose(bytes,{root,enhanced}).code+'\n})();'});
  await page.waitForFunction(()=>!!globalThis.OCS?.CommonProject?.scripts?.settings);
  assert.equal(await page.evaluate(()=>globalThis.__xbtOcsRuntime.version),version);
  assert.equal(await page.evaluate(()=>globalThis.__xbtOcsRuntime.upstreamSha256),adapter.hash(bytes));
  if(enhanced){
   await page.waitForFunction(()=>OCS.BackgroundProject.scripts.appConfigSync.cfg.sync_status==='synced');
   assert.equal(await page.evaluate(()=>document.documentElement.getAttribute('data-xuebutong-ocs-contract')),'passed');
   assert.equal(await page.evaluate(()=>OCS.CommonProject.scripts.settings.cfg.thread),3);
   await page.evaluate(()=>{
    const settings=OCS.CommonProject.scripts.settings;
    // Use real custom config elements when the upstream UI creates them.
    const panel=document.createElement('section');panel.body=panel;panel.lockWrapper=document.createElement('div');panel.append(panel.lockWrapper);panel.configsContainer=document.createElement('div');panel.append(panel.configsContainer);
    for(const key of ['common.settings.thread','common.settings.work-when-no-job','common.settings.unowned']){
     const field=document.createElement('config-element');field.key=key;field.attrs={type:'text'};field.defaultValue='';field.store={get:GM_getValue,set:GM_setValue,addChangeListener:GM_addValueChangeListener,removeChangeListener:GM_removeValueChangeListener};field.label.textContent=key;panel.configsContainer.append(field);
    }
    settings.panel=panel;document.body.append(panel);settings.onrender({panel,header:document.createElement('div')});
   });
   assert.equal(await page.locator('section .fusion-managed-note').count(),1);
   const owned=await page.locator('section config-element').evaluateAll(fields=>fields.map(f=>({key:f.key,disabled:f.querySelector('input')?.disabled})));
   assert.equal(owned.find(f=>f.key.endsWith('.thread')).disabled,true);assert.equal(owned.find(f=>f.key.endsWith('.unowned')).disabled,false);
   await page.screenshot({path:path.join(record,'ocs-'+version.replaceAll('.','')+'-managed-controls.png')});
   result.checks.push({enhanced,contract:'passed',accountConfigSynced:true,ownedControlsLocked:true,unownedControlsEnabled:true});
  }else{
   assert.equal(await page.evaluate(()=>globalThis.__xbtOcsRuntime.enhanced),false);
   assert.equal(await page.locator('.fusion-managed-note').count(),0);
   result.checks.push({enhanced,officialRuntime:true});
  }
  await page.close();
 }
 const panel=lastPage=await browser.newPage();
 panel.on('pageerror',e=>result.errors.push(e.message));
 await panel.evaluate(version=>{
  const info={version,sha256:'fixture'};
  window.state={installed:true,autoInstall:true,preferences:{autoUpdate:true},compatible:info,latest:info,
   history:[{time:new Date().toISOString(),kind:'checked',message:'fixture',version}],locked:true,lastCheck:Date.now()};
  window.xingchanBridge={getOcsPlugins:async()=>state};
 },version);
 await panel.addScriptTag({path:path.join(root,'src/fusion/ocs-plugins-ui.js')});
 await panel.evaluate(()=>FusionOcsPlugins.mount(document.body));
 const section=panel.locator('.fusion-ocs-plugins');
 await section.getByText('重新允许自动更新',{exact:true}).waitFor({timeout:3000});
 const paused=await section.innerText();
 assert.match(paused,/自动更新已暂停/);assert.match(paused,/上次检查/);
 assert.match(paused,/本地保留的官方版本/);assert.doesNotMatch(paused,/官方最新/);
 const updatePanel=async patch=>{
  await panel.evaluate(patch=>FusionOcsPlugins.apply({...state,locked:false,...patch}),patch);
  return section.innerText();
 };
 assert.match(await updatePanel({}),/官方最新/);
 assert.match(await updatePanel({lastCheck:0}),/尚未检查官方更新/);
 assert.doesNotMatch(await updatePanel({lastCheck:Date.now()-86400001}),/官方最新/);
 assert.doesNotMatch(await updatePanel({preferences:{autoUpdate:false}}),/官方最新/);
 const offline=await updatePanel({history:[{kind:'network',time:new Date().toISOString(),message:'offline'}]});
 assert.doesNotMatch(offline,/官方最新/);assert.match(offline,/未能连接官方更新服务/);
 result.checks.push({versionLabels:true,checkedAt:true,paused:true,offline:true});
 await panel.close();
 assert.deepEqual(result.errors,[]);result.passed=true;
}catch(error){result.error=error.stack;result.diagnostic=await lastPage?.evaluate(()=>({requests:globalThis.__qaRequests,values:Array.from(globalThis.__qaValues||[]).slice(-15),sync:globalThis.OCS?.BackgroundProject?.scripts?.appConfigSync?.cfg,render:Object.keys(globalThis.OCS?.RenderScript||{}),text:document.body.innerText.slice(0,600)})).catch(()=>null);process.exitCode=1;}finally{await browser?.close();fs.writeFileSync(path.join(record,'ocs-'+version.replaceAll('.','')+'-ui.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));}})();
