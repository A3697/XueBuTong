'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {OcsPluginManager,accountEnhancement}=require('../src/fusion/ocs-plugin-manager.cjs'),Adapter=require('../src/fusion/ocs-enhancement.cjs'),Shared=require('../src/fusion/browser-answer-settings.cjs'),LocalScripts=require('../src/ocs-app/lib/src/local-userscripts.js');
const source=path.resolve(__dirname,'..'),sourceBaseline=fs.readFileSync(path.join(source,'assets/defaults/ocs.upstream.user.js')),original=fs.readFileSync(path.join(__dirname,'fixtures/ocs-5.4.2.upstream.user.js')),legacy=fs.readFileSync(path.join(__dirname,'fixtures/ocs-5.4.0.upstream.user.js'));
const candidate=(version,conflict=false)=>Buffer.from(original.toString().replace(/^\/\/\s*@version\s+\d+\.\d+\.\d+\s*$/m,'// @version '+version).replace(conflict?'headers: Object.keys(headers).length ? headers : void 0,':'__nonexistent__',conflict?'headers: headers,':'__nonexistent__'));
const official565=fs.readFileSync(path.join(__dirname,'fixtures/ocs-5.6.5.upstream.user.js'));
const official568=fs.readFileSync(path.join(__dirname,'fixtures/ocs-5.6.8.upstream.user.js'));
const official580=fs.readFileSync(path.join(__dirname,'fixtures/ocs-5.8.0.upstream.user.js'));
const official581=fs.readFileSync(path.join(__dirname,'fixtures/ocs-5.8.1.upstream.user.js'));
const official590=fs.readFileSync(path.join(__dirname,'fixtures/ocs-5.9.0.upstream.user.js'));
const baselineVersion=Adapter.metadata(sourceBaseline).version;
function fixture(t,fetchBytes,baseline=original){
 const root=fs.mkdtempSync(path.join(__dirname,'.ocs-plugins-'));t.after(()=>{assert(path.resolve(root).startsWith(__dirname+path.sep));fs.rmSync(root,{recursive:true,force:true});});
 fs.mkdirSync(path.join(root,'assets/defaults'),{recursive:true});for(const file of ['ocs.upstream.user.js','ocs-script.json','ocs-adapter.json'])fs.copyFileSync(path.join(source,'assets/defaults',file),path.join(root,'assets/defaults',file));
 if(baseline!==sourceBaseline){const info=Adapter.metadata(baseline),file=path.join(root,'assets/defaults/ocs-script.json'),manifest=JSON.parse(fs.readFileSync(file,'utf8'));fs.writeFileSync(path.join(root,'assets/defaults/ocs.upstream.user.js'),baseline);Object.assign(manifest,{upstreamSha256:info.sha256,upstreamVersion:info.version});manifest.metadata.version=info.version;fs.writeFileSync(file,JSON.stringify(manifest));}
 const render={setting:{},scripts:[{id:1,enable:true,fusionBundled:true,info:{code_url:path.join(root,'assets/defaults/ocs.user.js')}}]};
 const manager=new OcsPluginManager(root,{fetchBytes,now:()=>1890000000000});manager.reconcile(render);return {root,render,manager};
}

