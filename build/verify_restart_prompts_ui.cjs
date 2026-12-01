'use strict';
// Reuse the reviewed real Vue/Arco/account-form fixture. The backend is synthetic;
// restart impact uses the production policy, and no real account is launched.
const fs=require('node:fs'),path=require('node:path');
let fixture=fs.readFileSync(path.join(__dirname,'verify_client_environment_ui.cjs'),'utf8');
fixture=fixture.slice(0,fixture.indexOf('const result={passed:false'));
fixture=fixture.replace("'client-environment-ui-'","'restart-prompts-ui-'");
fixture=fixture.replace("'dialogs.js','soutijiang-ui.js'","'dialogs.js','restart-prompts.js','soutijiang-ui.js'");
// Use the shipped Arco drawer so visibility and closing transitions are real.
fixture=fixture.replace('const app=createApp(_sfc_main$5,{browser:{uid:account.uid}});',`
const settingsVisible=ref(true);
window.fixtureOpenSettings=()=>{store.render.browser.currentBrowserUid=account.uid;settingsVisible.value=true;};
window.fixtureCloseSettings=()=>{store.render.browser.currentBrowserUid='';settingsVisible.value=false;};
const SettingsFixture=defineComponent({setup:()=>()=>h(resolveComponent('a-drawer'),{id:'browser-panel',visible:settingsVisible.value,width:900,footer:false,onCancel:window.fixtureCloseSettings},{title:()=>h('button',{onClick:window.fixtureCloseSettings},'收起账号设置'),default:()=>h(_sfc_main$5,{browser:{uid:account.uid}})})});
const app=createApp(SettingsFixture);
`);
fixture=fixture.replace("app.mount('#native-panel');","app.mount('#native-panel');await nextTick();");
fixture=fixture.replace('<div id="browser-panel"><div class="arco-drawer" id="native-panel"></div></div>','<div id="native-panel"></div>');
fixture=fixture.replace('saveSettings:async request=>{','saveSettings:async request=>{const before=structuredClone(window.fixtureSettings);');
fixture=fixture.replace('window.fixtureSaves.push(structuredClone(request));return structuredClone(window.fixtureSettings);',"window.fixtureSaves.push(structuredClone(request));const modes=await fetch('/impact',{method:'POST',body:JSON.stringify({before,after:window.fixtureSettings})}).then(r=>r.json());if(modes.length)window.FusionRestartPrompts.request({uid:account.uid,modes});return structuredClone(window.fixtureSettings);");
fixture=fixture.replace('window.fixtureRemount();window.fixtureReady=true;',`
window.fixtureMode='browser';window.fixtureRestarts=[];window.fixturePid=1;
window.fixtureProcess={uid:account.uid,status:'launched'};
account.type='browser';store.render.browser.root={type:'folder',children:{fixture:account}};store.render.browser.currentBrowserUid=account.uid;store.render.setting={browser:{enableDialog:false},launchOptions:{executablePath:'fixture-chrome'},theme:{mode:'dark'}};store.render.scripts=[];window.store=store;window.xingchanBridge=bridge;
bridge.listStatus=async()=>({items:[{uid:account.uid,mode:window.fixtureMode==='xingchan'?'live':'unconnected',state:window.fixtureMode==='xingchan'?'running':'stopped',pid:window.fixturePid,enhanced:true}]});
const restartFixture=mode=>{if(window.fixtureRestartFail){window.fixtureRestartFail=false;throw Error('Fixture restart failure');}window.fixtureRestarts.push(mode);if(mode==='browser')window.fixtureProcess={uid:account.uid,status:'launched'};else window.fixturePid++;};
window.FusionWorkspace.state={native:{x:[window.fixtureProcess],f:{from:()=>window.fixtureMode==='browser'?window.fixtureProcess:null},B:{from:()=>({relaunch:()=>restartFixture('browser')})}}};
window.FusionWorkspace.isStarActive=()=>window.fixtureMode==='xingchan';window.FusionWorkspace.restart=()=>restartFixture('xingchan');
window.fixturePromptStates=[];const show=FusionDialogs.show;FusionDialogs.show=options=>{if(options.title==='配置已保存，需要重启生效')fixturePromptStates.push({selected:store.render.browser.currentBrowserUid,drawerVisible:!!document.querySelector('#browser-panel .arco-drawer')?.getClientRects().length});return show(options);};
window.FusionRestartPrompts.initialize();window.fixtureRemount();window.fixtureReady=true;
`);
fixture=fixture.replace('http.createServer((req,res)=>{','http.createServer(async(req,res)=>{');
fixture=fixture.replace("let data,type;",`let data,type;
 if(url.pathname==='/impact'){
  let body='';for await(const chunk of req)body+=chunk;const {before,after}=JSON.parse(body),policy=require('../src/fusion/restart-policy.cjs');
  const controller=s=>({getSettings:()=>({...s,ocsEnhancementsEnabled:s.ocsEnhancementsEnabled!==false,browserScript:s.browserScript||'ocs'}),aiConfigurations:()=>s.aiConfigurations||[],bankConfig:()=>({json:s.questionBankConfig||'[]'}),plainSecret:()=>''});
  res.setHeader('Content-Type','application/json');res.end(JSON.stringify(policy.affected(policy.snapshot(controller(before),'fixture'),policy.snapshot(controller(after),'fixture'))));return;
 }
`);
const checks=String.raw`
const result={passed:false,checks:[],pageErrors:[]};let browser;
(async()=>{try{
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const origin='http://127.0.0.1:'+server.address().port;
 browser=await chromium.launch({executablePath:path.join(runtime,'ocs-lab/resources/bin/chrome/chrome/chrome.exe'),headless:true,args:['--no-proxy-server']});
 const context=await browser.newContext({viewport:{width:1100,height:960}});await context.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());const page=await context.newPage();page.on('pageerror',e=>result.pageErrors.push(e.message));
 await page.goto(origin);await page.waitForFunction(()=>window.fixtureReady&&document.querySelector('[aria-label="OCS 增强"]')?.disabled===false);
 const ocs=page.getByRole('switch',{name:'OCS 增强',exact:true}),dialog=page.locator('.fusion-dialog-overlay [role="dialog"]');
 const noPrompt=async()=>{await page.waitForTimeout(600);assert.equal(await dialog.count(),0);};
 const reopen=async()=>{await page.evaluate(()=>fixtureOpenSettings());await ocs.waitFor();};
 const close=async()=>{await page.getByRole('button',{name:'收起账号设置',exact:true}).click();await page.locator('#browser-panel .arco-drawer').waitFor({state:'hidden'});};
 const closeAndPrompt=async()=>{await noPrompt();await close();await dialog.waitFor();};
 await ocs.uncheck();await page.waitForFunction(()=>fixtureSettings.ocsEnhancementsEnabled===false);await page.screenshot({path:path.join(record,'drawer-saved-without-prompt.png')});await closeAndPrompt();await page.getByRole('button',{name:'暂不重启',exact:true}).click();assert.deepEqual(await page.evaluate(()=>fixtureRestarts),[]);result.checks.push('account switch saves while drawer stays open; prompt waits until fully closed');
 await reopen();await ocs.check();await closeAndPrompt();await page.screenshot({path:path.join(record,'restart-prompt.png')});await page.getByRole('button',{name:'立即重启',exact:true}).click();await dialog.waitFor({state:'hidden'});assert.deepEqual(await page.evaluate(()=>fixtureRestarts),['browser']);result.checks.push('immediate restart after drawer closes still flushes saved settings');
 await reopen();await page.evaluate(()=>fixtureMode='xingchan');await page.locator('#bp-client-fingerprint > summary').click();const model=page.locator('[data-environment-field="model"]');await model.fill('Restart Fixture Model');await page.locator('#bp-client-fingerprint > summary').focus();await closeAndPrompt();await page.getByRole('button',{name:'立即重启',exact:true}).click();await dialog.waitFor({state:'hidden'});assert.deepEqual(await page.evaluate(()=>fixtureRestarts),['browser','xingchan']);result.checks.push('actual device field waits for closing and only restarts star');
 await reopen();await model.fill('Stopped During Dialog');await page.locator('#bp-client-fingerprint > summary').focus();await closeAndPrompt();await page.evaluate(()=>fixtureMode='none');await page.getByRole('button',{name:'立即重启',exact:true}).click();await dialog.waitFor({state:'hidden'});assert.equal(await page.evaluate(()=>fixtureRestarts.length),2);result.checks.push('stopped target is not relaunched by stale confirmation');
 await reopen();await ocs.uncheck();await page.waitForFunction(()=>fixtureSettings.ocsEnhancementsEnabled===false);await close();await noPrompt();result.checks.push('stopped accounts do not prompt after drawer closes');
 await reopen();await page.evaluate(()=>fixtureMode='browser');const playback=page.getByRole('switch',{name:'鼠标移出网页时继续播放'});await playback.check();await page.waitForFunction(()=>fixtureSettings.keepPlayingOnLeave===true);await close();await noPrompt();result.checks.push('live-applied playback setting does not prompt after closing');
 await reopen();await page.evaluate(()=>fixtureRestartFail=true);await ocs.check();await closeAndPrompt();await page.getByRole('button',{name:'立即重启',exact:true}).click();await page.getByRole('alert').filter({hasText:'未能重启'}).waitFor();assert.equal(await page.evaluate(()=>fixtureSettings.ocsEnhancementsEnabled),true);await page.getByRole('button',{name:'立即重启',exact:true}).click();await dialog.waitFor({state:'hidden'});result.checks.push('failed restart after closing remains retryable');
 await reopen();const count=await page.evaluate(()=>fixturePromptStates.length);await ocs.uncheck();await page.waitForFunction(()=>fixtureSettings.ocsEnhancementsEnabled===false);await ocs.check();await page.waitForFunction(()=>fixtureSettings.ocsEnhancementsEnabled===true);await ocs.uncheck();await page.waitForFunction(()=>fixtureSettings.ocsEnhancementsEnabled===false);await closeAndPrompt();await page.getByRole('button',{name:'暂不重启',exact:true}).click();await noPrompt();assert.equal(await page.evaluate(()=>fixturePromptStates.length),count+1);result.checks.push('several account edits produce one prompt on closing');
 await reopen();await ocs.check();await page.waitForFunction(()=>fixtureSettings.ocsEnhancementsEnabled===true);await noPrompt();await page.evaluate(()=>{fixtureCloseSettings();fixtureOpenSettings();});await noPrompt();await close();await dialog.waitFor();await page.getByRole('button',{name:'暂不重启',exact:true}).click();result.checks.push('rapid close and reopen retains pending notice until final close');
 await reopen();await page.evaluate(()=>holdNextSave=true);await ocs.uncheck();await page.waitForFunction(()=>saveHeld===true);await close();await noPrompt();await page.evaluate(()=>releaseSave());await dialog.waitFor();await page.getByRole('button',{name:'暂不重启',exact:true}).click();result.checks.push('save response arriving after drawer close still prompts once');
 await reopen();await close();await noPrompt();result.checks.push('opening and closing without changes does not prompt');
 assert((await page.evaluate(()=>fixturePromptStates)).every(x=>!x.selected&&!x.drawerVisible),'account restart dialogs must not overlap the drawer');
 await reopen();await page.evaluate(()=>{store.render.setting.browser.enableDialog=true;FusionRestartPrompts.nativeSaved(store);});await dialog.waitFor();assert.equal(await page.locator('#browser-panel .arco-drawer').isVisible(),true);await page.getByRole('button',{name:'暂不重启',exact:true}).click();await close();await page.evaluate(()=>{store.render.setting.theme.mode='light';FusionRestartPrompts.nativeSaved(store);});await noPrompt();result.checks.push('global settings keep their original prompt timing; theme changes do not prompt');
 assert.deepEqual(result.pageErrors,[]);result.passed=true;
 }catch(e){result.error=e.stack;process.exitCode=1;}finally{await browser?.close();await new Promise(r=>server.close(r));fs.writeFileSync(path.join(record,'result.json'),JSON.stringify(result,null,2));console.log(JSON.stringify({...result,record}));}
})();`;
new Function('require','__dirname','process','Buffer',fixture+checks)(require,__dirname,process,Buffer);
