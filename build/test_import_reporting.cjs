'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const Merge=require('../src/fusion/config-merge.cjs'),{ConfigTransfer}=require('../src/fusion/config-transfer.cjs');
const copy=value=>structuredClone(value),account=(uid,notes='')=>({uid,type:'browser',parent:'root',name:uid,notes,tags:[],histories:[],playwrightScripts:[],cachePath:'$CACHE_PATH'});
const doc=items=>({app:{data_encryption:false},render:{browser:{root:{uid:'root',type:'root',name:'根目录',children:Object.fromEntries(items.map(item=>[item.uid,item]))},search:{value:'',tags:[]}},setting:{},scripts:[]}});
const decisions=(merge,choice='overwrite')=>Object.fromEntries(merge.conflicts.map(item=>[item.id,choice]));
function fixture(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'xbt-import-reporting-'));t.after(()=>{assert.equal(path.dirname(root),path.resolve(os.tmpdir()));fs.rmSync(root,{recursive:true,force:true});});
 const controller={data:{schema:1,profiles:{}},settingsFile:path.join(root,'bridge-data/profiles.json'),plainSecret(uid,key){return this.data.profiles[uid]?.secrets?.[key]?Buffer.from(this.data.profiles[uid].secrets[key],'base64').toString():'';},secretCache:new Map(),redactorCache:new Map(),bankCache:new Map()};
 const htmlPreferences={file:path.join(root,'bridge-data/html.json'),accounts:{},get(uid){return this.accounts[uid]||{};}};
 const workspacePreferences={file:path.join(root,'bridge-data/workspace.json'),data:{columns:2},get(){return this.data;}};
 const nativeStore={store:{app:{data_encryption:false},paths:{userDataDirsFolder:path.join(root,'cache')}}},modes={anyActive:()=>false};
 const vault={encryptString:value=>Buffer.from(value),decryptString:value=>Buffer.from(value),isEncryptionAvailable:()=>true};
 const transfer=new ConfigTransfer({root,controller,htmlPreferences,workspacePreferences,nativeStore,modes,vault});
 return {root,transfer,controller,htmlPreferences,workspacePreferences,nativeStore,modes};
}
test('one unchanged account imported among sixteen reports one input and sixteen total',()=>{
 const all=Array.from({length:16},(_,i)=>account('a'+i)),merge=Merge.prepare(doc(all),doc([copy(all[15])]));merge.finish({});
 assert.deepEqual(merge.summary({}),{incoming:1,added:0,updated:0,skipped:0,unchanged:1,total:16});
});
test('added updated skipped and unchanged accounts count separately without changing unrelated fields',()=>{
 const current=doc([account('update','old'),account('skip','keep'),account('equal'),account('other','unrelated')]);
 const incoming=doc([account('update','new'),account('skip','replace'),account('equal'),account('added')]);
 const before=copy(current),merge=Merge.prepare(current,incoming),choices={'account:update':'overwrite','account:skip':'skip'},out=merge.finish(choices);
 assert.deepEqual(merge.summary(choices),{incoming:4,added:1,updated:1,skipped:1,unchanged:1,total:5});
 assert.deepEqual(out.render.browser.root.children.other,current.render.browser.root.children.other);
 assert.deepEqual(out.render.browser.root.children.skip,current.render.browser.root.children.skip);assert.equal(out.render.browser.root.children.update.notes,'new');assert.deepEqual(current,before);
 assert.throws(()=>merge.summary({}),/尚未处理全部账号冲突/);
});
test('same login with a different imported UID is an update, not a newly added account',()=>{
 const login={name:'超星-手机密码登录',configs:{phone:{value:'synthetic-login'},password:{value:'synthetic-password'}}};
 const local={...account('local'),playwrightScripts:[login]},remote={...account('remote','new note'),playwrightScripts:[login]};
 const merge=Merge.prepare(doc([local]),doc([remote])),choices=decisions(merge),out=merge.finish(choices);
 assert.equal(out.render.browser.root.children.local.notes,'new note');assert(!out.render.browser.root.children.remote);
 assert.deepEqual(merge.summary(choices),{incoming:1,added:0,updated:1,skipped:0,unchanged:0,total:1});
});
test('shared settings import does not count existing local accounts as imported',()=>{
 const current=doc([account('a')]),incoming=doc([]);current.render.setting.fixture='old';incoming.render.setting.fixture='new';
 const merge=Merge.prepare(current,incoming),choices=decisions(merge);merge.finish(choices);
 assert.deepEqual(merge.summary(choices),{incoming:0,added:0,updated:0,skipped:0,unchanged:0,total:1});
});
test('selected export can restore a deleted account and preserve another account field by field',t=>{
 const f=fixture(t),original=doc([account('restore','中文 notes'),account('keep','unchanged')]);
 original.render.browser.root.children.restore.tags=[{name:'标签',color:'#123456'}];original.render.browser.root.children.restore.histories=[{action:'synthetic history',time:123}];
 f.controller.data.profiles.restore={username:'',schoolId:'',ai:{baseUrl:'',model:'',type:'openai'},starEnhancementsEnabled:false,ocsEnhancementsEnabled:false,secrets:{}};
 const backup=f.transfer.snapshot(original,['restore']),remaining=f.transfer.snapshot(doc([original.render.browser.root.children.keep]));
 const merge=Merge.prepare(remaining,backup),choices=decisions(merge),plan=f.transfer.parse(JSON.stringify(merge.finish(choices)));f.transfer.apply(plan);
 const restored=f.nativeStore.store.render.browser.root.children.restore;
 for(const field of ['name','notes','tags','histories','playwrightScripts'])assert.deepEqual(restored[field],original.render.browser.root.children.restore[field]);
 for(const field of ['name','notes','tags','histories','playwrightScripts'])assert.deepEqual(f.nativeStore.store.render.browser.root.children.keep[field],original.render.browser.root.children.keep[field]);
 assert.equal(f.controller.data.profiles.restore.starEnhancementsEnabled,false);assert.equal(f.controller.data.profiles.restore.ocsEnhancementsEnabled,false);
 assert.deepEqual(merge.summary(choices),{incoming:1,added:1,updated:0,skipped:0,unchanged:0,total:2});
});
test('portable export into a second isolated installation remaps paths and preserves configured data',t=>{
 const first=fixture(t),second=fixture(t),source=doc([account('a','portable')]);source.render.setting.launchOptions={executablePath:path.join(first.root,'ocs-lab/resources/bin/chrome/chrome/chrome.exe')};
 first.controller.data.profiles.a={username:'',schoolId:'',ai:{type:'openai',baseUrl:'https://example.test/v1',model:'fixture-model'},secrets:{aiKey:Buffer.from('synthetic-api-key').toString('base64')}};
 const state=path.join(first.root,'instances/a/data/storage/state.json');fs.mkdirSync(path.dirname(state),{recursive:true});fs.writeFileSync(state,JSON.stringify({'config.video_speed':1.5,'integration.queue':{schema:1,items:[{course_id:'synthetic-course'}]},'auth.session':{token:'not-portable'}}));
 const exported=first.transfer.snapshot(source),plan=second.transfer.parse(JSON.stringify(exported));second.transfer.apply(plan);
 assert.equal(second.controller.plainSecret('a','aiKey'),'synthetic-api-key');assert.equal(second.controller.data.profiles.a.ai.model,'fixture-model');
 assert.equal(second.nativeStore.store.render.browser.root.children.a.cachePath,path.join(second.root,'cache/a'));
 assert.equal(second.nativeStore.store.render.setting.launchOptions.executablePath,path.join(second.root,'ocs-lab/resources/bin/chrome/chrome/chrome.exe'));
 const restored=JSON.parse(fs.readFileSync(path.join(second.root,'instances/a/data/storage/state.json'),'utf8'));
 assert.deepEqual(restored['integration.queue'],exported.fusion.runtimeSettings.a['integration.queue']);assert.equal(restored['config.video_speed'],1.5);assert(!restored['auth.session']);
 assert(!JSON.stringify(exported).includes('not-portable'));
});
test('malformed JSON, duplicate IDs and unsupported formats do not mutate any local configuration',t=>{
 const f=fixture(t),before=copy(f.nativeStore.store),data=copy(f.controller.data),duplicate=doc([account('a')]);duplicate.render.browser.root.children.folder={uid:'folder',type:'folder',children:{a:account('a')}};
 for(const text of ['{bad','{"__proto__":{}}',JSON.stringify(duplicate),JSON.stringify({...doc([]),fusion:{format:'unknown',schema:1}})])assert.throws(()=>f.transfer.parse(text));
 assert.deepEqual(f.nativeStore.store,before);assert.deepEqual(f.controller.data,data);assert.deepEqual(fs.readdirSync(f.root),[]);
});
test('legacy OCS import remains supported and active tasks prevent application',t=>{
 const f=fixture(t),plan=f.transfer.parse(JSON.stringify(doc([account('legacy')])));assert.equal(plan.isLegacy,true);
 f.modes.anyActive=()=>true;assert.throws(()=>f.transfer.apply(plan),/停止所有浏览器和星蝉/);assert.deepEqual(fs.readdirSync(f.root),[]);
 f.modes.anyActive=()=>false;const result=f.transfer.apply(plan);assert.equal(result.accountCount,1);const saved=JSON.parse(Buffer.from(f.nativeStore.store.render,'base64').toString());assert(saved.browser.root.children.legacy);
});
test('failed disk replacement restores preceding files and leaves the native store unchanged',t=>{
 const f=fixture(t),plan=f.transfer.parse(JSON.stringify(doc([account('a')]))),before=copy(f.nativeStore.store),file=f.controller.settingsFile;
 fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,'{"fixture":"old"}');
 const originalRename=fs.renameSync;let writes=0;
 fs.renameSync=(from,to)=>{if(String(from).endsWith('.import-tmp')&&++writes===2)throw Error('synthetic disk failure');return originalRename(from,to);};
 try{assert.throws(()=>f.transfer.apply(plan),/synthetic disk failure/);}finally{fs.renameSync=originalRename;}
 assert.equal(fs.readFileSync(file,'utf8'),'{"fixture":"old"}');assert.deepEqual(f.nativeStore.store,before);assert(!fs.existsSync(f.htmlPreferences.file));
 assert(!fs.readdirSync(path.dirname(file)).some(name=>name.endsWith('.import-tmp')));
});