for(const [version,official] of [['5.6.5',official565],['5.6.8',official568],['5.8.0',official580],['5.8.1',official581],['5.9.0',official590],['5.10.7',sourceBaseline]]) {
test('verified '+version+' adapter preserves upstream bytes and rejects changed contracts',()=>{
 const expected=JSON.parse(fs.readFileSync(path.join(__dirname,'fixtures/ocs-'+version+'.upstream.json')));
 assert.equal(Adapter.hash(official),expected.sha256);
 const managed=Adapter.compose(official,{root:source}),plain=Adapter.compose(official,{root:source,enhanced:false});
 assert.equal(managed.version,version);assert.match(managed.code,/fusion-managed-note/);assert.match(managed.code,/if \(!accountSync && lastMd5\)/);
 for(const feature of ['fusionExplicitMiss','fusionOptions','withHeaders','fusion.chapterDefaultApplied','XBTExtraTasks'])assert(managed.code.includes(feature),feature+' must remain adapted');
 assert(!plain.code.includes('fusion-managed-note'));assert(plain.code.includes('配置同步冲突'));
 const broken=Buffer.from(official.toString().replace('headers: Object.keys(headers).length ? headers : void 0,','headers: headers,'));
 assert.throws(()=>Adapter.compose(broken,{root:source}),e=>e.code==='OCS_ADAPTER_CONFLICT');
 assert.equal(Adapter.hash(official),expected.sha256);
});

test(version+' repair keeps an existing update pause until an explicit resume',async t=>{
 const {root,render,manager}=fixture(t,async()=>official);manager.data.locked=true;manager.save();manager.change(render,{autoUpdate:false});
 await manager.check(render);assert.equal(manager.status(render).locked,true);assert.equal(manager.status(render).compatible.version,'5.4.2');assert.match(manager.status(render).lockReason,/已通过增强兼容检查/);
 assert.equal(manager.status(render).preferences.autoUpdate,false);assert.equal(manager.status(render).latest.version,version);
 manager.change(render,{resumeUpdates:true});await manager.check(render);
 assert.equal(manager.status(render).locked,false);assert.equal(manager.status(render).compatible.version,version);
 assert.equal(manager.forAccount(render,{uid:'enhanced',enhanced:true}).runtime.version,version);
 manager.reportConflict(render,{upstreamSha256:Adapter.hash(official),reason:'synthetic runtime failure'});
 assert.equal(manager.status(render).locked,true);assert.equal(manager.status(render).compatible.version,'5.4.2');
 assert.equal(Adapter.hash(fs.readFileSync(path.join(root,'bridge-data/ocs-scripts',Adapter.hash(official)+'.upstream.user.js'))),Adapter.hash(official));
});
}

test('verified offline baseline upgrades locked installations without resuming automatic updates or changing account choices',t=>{
 const {root,render,manager}=fixture(t,()=>{throw Error('An offline upgrade must not download');});
 manager.data.locked=true;manager.data.lockReason='previous adapter conflict';manager.save();manager.change(render,{autoUpdate:false,selected:'compatible'});
 const previousPreferences=structuredClone(render.setting.fusionOcsPlugins);
 for(const file of ['ocs.upstream.user.js','ocs-script.json'])fs.copyFileSync(path.join(source,'assets/defaults',file),path.join(root,'assets/defaults',file));
 const upgraded=new OcsPluginManager(root);upgraded.reconcile(render);const state=upgraded.status(render);
 assert.equal(state.compatible.version,baselineVersion);assert.equal(state.latest.version,baselineVersion);assert.equal(state.previous.version,'5.4.2');assert.equal(state.locked,true);
 assert.deepEqual(state.preferences,previousPreferences);
 assert.equal(upgraded.forAccount(render,{uid:'enhanced',enhanced:true}).runtime.version,baselineVersion);
 assert.equal(upgraded.forAccount(render,{uid:'official',enhanced:false}).runtime.version,baselineVersion);
 assert.equal(upgraded.forAccount(render,{uid:'official',enhanced:false}).runtime.enhanced,false);
 assert.equal(Adapter.hash(upgraded.raw(state.previous)),Adapter.hash(original));
 upgraded.reportConflict(render,{upstreamSha256:state.compatible.sha256,reason:'synthetic missing browser contract after baseline upgrade'});
 const restarted=new OcsPluginManager(root);restarted.reconcile(render);const recovered=restarted.status(render);
 assert.equal(recovered.compatible.version,'5.4.2');assert.equal(recovered.latest.version,baselineVersion);assert.equal(recovered.locked,true);
 assert.equal(recovered.bundledBaselineSha256,Adapter.hash(sourceBaseline));assert.deepEqual(recovered.preferences,previousPreferences);
 assert.equal(restarted.forAccount(render,{uid:'enhanced',enhanced:true}).runtime.version,'5.4.2');
});
test('a repaired bundled baseline resumes checks only when the user already enabled automatic updates',t=>{
 const {root,render,manager}=fixture(t);manager.data.locked=true;manager.data.lockReason='增强插件与 OCS 5.8.1 不兼容（compat-02）';manager.save();
 assert.equal(render.setting.fusionOcsPlugins.autoUpdate,true);
 for(const file of ['ocs.upstream.user.js','ocs-script.json'])fs.copyFileSync(path.join(source,'assets/defaults',file),path.join(root,'assets/defaults',file));
 const upgraded=new OcsPluginManager(root);upgraded.reconcile(render);
 assert.equal(upgraded.status(render).locked,false);assert.equal(upgraded.status(render).compatible.version,baselineVersion);
 upgraded.reportConflict(render,{upstreamSha256:Adapter.hash(sourceBaseline),reason:'real new failure'});
 const restarted=new OcsPluginManager(root);restarted.reconcile(render);assert.equal(restarted.status(render).locked,true);assert.equal(restarted.status(render).compatible.version,'5.4.2');
});

