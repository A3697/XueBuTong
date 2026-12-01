'use strict';
// Real shipped Vue/Arco/settings render and cache/reset handlers. All filesystem
// mutations are restricted to this run's new QA directory; OS/app APIs are spies.
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const source=path.resolve(process.env.XBT_SOURCE_ROOT||path.join(__dirname,'..')),assets=path.join(source,'src/ocs-app/public/assets');
const runtime=process.env.XBT_RUNTIME_ROOT;if(!runtime)throw Error('Set XBT_RUNTIME_ROOT to an installed runtime.');
const qa=path.resolve(process.env.XBT_QA_ROOT||path.join(source,'..','qa-cache-reset'));fs.mkdirSync(qa,{recursive:true});
const record=fs.mkdtempSync(path.join(qa,'cache-reset-ui-'));
const core=fs.readFileSync(path.join(assets,'index.c87a5b08.js'),'utf8'),settings=fs.readFileSync(path.join(assets,'index.610119b9.js'),'utf8');
const extract=(text,start,end)=>{const a=text.indexOf(start),b=text.indexOf(end,a);assert(a>=0&&b>a,start);return text.slice(a,b);};
const cacheFunctions=extract(core,'async function checkBrowserCaches() {','async function closeAllBrowser(');
const themeFunction=extract(core,'const fusionSystemTheme =','function setAutoLaunch()');
const settingComponent=extract(settings,'const _hoisted_1 = { class: "w-100" };','const index_vue_vue_type_style');
const cacheRoot=path.join(record,'synthetic-cache'),configFile=path.join(record,'synthetic-config.json');fs.mkdirSync(cacheRoot);
const accounts=['synthetic-account-A','synthetic-account-B'];
function seedCache(){for(const id of [...accounts,'unrelated-preserve']){const dir=path.join(cacheRoot,id);fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,'synthetic-only.txt'),'synthetic data '+id);}}
const config={name:'Synthetic XBT',version:'2.6.0',paths:{userDataDirsFolder:cacheRoot,downloadFolder:path.join(record,'downloads')},app:{video_frame_rate:2,data_encryption:false,fusionEncryptionDefaultApplied:true,fusionDefaultSetupPromptPending:false},window:{autoLaunch:true,alwaysOnTop:true,customWindowSetting:'preserve'},server:{port:18539,authToken:'synthetic-token'},personal:{credential:'synthetic-preserve'},render:{setting:{browserType:'diy',showSideBarText:false,launchOptions:{custom:true,executablePath:'synthetic-browser',args:['--synthetic-personal-option']},theme:{mode:'dark',dark:true,customThemeSetting:'preserve'},ocs:{currentProjectName:'synthetic-project',store:{fixture:'keep','cx.new.study.enableChapterTest':false},openSync:true},browser:{cachesSizeWarningPoint:99,enableDialog:true,forceUpdateScript:true,customBrowserSetting:'preserve'},customPersonalSetting:'preserve'},browser:{root:{uid:'synthetic-root',type:'folder',children:Object.fromEntries(accounts.map(uid=>[uid,{uid,type:'browser',cachePath:path.join(cacheRoot,uid),name:uid,playwrightScripts:[{id:'synthetic-login',configs:{username:{value:'synthetic-user'},password:{value:'synthetic-password'}}}],histories:[{time:1,content:'preserve'}]}]))}},scripts:[{id:'synthetic-script',enable:true,url:'synthetic-local-script'}],questionBanks:[{id:'synthetic-bank',key:'synthetic-key'}],queue:[{id:'synthetic-course',status:'waiting'}],progress:{'synthetic-course':{completed:['synthetic-section']}},state:{first:false,setup:false}}};
const prefs={closeBehavior:'exit',rememberWindowSizes:true,autoVideo2x:false,cardOrder:[...accounts],columns:3,trayNoticeAccepted:true};
const original=JSON.parse(JSON.stringify(config));original.app={video_frame_rate:1,data_encryption:true};original.window={autoLaunch:false,alwaysOnTop:false};
const expected=JSON.parse(JSON.stringify(config));Object.assign(expected.window,{autoLaunch:false,alwaysOnTop:false});Object.assign(expected.render.setting.theme,{mode:'system',dark:false});expected.render.setting.showSideBarText=true;Object.assign(expected.render.setting.browser,{enableDialog:false,forceUpdateScript:false,cachesSizeWarningPoint:10});
const vueImport=core.split('\n').find(line=>line.startsWith('import { X as h,')).replace('./@vue.10d2ded6.js','/assets/@vue.10d2ded6.js');
const fixture=vueImport+`\nimport { A as ArcoVue, B as Button, M as Modal, a as NativeMessage, I as IconSync } from '/assets/@arco-design.3c56df6b.js';
const store=reactive(${JSON.stringify(config)});window.fixtureStore=store;window.fixtureMessages=[];window.fixtureApps=[];window.fixtureCalls=[];window.fixtureFault='';window.fixtureSettled=false;
const Message=Object.fromEntries(['success','error','warning','info'].map(kind=>[kind,(value)=>{window.fixtureMessages.push({kind,value:String(value)});return NativeMessage[kind](value);} ]));
const invoke=async(namespace,method,args)=>{window.fixtureCalls.push({namespace,method,args:JSON.parse(JSON.stringify(args))});return window.fixtureRemote({namespace,method,args,fault:window.fixtureFault});};
const remote={fs:{call:(method,...args)=>invoke('fs',method,args)},path:{call:(method,...args)=>invoke('path',method,args)},methods:{call:(method,...args)=>invoke('methods',method,args)},win:{call:(method,...args)=>invoke('win',method,args)},app:{call:async(method,...args)=>{window.fixtureApps.push(method);return window.fixtureRemote({namespace:'app',method,args,fault:window.fixtureFault,config:JSON.parse(JSON.stringify(store))});}}};
const Folder={from:()=>({findAll:predicate=>{if(window.fixtureFault==='folder')throw Error('Synthetic account lookup failed');return Object.values(store.render.browser.root.children).filter(predicate);}})};
const electron={ipcRenderer:{invoke:async(channel,mode)=>({dark:mode==='dark'})}},size=n=>n+' B',shell={openPath:()=>{}},lang=(key,fallback)=>fallback;
const Card=defineComponent({setup:(_,ctx)=>()=>h('section',{},ctx.slots.default?.())}),Description=defineComponent({props:['label'],setup:(props,ctx)=>()=>h('div',{class:'row'},[h('label',{},props.label),ctx.slots.default?.()])});
const _sfc_main$2=defineComponent({setup:()=>()=>null}),_sfc_main$3=_sfc_main$2,OCSConfigs=_sfc_main$2;
window.fixturePrefs=${JSON.stringify(prefs)};window.xingchanBridge={getWorkspacePreferences:async()=>structuredClone(window.fixturePrefs),saveWorkspacePreferences:async value=>{window.fixturePrefs=value;return value;}};
window.__fusionSaveStore=async()=>{window.fixtureSaveAttempts=(window.fixtureSaveAttempts||0)+1;if(window.fixtureHoldSave){window.fixtureHoldSave=false;window.fixtureSaving=true;await new Promise(resolve=>window.fixtureReleaseSave=resolve);window.fixtureSaving=false;}return window.fixtureRemote({namespace:'save',fault:window.fixtureFault,config:JSON.parse(JSON.stringify(store))});};
${themeFunction}
${cacheFunctions}
${settingComponent}
const app=createApp({setup:()=>()=>h('main',{},[h('h1',{},'合成配置：缓存清理与重置'),h(Button,{onClick:()=>showClearBrowserCachesModal(100)},()=> '清理合成缓存'),h(Button,{onClick:async()=>{window.fixtureSettled=false;window.fixtureResult=await forceClearBrowserCache('合成缓存清理中',store.paths.userDataDirsFolder);window.fixtureSettled=true;}},()=> '强制清理合成缓存'),h(Button,{onClick:async()=>{window.fixtureSettled=false;await checkBrowserCaches();window.fixtureSettled=true;}},()=> '计算合成缓存'),h(_sfc_main)])});
app.use(ArcoVue);app.component('icon-loading',{setup:()=>()=>h('span',{},'loading')});app.mount('#app');window.fixtureReady=true;
`;
const server=http.createServer((req,res)=>{const url=new URL(req.url,'http://127.0.0.1');let data,type;
 if(url.pathname==='/'){type='text/html';data='<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/assets/@arco-design.b69bd8c7.css"><style>body{font:14px system-ui;margin:20px}main{max-width:850px}.row{display:flex;gap:20px;margin:8px}.row>label{width:130px}.setting{margin-top:20px}</style><div id="app"></div><script type="module" src="/fixture.js"></script>';}
 else if(url.pathname==='/fixture.js'){type='text/javascript';data=fixture;}
 else if(url.pathname.startsWith('/assets/')){const name=url.pathname.slice(8);if(name.includes('/')||name.includes('\\')||!fs.existsSync(path.join(assets,name))){res.writeHead(404).end();return;}data=fs.readFileSync(path.join(assets,name));type=name.endsWith('.css')?'text/css':'text/javascript';}
 else{res.writeHead(404).end();return;}res.setHeader('content-type',type+'; charset=utf-8');res.end(data);
});
const {chromium}=require(path.join(runtime,'ocs-lab/resources/app/node_modules/playwright-core'));
const result={passed:false,scope:'Shipped Vue/Arco/settings UI and handlers; full synthetic config, QA-only files, OS/app spies; no real installation data or OS preferences modified.',checks:[],record,pageErrors:[]};let browser,page,bridgeCalls=[],onceFaults=new Set();
const hashConfig=()=>crypto.createHash('sha256').update(fs.readFileSync(configFile)).digest('hex');
(async()=>{
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const origin='http://127.0.0.1:'+server.address().port;
 browser=await chromium.launch({executablePath:path.join(runtime,'ocs-lab/resources/bin/chrome/chrome/chrome.exe'),headless:true,args:['--no-proxy-server','--disable-background-networking','--no-first-run']});
 const context=await browser.newContext({viewport:{width:1080,height:1000}});await context.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
 page=await context.newPage();page.on('pageerror',error=>result.pageErrors.push(error.message));
 await page.exposeFunction('fixtureRemote',async request=>{
  bridgeCalls.push(JSON.parse(JSON.stringify(request)));
  if(request.namespace==='fs'){
   const target=path.resolve(request.args[0]);assert(target===cacheRoot||accounts.some(id=>target===path.join(cacheRoot,id)),'Refuse non-QA cache path');
   if(request.fault==='readdir'&&request.method==='readdirSync')throw Error('Synthetic directory read failed');
   if(request.fault==='remove'&&request.method==='rmSync')throw Error('Synthetic removal denied');
   if(request.fault==='partial'&&request.method==='rmSync'&&target===path.join(cacheRoot,accounts[1]))throw Error('Synthetic partial removal denied');
   if(request.fault==='crashpad'&&request.method==='rmSync')throw Error('Synthetic lock CrashpadMetrics.pma');
   if(request.method==='readdirSync'){assert.equal(target,cacheRoot);return fs.readdirSync(target);}
   if(request.method==='rmSync'){assert(accounts.some(id=>target===path.join(cacheRoot,id)));assert(!fs.lstatSync(target).isSymbolicLink());fs.rmSync(target,{recursive:true,force:true});return;}
   throw Error('Unexpected fs method');
  }
  if(request.namespace==='path'){
   assert(['resolve','relative'].includes(request.method));
   if(request.fault==='outside'&&request.method==='resolve'&&request.args[1]===accounts[1])return path.join(record,'outside-preserve');
   return path[request.method](...request.args);
  }
  if(request.namespace==='methods'){
   if(request.method==='getPlatform')return 'win32';
   if(request.method==='statisticFolderSize'){if(request.fault==='size')throw Error('Synthetic size read failed');return 100;}
   assert.equal(request.method,'autoLaunch');return;
  }
  if(request.namespace==='win'){
   assert(['setAlwaysOnTop','setTitleBarOverlay'].includes(request.method));
   if(request.fault==='setter'&&request.method==='setAlwaysOnTop'&&!onceFaults.has('setter')){onceFaults.add('setter');throw Error('Synthetic OS setter failed');}return;
  }
  if(request.namespace==='app'){
   assert(['relaunch','exit'].includes(request.method));
   if(request.fault==='relaunch'&&request.method==='relaunch')throw Error('Synthetic relaunch failed');
   fs.writeFileSync(path.join(record,'config-at-'+request.method+'.json'),JSON.stringify(request.config,null,2));return;
  }
  if(request.namespace==='save'){
   if(request.fault==='save'&&!onceFaults.has('save')){onceFaults.add('save');throw Error('Synthetic config save failed');}
   fs.writeFileSync(configFile,JSON.stringify(request.config,null,2));return;
  }
  throw Error('Unexpected bridge namespace');
 });
 const fresh=async()=>{seedCache();fs.writeFileSync(configFile,JSON.stringify(config,null,2));bridgeCalls=[];onceFaults=new Set();await page.goto(origin);await page.waitForFunction(()=>window.fixtureReady);};
 const assertNoCacheDialogs=async()=>{await page.waitForFunction(()=>[...document.querySelectorAll('.arco-modal')].every(el=>!el.getBoundingClientRect().height||getComputedStyle(el).visibility==='hidden'));};
 const resetButton=()=>page.getByRole('button',{name:'重置设置',exact:true});
 const openReset=async()=>{await resetButton().click();await page.getByRole('button',{name:'确认',exact:true}).waitFor();await page.evaluate(async()=>{await new Promise(requestAnimationFrame);await Promise.all(document.getAnimations().map(animation=>animation.finished.catch(()=>{})));});};
 const confirmReset=async()=>{await openReset();await page.getByRole('button',{name:'确认',exact:true}).click();};
 const assertOriginal=async()=>{assert.deepEqual(await page.evaluate(()=>JSON.parse(JSON.stringify(window.fixtureStore))),config);assert.deepEqual(JSON.parse(fs.readFileSync(configFile)),config);assert.deepEqual(await page.evaluate(()=>window.fixturePrefs),prefs);};
 await fresh();const beforeHash=hashConfig();
 await page.getByRole('button',{name:'清理合成缓存',exact:true}).click();assert.match(await page.locator('.arco-modal:visible').textContent(),/登录状态.*重新登录/);await page.getByRole('button',{name:'取消',exact:true}).click();await assertNoCacheDialogs();assert(accounts.every(id=>fs.existsSync(path.join(cacheRoot,id))));assert.equal(hashConfig(),beforeHash);assert.equal(bridgeCalls.filter(x=>x.namespace==='fs').length,0);result.checks.push('Cache cancellation keeps both profiles and complete config; warning discloses loss of web login.');
 await page.getByRole('button',{name:'清理合成缓存',exact:true}).click();await page.getByRole('button',{name:'清除缓存',exact:true}).click();await page.waitForFunction(()=>window.fixtureMessages.some(m=>m.kind==='success'));await assertNoCacheDialogs();assert(accounts.every(id=>!fs.existsSync(path.join(cacheRoot,id))));assert(fs.existsSync(path.join(cacheRoot,'unrelated-preserve/synthetic-only.txt')));assert.equal(hashConfig(),beforeHash);result.checks.push('Cache confirmation removes only known synthetic profiles, preserves unrelated directory and full config, closes modal and reports success once.');
 for(const fault of ['remove','readdir','crashpad','outside','folder']){
  await fresh();await page.evaluate(fault=>window.fixtureFault=fault,fault);await page.getByRole('button',{name:'强制清理合成缓存',exact:true}).click();await page.waitForFunction(()=>window.fixtureSettled);await assertNoCacheDialogs();const state=await page.evaluate(()=>({messages:window.fixtureMessages,result:window.fixtureResult}));assert.equal(state.result,false);assert.equal(state.messages.filter(m=>m.kind==='success').length,0);assert.equal(state.messages.filter(m=>m.kind==='error').length,1);assert(accounts.every(id=>fs.existsSync(path.join(cacheRoot,id))));assert.equal(hashConfig(),beforeHash);
  if(fault==='outside')assert.equal(bridgeCalls.filter(x=>x.method==='rmSync').length,0,'all targets validated before any removal');
  if(fault==='readdir')await page.screenshot({path:path.join(record,'cache-read-error.png')});result.checks.push('Cache '+fault+' failure emits one error, no success, closes modal and preserves synthetic data.');
 }
 await fresh();await page.evaluate(()=>window.fixtureFault='partial');await page.getByRole('button',{name:'强制清理合成缓存',exact:true}).click();await page.waitForFunction(()=>window.fixtureSettled);await assertNoCacheDialogs();assert(!fs.existsSync(path.join(cacheRoot,accounts[0])));assert(fs.existsSync(path.join(cacheRoot,accounts[1])));assert.equal(await page.evaluate(()=>window.fixtureMessages.some(m=>m.kind==='success')),false);assert.equal(hashConfig(),beforeHash);result.checks.push('Partial removal failure is reported as incomplete with no false success or pending removals.');
 await fresh();await page.evaluate(()=>window.fixtureFault='size');await page.getByRole('button',{name:'计算合成缓存',exact:true}).click();await page.waitForFunction(()=>window.fixtureSettled);await assertNoCacheDialogs();assert.equal(await page.evaluate(()=>window.fixtureMessages.filter(m=>m.kind==='error').length),1);result.checks.push('Cache size read failure closes initial progress modal and reports an error.');
 await fresh();await openReset();const pop=page.locator('.arco-popconfirm-popup-content');assert.match(await pop.textContent(),/主题.*缓存预警.*账号.*课程\/队列\/进度.*其他个人配置均保留/);await page.screenshot({path:path.join(record,'reset-confirm.png')});await page.getByRole('button',{name:'取消',exact:true}).click();await assertOriginal();assert.equal(bridgeCalls.length,0);result.checks.push('Reset confirmation lists whitelist and preserved data; cancel writes nothing and makes no OS/app calls.');
 for(const fault of ['save','setter']){
  await fresh();await page.evaluate(fault=>window.fixtureFault=fault,fault);await confirmReset();await page.waitForFunction(()=>window.fixtureMessages.some(m=>m.kind==='error'));assert(await resetButton().isEnabled());await assertOriginal();assert.equal(bridgeCalls.some(x=>x.namespace==='app'),false);
  assert.deepEqual(bridgeCalls.filter(x=>x.namespace==='methods'&&x.method==='autoLaunch').map(x=>x.args[0]),[false,true]);assert.deepEqual(bridgeCalls.filter(x=>x.namespace==='win'&&x.method==='setAlwaysOnTop').map(x=>x.args[0]),[false,true]);
  if(fault==='save')await page.screenshot({path:path.join(record,'reset-save-error.png')});result.checks.push('Reset '+fault+' failure restores all settings, applies OS rollback, persists originals, does not relaunch and remains retryable.');
 }
 await fresh();await page.evaluate(()=>window.fixtureHoldSave=true);await confirmReset();await page.waitForFunction(()=>window.fixtureSaving);assert(await resetButton().isDisabled());assert.equal(bridgeCalls.some(x=>x.namespace==='app'),false);await page.evaluate(()=>window.fixtureReleaseSave());await page.waitForFunction(()=>window.fixtureApps.includes('exit'));
 const stored=JSON.parse(fs.readFileSync(configFile));assert.deepEqual(stored,expected);assert.deepEqual(JSON.parse(fs.readFileSync(path.join(record,'config-at-exit.json'))),expected);assert.deepEqual(await page.evaluate(()=>window.fixturePrefs),prefs);assert.equal(bridgeCalls.filter(x=>x.namespace==='save').length,1);
 const order=bridgeCalls.map(x=>x.namespace+'.'+(x.method||''));assert(order.indexOf('methods.autoLaunch')<order.indexOf('save.'));assert(order.indexOf('win.setAlwaysOnTop')<order.indexOf('save.'));assert(order.indexOf('save.')<order.indexOf('app.relaunch'));assert(order.indexOf('app.relaunch')<order.indexOf('app.exit'));
 const prepared=require(path.join(source,'src/fusion/initialize-config.cjs')).prepareNativeConfig(stored,original,{vault:{isEncryptionAvailable:()=>false},browserPath:'synthetic-default-browser'}).value;
 assert.deepEqual(prepared.window,expected.window);assert.deepEqual(prepared.render.setting,expected.render.setting);for(const key of ['browser','scripts','questionBanks','queue','progress'])assert.deepEqual(prepared.render[key],config.render[key]);assert.deepEqual(prepared.app,config.app);assert.deepEqual(prepared.paths,config.paths);assert.deepEqual(prepared.personal,config.personal);assert(accounts.every(id=>fs.existsSync(path.join(cacheRoot,id))));fs.writeFileSync(path.join(record,'config-after-startup.json'),JSON.stringify(prepared,null,2));
 result.checks.push('Success disables duplicate reset while saving, awaits OS setters and persistence before relaunch/exit; current startup keeps only whitelist defaults and preserves all account/course/progress/script/bank/path/encryption/personal data.');
 await fresh();await page.evaluate(()=>window.fixtureFault='relaunch');await confirmReset();await page.waitForFunction(()=>window.fixtureMessages.some(m=>m.value.includes('手动重启')));assert.deepEqual(JSON.parse(fs.readFileSync(configFile)),expected);assert.deepEqual(await page.evaluate(()=>window.fixtureApps),['relaunch']);result.checks.push('Relaunch failure retains successfully saved defaults, explains manual restart and does not exit.');
 await fresh();await page.setViewportSize({width:420,height:900});await openReset();const box=await pop.boundingBox();assert(box&&box.x>=0&&box.x+box.width<=421);assert.equal(await pop.evaluate(el=>el.scrollWidth<=el.clientWidth+1),true);await page.screenshot({path:path.join(record,'reset-confirm-narrow.png')});await page.getByRole('button',{name:'取消',exact:true}).click();result.checks.push('Reset confirmation fits a 420px viewport with readable scope and reachable actions.');
 assert.deepEqual(result.pageErrors,[]);result.passed=true;
})().catch(async error=>{result.error=error.stack;process.exitCode=1;if(page)await page.screenshot({path:path.join(record,'failure.png')}).catch(()=>{});}).finally(async()=>{if(browser)await browser.close();await new Promise(resolve=>server.close(resolve));fs.writeFileSync(path.join(record,'result.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));});
