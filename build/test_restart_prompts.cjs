'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {create,nativeSnapshot}=require('../src/fusion/restart-prompts.js');
const Policy=require('../src/fusion/restart-policy.cjs');
const wait=()=>new Promise(r=>setTimeout(r,25));
test('Electron renderer exposes the browser API even when CommonJS module exists',()=>{
 const vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
 const context=vm.createContext({module:{exports:{}}});
 vm.runInContext(fs.readFileSync(path.join(__dirname,'../src/fusion/restart-prompts.js'),'utf8'),context);
 assert.equal(typeof context.FusionRestartPrompts.initialize,'function');
 assert.equal(context.FusionRestartPrompts,context.module.exports);
});
function harness(){
 const h={live:[{uid:'a',mode:'browser',name:'合成账号 A',instance:1}],dialogs:[],calls:[],fail:new Set(),drawerOpen:false};
 h.coordinator=create({delay:1,defer:change=>change.accountSettings&&h.drawerOpen,targets:async changes=>h.live.filter(x=>changes.some(c=>c.allBrowsers&&x.mode==='browser'||c.uid===x.uid&&c.modes.includes(x.mode))),flush:async()=>h.calls.push('save'),restart:async item=>{h.calls.push(item.uid);if(h.fail.has(item.uid))throw Error('fixture');h.live.find(x=>x.uid===item.uid).instance++;},open:options=>new Promise(resolve=>h.dialogs.push({...options,resolve})),onError:error=>h.calls.push(error.message)});
 h.answer=async index=>{const dialog=h.dialogs.at(-1);await dialog.onAction(index);dialog.resolve({response:index});await wait();};return h;
}
test('defer keeps the persisted configuration and does not restart',async()=>{const h=harness();h.coordinator.request({uid:'a',modes:['browser']});await wait();assert.deepEqual(h.dialogs[0].buttons,['暂不重启','立即重启']);assert.equal(h.dialogs[0].defaultId,0);await h.answer(0);assert.deepEqual(h.calls,[]);h.coordinator.dispose();});
test('immediate restart flushes saves first and only restarts affected live accounts',async()=>{const h=harness();h.live.push({uid:'b',mode:'browser',name:'B',instance:2});h.coordinator.request({uid:'a',modes:['browser']});await wait();await h.answer(1);assert.deepEqual(h.calls,['save','a']);h.coordinator.dispose();});
test('stopped or replaced instances cannot be started by a stale dialog',async()=>{for(const replacement of [[],[{uid:'a',mode:'browser',name:'A',instance:2}]]){const h=harness();h.coordinator.request({uid:'a',modes:['browser']});await wait();h.live=replacement;await h.answer(1);assert.deepEqual(h.calls,['save']);h.coordinator.dispose();}});
test('rapid changes coalesce and stopped accounts produce no restart dialog',async()=>{const h=harness();for(let i=0;i<4;i++)h.coordinator.request({uid:'a',modes:['browser']});await wait();assert.equal(h.dialogs.length,1);await h.answer(0);h.coordinator.request({uid:'stopped',modes:['browser']});await wait();assert.equal(h.dialogs.length,1);h.coordinator.dispose();});
test('restart failure remains retryable without restarting successful accounts again',async()=>{const h=harness();h.live.push({uid:'b',mode:'browser',name:'B',instance:2});h.fail.add('b');h.coordinator.request({allBrowsers:true});await wait();await assert.rejects(h.answer(1),/B的浏览器未能重启/);h.fail.clear();await h.answer(1);assert.deepEqual(h.calls,['save','a','b','save','b']);h.coordinator.dispose();});
test('save failure prevents any restart',async()=>{let restart=0,dialog;const c=create({delay:1,targets:async()=>[{uid:'a',mode:'xingchan',name:'A',instance:1}],flush:async()=>{throw Error('保存失败');},restart:()=>restart++,open:async options=>{dialog=options;}});c.request({uid:'a',modes:['xingchan']});await wait();await assert.rejects(dialog.onAction(1),/保存失败/);assert.equal(restart,0);c.dispose();});
test('account changes coalesce until the settings drawer closes',async()=>{
 const h=harness();h.drawerOpen=true;for(let i=0;i<3;i++)h.coordinator.request({uid:'a',modes:['browser'],accountSettings:true});
 h.coordinator.resume();await wait();assert.equal(h.dialogs.length,0);
 h.drawerOpen=false;h.coordinator.resume();h.coordinator.resume();await wait();assert.equal(h.dialogs.length,1);
 await h.answer(0);await wait();assert.equal(h.dialogs.length,1);h.coordinator.dispose();
});
test('global changes still prompt while account changes are deferred',async()=>{
 const h=harness();h.drawerOpen=true;h.coordinator.request({uid:'a',modes:['browser'],accountSettings:true});h.coordinator.request({allBrowsers:true});
 await wait();assert.equal(h.dialogs.length,1);await h.answer(0);h.drawerOpen=false;h.coordinator.resume();await wait();assert.equal(h.dialogs.length,2);await h.answer(0);h.coordinator.dispose();
});
test('stopped accounts need no prompt when their drawer closes',async()=>{
 const h=harness();h.drawerOpen=true;h.coordinator.request({uid:'a',modes:['browser'],accountSettings:true});h.live=[];h.drawerOpen=false;h.coordinator.resume();await wait();assert.equal(h.dialogs.length,0);h.coordinator.dispose();
});
test('reopening the drawer while status loads defers the pending dialog again',async()=>{
 let drawerOpen=false,release,dialogCount=0;const c=create({delay:1,defer:change=>change.accountSettings&&drawerOpen,targets:()=>new Promise(resolve=>{release=()=>resolve([{uid:'a',mode:'browser',name:'A',instance:1}]);}),flush:async()=>{},restart:async()=>{},open:async()=>{dialogCount++;}});
 c.request({uid:'a',modes:['browser'],accountSettings:true});await wait();drawerOpen=true;release();await wait();assert.equal(dialogCount,0);
 drawerOpen=false;c.resume();await wait();release();await wait();assert.equal(dialogCount,1);c.dispose();
});
const base=()=>({browser:'browser1',identity:'identity1',starMode:true,star:'star1',answers:'answers1'});
test('restart policy distinguishes browser-only, star-only and live-applied answers',()=>{const p=base();assert.deepEqual(Policy.affected(p,{...p,browser:'b2'}),['browser']);assert.deepEqual(Policy.affected(p,{...p,star:'s2'}),['xingchan']);assert.deepEqual(Policy.affected(p,{...p,answers:'a2'},{answerSettingsApplied:true}),[]);assert.deepEqual(Policy.affected(p,{...p,answers:'a2'},{answerSettingsApplied:false}),['xingchan']);assert.deepEqual(Policy.affected(p,p),[]);});
test('official star ignores enhanced-only settings but mode or identity changes still apply',()=>{const p=base();assert.deepEqual(Policy.affected(p,{...p,star:'s2',answers:'a2'},{enhanced:false}),[]);assert.deepEqual(Policy.affected(p,{...p,starMode:false},{enhanced:false}),['xingchan']);assert.deepEqual(Policy.affected(p,{...p,identity:'i2'},{enhanced:false}),['xingchan']);});
function store(){
 const account={type:'browser',uid:'a',name:'A',cachePath:'cache/a',playwrightScripts:[{name:'login',configs:{username:{value:'fixture'},browserName:{value:'A'}}}]};
 return {paths:{extensionsFolder:'extensions'},render:{setting:{launchOptions:{executablePath:'chrome'},browser:{enableDialog:false},theme:{mode:'dark'}},scripts:[],browser:{root:{type:'folder',children:{a:account}}}}};
}
test('native fingerprints ignore theme, names and history, but detect launch settings and login edits',()=>{const s=store(),before=nativeSnapshot(s);s.render.setting.theme.mode='light';s.render.browser.root.children.a.name='Renamed';s.render.browser.root.children.a.histories=[{time:1}];s.render.browser.root.children.a.playwrightScripts[0].configs.browserName.value='Renamed';assert.deepEqual(nativeSnapshot(s),before);s.render.browser.root.children.a.playwrightScripts[0].configs.username.value='changed';assert.notEqual(nativeSnapshot(s).accounts.a,before.accounts.a);s.render.setting.launchOptions.executablePath='other';assert.notEqual(nativeSnapshot(s).global,before.global);});
test('user script changes are detected, managed OCS generated paths do not trigger automatic prompts',()=>{const s=store(),before=nativeSnapshot(s);s.render.scripts.push({id:'ocs',fusionOcsManaged:true,url:'generated'});assert.deepEqual(nativeSnapshot(s),before);s.render.scripts.push({id:'extra',url:'fixture.user.js',enable:true});assert.notEqual(nativeSnapshot(s).global,before.global);});