test('5.8.1 keeps upstream menu, media/PDF and settings changes in both modes and rejects ambiguous anchors',()=>{
 const raw=official581.toString().replace(/\r\n/g,'\n');
 const adapter=JSON.parse(fs.readFileSync(path.join(source,'assets/defaults/ocs-adapter.json'),'utf8'));
 const patches=adapter.versions[adapter.versionAliases['5.8.1']];
 assert.equal(patches.length,31);
 for(const enhanced of [true,false]){
  const {code}=Adapter.compose(official581,{root:source,enhanced});
  assert.match(code,/name: "📁 菜单管理"[\s\S]{0,140}async onactive\(\)/);
  assert(code.includes('hikev2_polymas_type'));
  assert(code.includes('label: "提交方式（提交率）"'));
 }
 const sync=patches.find(p=>p.id==='compat-02');
 assert.throws(()=>Adapter.compose(Buffer.from(raw+'\n/*'+sync.before+'*/'),{root:source}),e=>e.code==='OCS_ADAPTER_CONFLICT'&&e.patch===sync.id);
});
test('current release restores a cached compat-02 conflict offline, but retains opt-out and runtime rollback',async t=>{
 for(const cause of ['conflict','opt-out','runtime-conflict','unknown']){
  const {root,render,manager}=fixture(t,async()=>sourceBaseline,official580);
  const latest=Adapter.metadata(sourceBaseline);
  manager.saveRaw(sourceBaseline,latest);manager.data.latest=latest;
  if(cause==='runtime-conflict'){
   await manager.check(render);
   manager.reportConflict(render,{upstreamSha256:latest.sha256,reason:'synthetic missing API'});
   await manager.check(render);
  }else{
   manager.data.locked=true;
   manager.data.lockReason=cause==='unknown'?'保留手动暂停':'增强插件与 OCS 5.8.1 不兼容（compat-02）';
   manager.save();
   if(cause==='opt-out')manager.change(render,{autoUpdate:false});
  }
  for(const name of ['ocs.upstream.user.js','ocs-script.json'])fs.copyFileSync(path.join(source,'assets/defaults',name),path.join(root,'assets/defaults',name));
  for(let restart=0;restart<2;restart++){
   const next=new OcsPluginManager(root,{fetchBytes:()=>assert.fail('no network during repair')});
   const state=next.reconcile(render);
   assert.equal(state.latest.version,baselineVersion);
   assert.equal(state.locked,cause!=='conflict',cause);
   assert.equal(state.preferences.autoUpdate,cause!=='opt-out');
   assert.equal(next.forAccount(render,{uid:'enhanced',enhanced:true}).runtime.version,cause==='runtime-conflict'?'5.8.0':baselineVersion);
   assert.equal(state.history.filter(item=>item.kind==='repaired').length,cause==='conflict'?1:0);
   if(cause==='conflict')assert.equal(state.lockReason,undefined);
  }
 }
});
test('enhancements reject an unreviewed version even when all older anchors still match',()=>{
 assert.throws(()=>Adapter.compose(candidate('9.9.9'),{root:source}),e=>e.code==='OCS_ADAPTER_CONFLICT'&&e.patch==='version');
});
for(const [version,bytes] of [['5.9.0',official590],['5.10.7',sourceBaseline]]){
 test(version+' rejects ambiguous settings and submission guards independently',()=>{
  const patches=Adapter.patchesFor(require('../assets/defaults/ocs-adapter.json'),version);
  assert.equal(patches.length,version==='5.9.0'?32:31);
  for(const id of ['compat-08','compat-09','supplemental-task-no-miss-submit']){
   const patch=patches.find(item=>item.id===id);
   const duplicate=Buffer.from(bytes.toString()+'\n/*'+patch.before+'*/');
   assert.throws(()=>Adapter.compose(duplicate,{root:source}),e=>e.code==='OCS_ADAPTER_CONFLICT'&&e.patch===id);
  }
 });
}
test('offline repair of a cached 5.9.0 conflict preserves the last working 5.8.1 for rollback',t=>{
 const {root,render,manager}=fixture(t,undefined,official581);
 const latest=Adapter.metadata(official590);
 manager.saveRaw(official590,latest);
 Object.assign(manager.data,{latest,locked:true,lockReason:'增强插件与 OCS 5.9.0 不兼容（compat-08）'});
 manager.save();
 for(const name of ['ocs.upstream.user.js','ocs-script.json'])fs.copyFileSync(path.join(source,'assets/defaults',name),path.join(root,'assets/defaults',name));
 const next=new OcsPluginManager(root,{fetchBytes:()=>assert.fail('offline upgrade')});
 const state=next.reconcile(render);
 assert.equal(state.latest.version,baselineVersion);assert.equal(state.compatible.version,baselineVersion);
 assert.equal(state.previous.version,'5.8.1');assert.equal(state.locked,false);
 assert.equal(state.lastCheck,0);assert.equal(next.forAccount(render,{uid:'enhanced',enhanced:true}).runtime.version,baselineVersion);
});
test('a reused official runtime still checks both stored digests and repairs only the generated copy',t=>{
 const {render,manager}=fixture(t,undefined,sourceBaseline);
 const state=manager.status(render),runtime=state.runtime;
 fs.writeFileSync(runtime.file,'tampered');
 manager.reconcile(render);
 assert.equal(Adapter.hash(fs.readFileSync(runtime.file)),runtime.hash);
 fs.writeFileSync(path.join(manager.dir,state.latest.sha256+'.upstream.user.js'),'tampered');
 assert.throws(()=>manager.reconcile(render),/校验/);
});
test('an incomplete adapter upgrade retains 5.8.0 until the bundled source passes all checks',t=>{
 const {root,render}=fixture(t,undefined,official580);
 const defaults=path.join(root,'assets/defaults');
 for(const name of ['ocs.upstream.user.js','ocs-script.json'])fs.copyFileSync(path.join(source,'assets/defaults',name),path.join(defaults,name));
 const file=path.join(defaults,'ocs-adapter.json'),adapter=JSON.parse(fs.readFileSync(file,'utf8'));
 delete adapter.versionAliases[baselineVersion];
 fs.writeFileSync(file,JSON.stringify(adapter));
 const incomplete=new OcsPluginManager(root);
 const state=incomplete.reconcile(render);
 assert.equal(state.locked,true);assert.match(state.lockReason,/5\.10\.7 不兼容（未适配版本）/);
 assert.equal(state.latest.version,baselineVersion);assert.equal(state.compatible.version,'5.8.0');
 assert.equal(incomplete.forAccount(render,{uid:'safe',enhanced:true}).runtime.version,'5.8.0');
 fs.copyFileSync(path.join(source,'assets/defaults/ocs-adapter.json'),file);
 const repaired=new OcsPluginManager(root).reconcile(render);
 assert.equal(repaired.locked,false);assert.equal(repaired.compatible.version,baselineVersion);
 assert.equal(repaired.previous.version,'5.8.0');
});
test('official bytes stay intact and independently controlled runtime preserves every adaptation',t=>{
 const {root,render,manager}=fixture(t);const originalHash=Adapter.hash(original);assert.equal(originalHash,'f710b9b090a7be815570cae04f3309cc9c7f2ce736e2acf4e936ce54d9f4da2e');assert.equal(Adapter.metadata(original).version,'5.4.2');assert.equal(Adapter.hash(legacy),'3aa9cf73a557647302ba04ac4715969c464cba83d9f85294e1e1421e6bcbf810');
 const selected=manager.forAccount(render,{uid:'enhanced_a',enhanced:true});const enhanced=fs.readFileSync(selected.runtime.file,'utf8');assert(enhanced.includes('fusionExplicitMiss'));assert(enhanced.includes('fusionOptions'));assert(enhanced.includes('fusion-managed-note'));assert(enhanced.includes('withHeaders'));assert(enhanced.includes('fusion.chapterDefaultApplied'));
 const plain=manager.forAccount(render,{uid:'official_b',enhanced:false}),rawRuntime=fs.readFileSync(plain.runtime.file,'utf8');assert(!rawRuntime.includes('const managedAnswers='));assert(!rawRuntime.includes('fusion-managed-note'));assert.equal(plain.runtime.enhanced,false);assert.notEqual(plain.runtime.file,selected.runtime.file);
 assert.equal(render.scripts.length,1);assert.equal(Adapter.hash(fs.readFileSync(path.join(root,'assets/defaults/ocs.upstream.user.js'))),originalHash);assert.equal(selected.scripts[0].fusionRuntime.enhanced,true);assert.equal(render.scripts[0].fusionRuntime.enhanced,false);
});
test('compatible official update is accepted and an incompatible latest is kept without replacing compatible runtime',async t=>{
 let bytes=original;const {root,render,manager}=fixture(t,async()=>bytes,legacy);
 await manager.check(render);assert.equal(manager.status(render).compatible.version,'5.4.2');assert.equal(manager.status(render).previous.version,'5.4.0');
 bytes=candidate('5.5.0',true);await manager.check(render);const state=manager.status(render);assert.equal(state.latest.version,'5.5.0');assert.equal(state.compatible.version,'5.4.2');assert.equal(state.locked,true);assert.equal(state.runtime.version,'5.4.2');assert(fs.existsSync(path.join(root,'bridge-data/ocs-scripts',state.latest.sha256+'.upstream.user.js')));
 const restored=new OcsPluginManager(root,{fetchBytes:()=>{throw Error('Locked updater must not access network');},now:()=>1990000000000});await restored.check(render,{automatic:true});assert.equal(restored.status(render).locked,true);
 manager.change(render,{selected:'latest'});assert.equal(render.setting.fusionOcsPlugins.enhanced,true,'legacy migration value must not be changed by version selection');assert.equal(manager.status(render).runtime.version,'5.5.0');assert.equal(render.scripts.length,1);
 assert.equal(manager.forAccount(render,{uid:'a',enhanced:true}).runtime.version,'5.4.2');assert.equal(manager.forAccount(render,{uid:'b',enhanced:false}).runtime.version,'5.5.0');assert.equal(render.setting.fusionOcsPlugins.selected,'latest');
});
test('network failure does not count as plugin conflict, concurrent checks share one download',async t=>{
 let calls=0;const {render,manager}=fixture(t,async()=>{calls++;throw Error('fixture offline');});await Promise.all([manager.check(render),manager.check(render)]);assert.equal(calls,1);assert.equal(manager.status(render).locked,false);assert.equal(manager.status(render).runtime.version,'5.4.2');assert.equal(manager.status(render).history[0].kind,'network');
});

test('a stale official CDN response never downgrades the verified bundled version or account runtime',async t=>{
 const {render,manager}=fixture(t,async()=>official565,official568);
 const before=manager.status(render);await manager.check(render);const after=manager.status(render);
 assert.equal(after.latest.version,'5.6.8');assert.equal(after.compatible.version,'5.6.8');
 assert.equal(after.latest.sha256,before.latest.sha256);assert.equal(after.compatible.sha256,before.compatible.sha256);
 assert.equal(after.locked,false);assert.equal(after.history[0].kind,'stale');
 for(const enhanced of [true,false])assert.equal(manager.forAccount(render,{uid:enhanced?'enhanced':'official',enhanced}).runtime.version,'5.6.8');
});
test('runtime contract failure rolls back only the affected version and survives restart',async t=>{
 const {root,render,manager}=fixture(t,async()=>original,legacy);await manager.check(render);const id=manager.status(render).compatible.sha256;
 manager.reportConflict(render,{upstreamSha256:'0'.repeat(64)});assert.equal(manager.status(render).locked,false);
 manager.reportConflict(render,{upstreamSha256:id,reason:'fixture missing API'});assert.equal(manager.status(render).runtime.version,'5.4.0');assert.equal(manager.status(render).locked,true);
 const next=new OcsPluginManager(root);next.reconcile(render);assert.equal(next.status(render).runtime.version,'5.4.0');assert.equal(next.status(render).latest.version,'5.4.2');
});
test('disabled automatic checks and removed or custom scripts are respected',async t=>{
 const {render,manager}=fixture(t,()=>{throw Error('No automatic fetch expected');});manager.change(render,{autoUpdate:false});await manager.check(render,{automatic:true});assert.equal(manager.status(render).lastCheck,0);
 const custom={id:2,url:'custom.user.js',enable:false};render.scripts=[custom];manager.reconcile(render);assert.deepEqual(render.scripts,[custom]);assert.equal(manager.status(render).installed,false);
});

test('automatic-install off pauses updates, and selecting a plugin reenables only one OCS runtime',async t=>{
 const {render,manager}=fixture(t,()=>{throw Error('Disabled installer must not fetch');});
 manager.change(render,{autoInstall:false});await manager.check(render,{automatic:true});assert.equal(manager.status(render).lastCheck,0);
 render.scripts.push({...render.scripts[0],id:2,enable:true},{id:3,enable:true,info:{name:'OCS 网课助手',code_url:'custom.user.js'}});
 manager.change(render,{selected:'compatible'});assert.equal(render.scripts.filter(s=>s.fusionOcsManaged).length,1);assert.equal(render.scripts.filter(s=>s.enable!==false).length,1);assert.equal(manager.status(render).autoInstall,true);
 const exported=JSON.parse(JSON.stringify(render));assert.throws(()=>manager.change(exported,{enhanced:false}),/账号设置/);manager.forAccount(exported,{uid:'a',enhanced:false});assert.equal(exported.setting.fusionOcsPlugins.enhanced,true);assert.equal(exported.scripts.filter(s=>s.enable!==false).length,1);
});
test('disabling enhancement restores original per-browser settings; reenabling takes a new snapshot',()=>{
 const values=new Map([['common.settings.upload',60],['common.settings.answererWrappers',[{name:'own bank'}]],['common.settings.work-when-no-job',false],['cx.new.study.enableChapterTest',true]]);
 const context={GM_getValue:(k,d)=>values.has(k)?values.get(k):d,GM_setValue:(k,v)=>values.set(k,v),GM_deleteValue:k=>values.delete(k),GM_listValues:()=>[...values.keys()],console};vm.createContext(context);
 const run=enabled=>vm.runInContext(Adapter.settingsLifecycle(enabled),context);
 run(true);values.set('common.settings.upload',80);values.set('common.settings.answererWrappers',[{fusionManaged:true}]);values.set('common.settings.work-when-no-job',true);values.set('cx.new.study.enableChapterTest',false);values.set('fusion.chapterDefaultApplied',true);values.set('fusion.managedAnswers',true);run(true);run(false);
 assert.equal(values.get('common.settings.upload'),60);assert.deepEqual(values.get('common.settings.answererWrappers'),[{name:'own bank'}]);assert.equal(values.get('common.settings.work-when-no-job'),false);assert.equal(values.get('cx.new.study.enableChapterTest'),true);assert(!values.has('fusion.managedAnswers'));assert(!values.has('fusion.chapterDefaultApplied'));assert(!values.has('fusion.enhancement.originalSettings.v1'));
 values.set('common.settings.upload',70);run(true);values.set('common.settings.upload',90);run(false);assert.equal(values.get('common.settings.upload'),70);
});
test('AI-only counts as a usable source; incomplete and disabled providers do not',()=>{
 const profile={ai:{type:'openai',baseUrl:'https://example.test/v1',model:'test-model'},secrets:{aiKey:'fixture-present'}};const methods=[{id:'xingchan-ai',enabled:true}];
 Shared.install({plainSecret:(uid,key)=>key==='aiKey'?profile.secrets.aiKey||'':'',data:{profiles:{a:profile}},bankConfig:()=>({banks:[]}),getSettings:()=>({searchMethods:methods})});const secret='fixture',query={uid:'a',configKey:Shared.capability(secret,'a')};
 assert.equal(Shared.read(query,secret,{}).store['fusion.hasUsableAnswerSource'],true);
 delete profile.secrets.aiKey;assert.equal(Shared.read(query,secret,{}).store['fusion.hasUsableAnswerSource'],false);
 profile.ai.type='ollama';assert.equal(Shared.read(query,secret,{}).store['fusion.hasUsableAnswerSource'],true);
 methods[0].enabled=false;assert.equal(Shared.read(query,secret,{}).store['common.settings.answererWrappers'].length,0);
 assert.deepEqual(Shared.read({...query,ocsMode:'official'},secret,{}),{enabled:false,store:{}});
});
test('account overrides preserve legacy migration defaults without changing another account',t=>{
 const {render,manager}=fixture(t);render.setting.fusionOcsPlugins.enhanced=false;
 assert.equal(accountEnhancement({},render.setting.fusionOcsPlugins),false);assert.equal(accountEnhancement({ocsEnhancementsEnabled:true},render.setting.fusionOcsPlugins),true);assert.equal(accountEnhancement({ocsEnhancementsEnabled:false},{enhanced:true}),false);
 const before=JSON.stringify(render),a=manager.forAccount(render,{uid:'account_a',profile:{ocsEnhancementsEnabled:true}}),b=manager.forAccount(render,{uid:'account_b',profile:{}});
 assert.equal(a.enhanced,true);assert.equal(b.enhanced,false);assert.notEqual(a.runtime.hash,b.runtime.hash);assert.equal(JSON.stringify(render),before);
 assert.throws(()=>manager.forAccount(render,{uid:'../other',enhanced:true}),/账号标识/);assert.throws(()=>manager.forAccount(render,{uid:'a',enhanced:'false'}),/开关格式/);
});
test('worker validates per-account runtime identity and keeps independent update receipts',t=>{
 const {root,render,manager}=fixture(t),a=manager.forAccount(render,{uid:'a',enhanced:true}),b=manager.forAccount(render,{uid:'b',enhanced:false});
 const args=selection=>({root,userDataDir:path.join(root,'profiles',selection.uid),userscripts:selection.scripts.filter(s=>s.enable).map(s=>s.info.code_url),serverPort:18539,authToken:'fixture-token',uid:selection.uid,accountRuntime:selection});
 const updateA=LocalScripts.bundledUpdate(args(a)),updateB=LocalScripts.bundledUpdate(args(b));assert.equal(updateA.enhanced,true);assert.equal(updateB.enhanced,false);assert.notEqual(updateA.receipt,updateB.receipt);assert.equal(updateA.force,true);assert.equal(updateB.force,true);
 LocalScripts.confirmBundledUpdate(updateA);assert.equal(LocalScripts.bundledUpdate(args(a)).force,false);assert.equal(LocalScripts.bundledUpdate(args(b)).force,true);
 assert.throws(()=>LocalScripts.bundledUpdate({...args(a),uid:'b'}),/账号运行配置/);assert.throws(()=>LocalScripts.bundledUpdate({...args(a),accountRuntime:{...a,enhanced:false}}),/身份校验/);assert.throws(()=>LocalScripts.bundledUpdate({...args(a),accountRuntime:{...a,runtime:b.runtime}}),/脚本选择/);
 manager.change(render,{autoInstall:false});const disabled=manager.forAccount(render,{uid:'a',enhanced:true});assert.equal(disabled.runtime,null);assert.equal(LocalScripts.bundledUpdate(args(disabled)),null);
});
test('runtime conflict leaves official account version selection unchanged',async t=>{
 const {render,manager}=fixture(t,async()=>original,legacy);await manager.check(render);manager.change(render,{selected:'latest'});
 const first=manager.forAccount(render,{uid:'enhanced',enhanced:true});manager.reportConflict(render,{upstreamSha256:first.runtime.upstreamSha256,reason:'fixture'});
 assert.equal(manager.forAccount(render,{uid:'enhanced',enhanced:true}).runtime.version,'5.4.0');assert.equal(manager.forAccount(render,{uid:'official',enhanced:false}).runtime.version,'5.4.2');assert.equal(render.setting.fusionOcsPlugins.selected,'latest');assert.equal(manager.status(render).locked,true);
});
test('disabled account cannot receive managed answers even from an older enhanced page',async()=>{
 const profile={};Shared.install({data:{profiles:{a:profile}},ocsEnhancementsEnabled:()=>false,bankConfig:()=>{throw Error('Disabled mode must not read providers');}});const secret='fixture',query={uid:'a',configKey:Shared.capability(secret,'a')};
 assert.deepEqual(Shared.read(query,secret,{'common.settings.upload':80}),{enabled:false,store:{}});await assert.rejects(()=>Shared.answer(query,secret,{question:{title:'fixture'}}),/已关闭 OCS 增强/);
});
