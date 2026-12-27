'use strict';
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const test=require('node:test'),assert=require('node:assert/strict');
function provider(reply){
 const code=fs.readFileSync(path.join(__dirname,'../src/ocs-app/public/assets/index.c87a5b08.js'),'utf8').replace(/\r\n/g,'\n');
 const start=code.indexOf('  scriptSearchEngines: [')+'  scriptSearchEngines: '.length;
 const end=code.indexOf('\n  ]\n});',start)+4;
 const calls=[];
 const engines=vm.runInNewContext('('+code.slice(start,end)+')',{URLSearchParams,URL,Date,remote:{methods:{call:async(...args)=>{calls.push(args);return reply(...args);}}}});
 return {engine:engines.find(e=>e.type==='greasyfork'),scriptcat:engines.find(e=>e.type==='scriptcat'),calls};
}
test('GreasyFork searches its official API and preserves script metadata',async()=>{
 const fixture={id:12,name:'fixture script',version:'1.2.3',code_url:'https://update.greasyfork.org/scripts/12/code.user.js',daily_installs:10,good_ratings:2,ok_ratings:0,bad_ratings:0};
 const {engine,calls}=provider(()=>[fixture]);
 const list=await engine.search('中文 & OCS',2,10);
 const url=new URL(calls[0][1]);assert.equal(url.origin,'https://api.greasyfork.org');assert.equal(url.searchParams.get('q'),'中文 & OCS');assert.equal(url.searchParams.get('page'),'2');assert.equal(calls[0][2].timeout,15000);
 assert.equal(list[0].id,12);assert.equal(list[0].name,'fixture script');assert.equal(list[0].code_url,fixture.code_url);
});
test('GreasyFork details use the already-unwrapped IPC response',async()=>{
 const data={id:12,name:'detail',version:'1.2.3'};const {engine,calls}=provider(()=>data);
 assert.equal(await engine.infoGetter({id:12}),data);assert.match(calls[0][1],/^https:\/\/api\.greasyfork\.org\/zh-CN\/scripts\/12\.json$/);
});
test('GreasyFork version history and request errors stay distinguishable from no matches',async()=>{
 const {engine,calls}=provider(()=>[{version:'1.2.3',code_url:'https://update.greasyfork.org/scripts/12/code.user.js',created_at:'2026-11-25T00:00:00Z'}]);
 const versions=await engine.versionProvider({id:12});assert.equal(versions[0].version,'1.2.3');assert.match(calls[0][1],/^https:\/\/api\.greasyfork\.org\/zh-CN\/scripts\/12\/versions\.json$/);
 const failed=provider(()=>{throw Error('offline');});await assert.rejects(()=>failed.engine.search('OCS',1,10),/offline/);
 assert.equal((await provider(()=>[]).engine.search('empty',1,10)).length,0);
});

test('ScriptCat and GreasyFork both use a bounded HTTPS request even when the other source fails',async()=>{
 const {engine,scriptcat,calls}=provider((method,url)=>{if(new URL(url).hostname==='api.greasyfork.org')throw Error('TLS disconnected');return {data:{list:[]}};});
 const [cat,fork]=await Promise.allSettled([scriptcat.search('example',1,10),engine.search('example',1,10)]);
 assert.equal(cat.status,'fulfilled');assert.equal(cat.value.length,0);
 assert.equal(fork.status,'rejected');assert.match(fork.reason.message,/TLS/);
 for(const [method,url,config] of calls){assert.equal(method,'get');assert.equal(new URL(url).protocol,'https:');assert.equal(config.timeout,15000);}
});

// The search result, detail and version records have three different shapes.
const catRow = (id, name = 'OCS 网课助手') => ({
 id, name, user_id: 5, username: 'test', today_install: 9,
 script: {meta_json: {}, version: '5.10.7'}
});
test('ScriptCat maps top-level IDs and legacy nested IDs to separate detail and download URLs', async () => {
 const rows = [catRow(367), {...catRow(undefined, 'legacy'), script:{script_id:'368', version:'1'}},
  {...catRow('369', 'a ?#/%'), script:{id:700, script_id:369, version:'1'}}];
 const {scriptcat, calls} = provider(() => ({data:{list:rows}}));
 const results = await scriptcat.search('网课 & OCS', 1, 10);
 assert.deepEqual(Array.from(results, s => s.id), [367,368,369]);
 for (const item of results) {
  assert.equal(item.url, 'https://scriptcat.org/script-show-page/' + item.id);
  const code = new URL(item.code_url);
  assert.equal(code.origin, 'https://scriptcat.org');
  assert.equal(code.pathname, '/scripts/code/' + item.id + '/' + encodeURIComponent(item.name) + '.user.js');
  assert.equal(code.search + code.hash, '');
 }
 assert.equal(new URL(calls[0][1]).searchParams.get('keyword'), '网课 & OCS');
});
test('ScriptCat verifies detail and version ownership, never treating the revision ID as the script ID', async () => {
 const detail = {...catRow(367), script:{id:43038,script_id:'367',version:'5.10.7'}};
 const history = [{id:43038,script_id:367,version:'5.10.7'}, {id:43037,version:'5.10.6+1'}];
 const {scriptcat,calls} = provider((_,url) => ({data:url.endsWith('/versions') ? {list:history} : detail}));
 const info = await scriptcat.infoGetter({id:'367'});
 assert.equal(info, detail);
 const current = scriptcat.transformToCommonByInfo({id:367}, info);
 assert.equal(current.id, 367);
 const versions = await scriptcat.versionProvider({id:367,info:current});
 assert.deepEqual(calls.map(([,url]) => new URL(url).pathname), ['/api/v2/scripts/367','/api/v2/scripts/367/versions']);
 assert.ok(calls.every(([, , options]) => options.timeout === 15000));
 for (const item of versions) {
  assert.equal(item.url, current.url);
  assert.equal(item.code_url.split('?')[0], current.code_url);
  assert.equal(new URL(item.code_url).searchParams.get('version'), item.version);
 }
 await assert.rejects(scriptcat.infoGetter({id:368}), /INVALID_SCRIPT_ID/);
 await assert.rejects(scriptcat.versionProvider({id:368,info:{name:current.name}}), /INVALID_SCRIPT_ID/);
 const pinned = {id:368,code_url:'saved'};
 assert.throws(() => scriptcat.transformToCommonByInfo(pinned, info), /INVALID_SCRIPT_ID/);
 assert.deepEqual(pinned, {id:368,code_url:'saved'});
});
test('ScriptCat skips missing, invalid and conflicting IDs without requesting or installing a wrong script', async () => {
 const ids = [undefined,null,0,-1,'0','',true,{},'1/2','3e2',Number.MAX_SAFE_INTEGER + 1];
 const list = ids.map(id => catRow(id));
 list.push({...catRow(367),script:{script_id:99,version:'1'}});
 list.push({...catRow(undefined),script:{id:43038,version:'1'}});
 const {scriptcat,calls} = provider(() => ({data:{list}}));
 await assert.rejects(scriptcat.search('all invalid',1,10), /INVALID_SCRIPT_ID/);
 list.push(catRow(367));
 let skipped = 0;
 const valid = await scriptcat.search('mixed',1,10,n => {skipped = n;});
 assert.equal(skipped, list.length - 1);
 assert.deepEqual(Array.from(valid,x=>x.id), [367]);
 for (const id of ids) {
  await assert.rejects(scriptcat.infoGetter({id}), /INVALID_SCRIPT_ID/);
  await assert.rejects(scriptcat.versionProvider({id,info:{name:'x'}}), /INVALID_SCRIPT_ID/);
 }
 await assert.rejects(scriptcat.versionProvider({id:367,info:{id:12,name:'x'}}), /INVALID_SCRIPT_ID/);
 assert.equal(calls.length, 2);
});
test('ScriptCat distinguishes bad data from offline and empty results', async () => {
 const {scriptcat} = provider(() => ({data:{list:null}}));
 await assert.rejects(scriptcat.search('broken',1,10), /BAD_RESPONSE/);
 await assert.rejects(scriptcat.versionProvider({id:367,name:'x'}), /BAD_RESPONSE/);
 const outage = provider(() => { throw Error('offline'); });
 await assert.rejects(outage.scriptcat.search('broken',1,10), /offline/);
});
test('ScriptCat skips individual incomplete rows and distinguishes a wholly malformed page from missing IDs',async()=>{
 const bad=[{...catRow(368),script:{}},{...catRow(369),script:{version:' '}},catRow(370,''),catRow(undefined)];
 const {scriptcat}=provider(()=>({data:{list:bad}}));
 await assert.rejects(scriptcat.search('all bad',1,10),/BAD_RESPONSE/);
 bad.splice(1,0,{...catRow(367),updatetime:1797610260});
 let count=0;
 const rows=await scriptcat.search('mixed',1,10,n=>count=n);
 assert.equal(count,4);
 assert.deepEqual(Array.from(rows,x=>x.id),[367]);
 assert.equal(rows[0].create_time,0);
 assert.equal(rows[0].update_time,1797610260000);
 const original=structuredClone(rows[0]);
 assert.throws(()=>scriptcat.transformToCommonByInfo(rows[0],{...catRow(367),script:{}}),/BAD_RESPONSE/);
 assert.deepEqual(structuredClone(rows[0]),original);
});

// Run the component's actual actions with an in-memory store, without loading or executing any user script.
function catalogPage(reply, localFs) {
 const read = file => fs.readFileSync(path.join(__dirname,'../src/ocs-app/public/assets',file),'utf8').replace(/\r\n/g,'\n');
 const renderer = read('index.c87a5b08.js'), page = read('index.a5f6afe1.js');
 const {scriptcat,engine,calls} = provider(reply);
 const scripts = [], opened = [], notices = [];
 const ctx = {
  remote:{fs:localFs}, config:{scriptSearchEngines:[scriptcat,engine]}, store:{render:{scripts}}, URL, JSON, window:{open:url=>opened.push(url)},
  reactive:v=>v, ref:value=>({value}), onMounted:()=>{}, setTimeout:()=>{},
  Message:Object.fromEntries(['error','warning','info','success'].map(type=>[type,text=>notices.push([type,text])]))
 };
 const start = page.indexOf('const engineSearchList = ref(');
 const actions = vm.runInNewContext([
  renderer.slice(renderer.indexOf('function validCatalogLinks('),renderer.indexOf('const processes = reactive([]);')),
  renderer.slice(renderer.indexOf('function openScriptSource('),renderer.indexOf('const resourceLoader =')),
  page.slice(page.indexOf('function getSourceType('),page.indexOf('const _hoisted_1$1')),
  page.slice(start, page.indexOf('return (_ctx, _cache) =>',start)),
  '({searchOne,openScriptSource,onAddScript,onRemoveScript,isAlreadyInstalled,showScriptVersionList,changeScriptVersion,updateAllInfo,state,getVersionSelectorCurrentScriptVersion})'
 ].join('\n'),ctx);
 return {...actions,cat:{engine:scriptcat},fork:{engine},scripts,opened,notices,calls};
}
test('Each search source and ID has independent installation, refresh and version selection', async () => {
 const fork = {id:367,name:'fork',version:'1',code_url:'https://update.greasyfork.org/scripts/367/fork.user.js'};
 const page = catalogPage((_,url) => {
  if (url.includes('greasyfork.org')) {
   if (url.includes('scripts.json?')) return [fork];
   throw Error('offline');
  }
  if (url.endsWith('/versions')) return {data:{list:[{id:43038,script_id:367,version:'5.10.7'},{id:43037,script_id:367,version:'1.2.3-beta+1'}]}};
  if (url.endsWith('/367')) return {data:catRow(367)};
  return {data:{list:[catRow(367),catRow(368),catRow(369),catRow(undefined)]}};
 });
 await page.searchOne(page.cat,'cat');
 await page.searchOne(page.fork,'fork');
 assert.match(page.cat.warning,/忽略 1/);
 const [catResult] = page.cat.list, [forkResult] = page.fork.list;
 page.openScriptSource(catResult);
 assert.deepEqual(page.opened,['https://scriptcat.org/script-show-page/367']);
 page.onAddScript(forkResult);
 assert.equal(page.isAlreadyInstalled(catResult),false);
 page.onAddScript(catResult);
 page.onAddScript({...catResult,id:'367'});
 const [other,cat] = page.scripts;
 assert.deepEqual(Array.from(page.cat.list,page.isAlreadyInstalled),[true,false,false]);
 assert.equal(page.scripts.length,2);
 const original = JSON.stringify(other);
 await page.showScriptVersionList(cat);
 page.changeScriptVersion({version:'1.2.3-beta+1'});
 assert.equal(new URL(cat.info.code_url).searchParams.get('version'),'1.2.3-beta+1');
 await page.updateAllInfo();
 assert.equal(page.state.script_status[other.url],'error');
 assert.equal(page.state.script_status[cat.url],'done');
 await page.showScriptVersionList(cat);
 assert.equal(page.getVersionSelectorCurrentScriptVersion(),'1.2.3-beta+1');
 page.changeScriptVersion({version:'5.10.7'});
 assert.equal(new URL(cat.info.code_url).search,'');
 assert.equal(JSON.stringify(other),original);
});
test('Invalid ScriptCat entries surface a clear notice, never open /undefined or get added, and preserve old data', async () => {
 const page = catalogPage(() => ({data:{list:[catRow(undefined)]}}));
 await page.searchOne(page.cat,'invalid');
 assert.match(page.cat.error,/编号/);
 assert.equal(page.cat.list.length,0);
 const old = {url:'https://scriptcat.org/scripts/code/undefined/test.user.js',info:{url:'https://scriptcat.org/script-show-page/undefined'}};
 const original = JSON.stringify(old);
 page.openScriptSource(old);
 page.onAddScript(old);
 assert.deepEqual(page.opened,[]);
 assert.equal(page.scripts.length,0);
 page.scripts.push(old);
 assert.equal(page.isAlreadyInstalled(old),false);
 await page.showScriptVersionList(old);
 await page.updateAllInfo();
 assert.equal(page.calls.length,1);
 assert.equal(JSON.stringify(old),original);
 assert.match(page.notices.at(-1)[1],/编号/);
});
test('invalid stored links do not hide a valid result or point refresh and version changes to another script',async()=>{
 const page=catalogPage(()=>({data:{list:[catRow(367)]}}));
 await page.searchOne(page.cat,'OCS');
 const [good]=page.cat.list;
 for(const code_url of ['https://scriptcat.org/scripts/code/undefined/a.user.js',
  'https://scriptcat.org/scripts/code/368/a.user.js','https://update.greasyfork.org/scripts/367/a.user.js']){
  const old={...good,info:{...good.info,code_url}};
  page.scripts.push(old);
  assert.equal(page.isAlreadyInstalled(good),false);
  await page.showScriptVersionList(old);
  await page.updateAllInfo();
  assert.equal(page.calls.length,1);
  assert.equal(old.info.code_url,code_url);
 }
 page.onAddScript(good);
 assert.equal(page.isAlreadyInstalled(good),true);
});

const forkInfo={id:457151,name:'fixture',version:'5.10.2',url:'https://greasyfork.org/zh-CN/scripts/457151-test',
 code_url:'https://update.greasyfork.org/scripts/457151/A%20B.user.js'};
const forkHistory=(version,revision)=>({version,code_url:'https://greasyfork.org/scripts/457151-test/code/A%20B.user.js?version='+revision});
const forkVersions=[forkHistory('5.10.2','2034359'),forkHistory('5.8.0','2018872'),forkHistory('5.8.0','2018871')];
const forkReply=(_,url)=>url.endsWith('/versions.json')?forkVersions:url.includes('scripts.json?')?[forkInfo]:forkInfo;
test('Removing and adding a cached result gives a fresh script without touching active choices',async()=>{
 for(const kind of ['cat','fork']){
  const page=catalogPage(kind==='fork'?forkReply:(_,url)=>url.endsWith('/versions')?
   {data:{list:[{version:'5.10.7',script_id:367},{version:'5.10.6',script_id:367}]}}:{data:{list:[catRow(367)]}});
  await page.searchOne(page[kind],'fixture');
  const [result]=page[kind].list;
  const initial=JSON.stringify(result);
  page.onAddScript(result);
  const [first]=page.scripts;
  await page.showScriptVersionList(first);
  page.changeScriptVersion(page.state.versionSelector.list[1]);
  assert.notEqual(first.info.code_url,result.info.code_url);
  first.enable=false;
  const saved=JSON.stringify(first);
  page.onAddScript(result);
  assert.equal(page.scripts.length,1);
  assert.equal(JSON.stringify(first),saved);
  assert.equal(JSON.stringify(result),initial);
  page.state.script_status[first.url]='loading';
  page.onRemoveScript(first);
  assert.equal(page.state.script_status[first.url],undefined);
  assert.equal(page.scripts.length,0);
  page.onAddScript(result);
  page.onRemoveScript(first);
  assert.equal(page.scripts.length,1);
  assert.equal(JSON.stringify(page.scripts[0]),initial);
  assert.notEqual(page.scripts[0].info,result.info);
  assert.equal(JSON.stringify(first),saved);
 }
});
test('GreasyFork preserves a complete history URL and a separate version label through refresh, reload and manual unpinning',async()=>{
 const page=catalogPage(forkReply);
 await page.searchOne(page.fork,'fixture');
 page.onAddScript(page.fork.list[0]);
 const [row]=page.scripts;
 await page.showScriptVersionList(row);
 page.changeScriptVersion(forkVersions[1]);
 assert.equal(row.info.version,'5.10.2');
 assert.equal(row.info.pinned_version,'5.8.0');
 assert.equal(row.info.pinned_revision,'2018872');
 assert.equal(row.info.code_url,forkVersions[1].code_url);
 await page.updateAllInfo();
 assert.equal(row.info.code_url,forkVersions[1].code_url);
 const reopened=catalogPage(forkReply),saved=JSON.parse(JSON.stringify(row));
 reopened.scripts.push(saved);
 await reopened.updateAllInfo();
 assert.equal(saved.info.code_url,forkVersions[1].code_url);
 await reopened.showScriptVersionList(saved);
 assert.equal(reopened.getVersionSelectorCurrentScriptVersion(),'5.8.0');
 assert.equal(reopened.getVersionSelectorCurrentScriptVersion(forkVersions[2]),'');
 reopened.changeScriptVersion(forkVersions[1]);
 assert.equal(reopened.notices.at(-1)[0],'warning');
 reopened.changeScriptVersion(forkVersions[2]);
 assert.equal(saved.info.code_url,forkVersions[2].code_url);
 assert.equal(saved.info.pinned_revision,'2018871');
 await reopened.showScriptVersionList(saved);
 reopened.changeScriptVersion(forkVersions[0]);
 assert.equal(saved.info.code_url,forkInfo.code_url);
 for(const field of ['latest_code_url','pinned_revision','pinned_version'])assert.equal(field in saved.info,false);
 await reopened.updateAllInfo();
 assert.equal(saved.info.code_url,forkInfo.code_url);
});
test('GreasyFork resolves old revisions by exact ID without rewriting an unknown revision to latest',async()=>{
 for(const revision of ['2018872','2000000']){
  const page=catalogPage(forkReply);
  const old={id:forkInfo.id,url:forkInfo.code_url,info:{...forkInfo,code_url:forkInfo.code_url+'?version='+revision}};
  page.scripts.push(old);
  await page.updateAllInfo();
  const direct='https://update.greasyfork.org/scripts/457151/'+revision+'/A%20B.user.js';
  assert.equal(old.info.code_url,direct);
  await page.showScriptVersionList(old);
  const known=revision==='2018872';
  assert.equal(old.info.code_url,known?forkVersions[1].code_url:direct);
  assert.equal(page.getVersionSelectorCurrentScriptVersion(),known?'5.8.0':'');
  await page.updateAllInfo();
  assert.equal(old.info.code_url,known?forkVersions[1].code_url:direct);
 }
});
test('a detail request finishing after a GreasyFork selection respects the latest user choice',async()=>{
 let finish;
 const page=catalogPage((method,url)=>url.endsWith('/457151.json')?new Promise(resolve=>finish=resolve):forkReply(method,url));
 await page.searchOne(page.fork,'fixture');
 page.onAddScript(page.fork.list[0]);
 const [row]=page.scripts;
 for(const index of [1,0]){
  const pending=page.updateAllInfo();
  await page.showScriptVersionList(row);
  page.changeScriptVersion(forkVersions[index]);
  finish({...forkInfo,version:'5.10.3'});
  await pending;
  assert.equal(row.info.version,'5.10.3');
  assert.equal(row.info.code_url,index?forkVersions[index].code_url:forkInfo.code_url);
 }
});

const Merge=require('../src/fusion/config-merge.cjs');
const configDoc=(...scripts)=>({render:{browser:{root:{uid:'root',type:'root',children:{}}},scripts}});
const catalogRow=(source,id,version='')=>{
 const url=source==='scriptcat'?'https://scriptcat.org/scripts/code/'+id+'/a.user.js':'https://update.greasyfork.org/scripts/'+id+'/b.user.js';
 return {id,url,enable:true,info:{id,name:'OCS 网课助手',code_url:url+version}};
};
test('GreasyFork rejects calendar overflow or malformed dates without dropping a result or its other timestamp',async()=>{
 const good='2024-02-29T23:59:59.875-08:00';
 const invalid=[null,undefined,true,false,[],[good],{},1,0,1700000000,'0','0000','', '2026-02-31T00:00:00.000Z',
  '2025-02-29','2100-02-29','2024-02-30','2026-04-31T09:00:00+08:00','2026-00-02','2026-13-01','2026-12-00',
  '2026-12-03T24:00:00Z','2026-12-03T00:60:00Z','2026-12-03T00:00:60Z','2026-12-03T05:00:00+24:00','2026-12-03T00:00:00Z!'];
 const raw=invalid.map((v,i)=>({id:10+i,name:'date-'+i,version:'2',created_at:v,code_updated_at:good}));
 const {engine}=provider(()=>raw);
 const hits=await engine.search('date',1,50);
 assert.equal(hits.length,invalid.length);
 for(const entry of hits){
  assert.equal(entry.create_time,0,entry.name);
  assert.equal(entry.update_time,Date.parse(good));
 }
 const history=await engine.versionProvider({id:10});
 assert.equal(history.length,hits.length);
 assert.ok(history.every(v=>v.create_time===0 && v.version==='2'));
 for(const value of [good,'2024-02-29','2023-11-04T00:00:00Z','2026-01-01T00:15:00.000+08:00','2026-12-22T04:00:00.123456Z']){
  const item=engine.transformToCommonByInfo({update_time:1234},{...raw[0],created_at:value,code_updated_at:true});
  assert.equal(item.create_time,Date.parse(value));
  assert.equal(item.update_time,0);
 }
});
test('ScriptCat validates Unix seconds in search, refresh and history without coercing booleans or containers',async()=>{
 const invalid=[null,undefined,true,false,{},[],[1797610260],1,-1,0,1.2,Infinity,NaN,1797610260000,'1797610260000','+1797610260','0','', '1e9', '1797610260.5','2026-01-01',' 1797610260'];
 const rows=invalid.map((value,i)=>({...catRow(i+1),version:'1',createtime:value,updatetime:1797610260}));
 const {scriptcat}=provider(()=>({data:{list:rows}}));
 const hits=await scriptcat.search('fixture',1,50);
 assert.equal(hits.length,rows.length);
 assert.ok(hits.every(x=>x.create_time===0 && x.update_time===1797610260000));
 const history=await scriptcat.versionProvider({id:1,name:'sample'});
 assert.equal(history.length,hits.length);
 assert.ok(history.every(v=>v.create_time===0 && v.version==='1'));
 for(const value of [1797610260,'1797610260',2147483648]){
  const r=scriptcat.transformToCommonByInfo({update_time:1234},{...catRow(1),createtime:value,updatetime:false});
  assert.equal(r.create_time,Number(value)*1000);
  assert.equal(r.update_time,0);
 }
});
test('Stored script dates reject legacy flag conversions, malformed types and seconds in a millisecond field',()=>{
 const {validTimestamp,updateLabel}=scriptListHelpers();
 for(const value of [1,1000,Date.parse('0'),true,'0',1797610260,1797610260000.5,253402300800000]){
  assert.equal(validTimestamp(value),false);
  assert.equal(updateLabel(value),'');
 }
 assert.equal(validTimestamp(1797610260000),true);
});
function scriptListHelpers() {
 const page=fs.readFileSync(path.join(__dirname,'../src/ocs-app/public/assets/index.a5f6afe1.js'),'utf8');
 const helpers=page.slice(page.indexOf('function getSourceType('),page.indexOf('const _hoisted_1$1'))+
   page.slice(page.indexOf('    const selectedScript = ref(0);')+'    const selectedScript = ref(0);'.length,page.indexOf('    function unit(num)'));
 return vm.runInNewContext(helpers+'\n({scriptFeedback,visibleAuthors,authorLink,getElapsedTime,updateLabel,validTimestamp})',{URL,Date});
}
test('GreasyFork reports votes by category, never a weighted star score or a legacy cached rating',async()=>{
 const row={id:457151,name:'fixture',version:'1',good_ratings:170,ok_ratings:155,bad_ratings:41};
 const {engine}=provider(()=>[row]);
 const [item]=await engine.search('OCS',1,10);
 assert.equal(item.ratings,null);
 const {scriptFeedback}=scriptListHelpers();
 const fork=catalogRow('greasyfork',row.id);
 const show=fields=>scriptFeedback({...fork,info:fields});
 assert.equal(show(item).label,'366 条评价');
 assert.equal(show(item).title,'好评 170，中评 155，差评 41');
 for(const ratings of [5080,3,Infinity,'4.75'])assert.equal(show({ratings}).label,'评价未知');
 const refresh=fields=>engine.transformToCommonByInfo({...item,ratings:5080},{...row,...fields});
 assert.equal(show(refresh({good_ratings:0,ok_ratings:0,bad_ratings:0})).label,'0 条评价');
 for(const bad_ratings of [null,undefined,-1,{},2.3,Number.MAX_SAFE_INTEGER]){
  assert.equal(show(refresh({bad_ratings})).label,'评价未知');
 }
});
test('ScriptCat preserves a valid five-star mean, suppresses malformed scores, and never divides by zero',()=>{
 const {scriptcat}=provider();
 const map=(score,score_num)=>scriptcat.transformToCommonByInfo({ratings:4},{...catRow(367),score,score_num});
 assert.equal(map(0,0).ratings,null);
 const {scriptFeedback}=scriptListHelpers(), cat=catalogRow('scriptcat',367);
 const show=info=>scriptFeedback({...cat,info});
 assert.equal(show(map(2760,59)).label,'⭐4.68');
 assert.equal(show(map(500,10)).label,'⭐5.00');
 for(const [score,count] of [[0,0],[50,0],[50,undefined],[5,-1],[10,0.5],[501,10],[-1,1],[null,1],['50',1],[Infinity,2]]){
  const info=map(score,count);
  assert.equal(info.ratings,null);
  assert.equal(show(info).label,'暂无评分');
 }
 for(const ratings of ['4',null,0,5.1,NaN,Infinity])assert.equal(show({ratings}).label,'暂无评分');
});
test('A malformed author cannot discard valid scripts, valid coauthors or other installed rows',async()=>{
 const alice={name:'Alice',url:'https://greasyfork.org/users/23'};
 const mixed=[null,false,2,'bad',{},alice,{name:' '},{name:['x']},{name:'Bob'}];
 const raw={id:12,name:'fixture',version:'1'};
 const {engine,scriptcat}=provider(()=>[{...raw,users:[null]},{...raw,id:13,users:mixed}]);
 const rows=await engine.search('fixture',1,10);
 assert.equal(rows.length,2);
 assert.equal(rows[0].authors.length,0);
 assert.deepEqual(Array.from(rows[1].authors,a=>a.name),['Alice','Bob']);
 const {visibleAuthors,authorLink}=scriptListHelpers();
 assert.deepEqual(Array.from(visibleAuthors(mixed),a=>a.name),['Alice','Bob']);
 assert.equal(authorLink(alice.url),alice.url);
 for(const users of [null,{},'bad',[],[null]]){
  assert.equal(engine.transformToCommonByInfo({...rows[1]},{...raw,users}).authors.length,0);
  assert.equal(visibleAuthors(users).length,0);
  assert.equal(scriptcat.transformToCommonByInfo({},{...catRow(367),username:users==='bad'?null:users}).authors.length,0);
 }
 for(const link of [{},'javascript:void(0)',null])assert.equal(authorLink(link),undefined);
});
test('Relative update labels count complete calendar months, anniversaries, leap days and clock boundaries',()=>{
 const {getElapsedTime,updateLabel,validTimestamp}=scriptListHelpers();
 const at=(year,month,day)=>new Date(year,month-1,day,12).getTime();
 const now=at(2026,12,22);
 for(const [start,end,age] of [
  [at(2024,10,18),now,'2年'],[at(2023,11,4),now,'3年'],[at(2025,12,22),now,'1年'],
  [at(2025,12,22),now-1,'11个月'],[at(2025,12,31),at(2026,1,1),'1天'],
  [at(2025,12,31),at(2026,1,31),'1个月'],[at(2024,1,31),at(2024,2,29),'1个月'],
  [at(2025,1,31),at(2025,2,28),'1个月'],[at(2024,2,29),at(2025,2,28),'1年'],
  [at(2024,2,29),at(2025,2,28)-1,'11个月'],[now-3600000,now,'1小时'],[now-60000,now,'1分钟']
 ])assert.equal(getElapsedTime(start,end),age);
 assert.equal(updateLabel(now-59999,now),'刚刚更新');
 assert.doesNotMatch(updateLabel(now+86400000,now),/前更新|NaN|Invalid/);
 for(const time of [0,-1,NaN,Infinity,1e20,null,{},'bad']){
  assert.equal(validTimestamp(time),false);
  assert.equal(updateLabel(time,now),'');
 }
});

test('a broken import with a cached ID does not replace a working catalog row',()=>{
 const working=catalogRow('scriptcat',367);
 for(const code_url of ['https://scriptcat.org/scripts/code/undefined/b.user.js',
  'https://scriptcat.org/scripts/code/368/b.user.js','https://update.greasyfork.org/scripts/367/b.user.js']){
  const broken={...working,info:{...working.info,code_url}};
  const plan=Merge.prepare(configDoc(working),configDoc(broken),{defaults:configDoc(working)});
  assert.deepEqual(plan.conflicts,[]);
  assert.deepEqual(plan.finish({}).render.scripts,[working,broken]);
 }
});
test('a home page or another non-script link with a cached ID does not claim a search result or import',async()=>{
 for(const provider of ['scriptcat','greasyfork']){
  const good=catalogRow(provider,367),home='https://'+provider+'.org/';
  good.info.url=home+'zh-CN/'+(provider==='scriptcat'?'script-show-page/367':'scripts/367-example');
  for(const url of [home,home+'users/367',home+'search?q=367']){
   const page=catalogPage(()=>{throw Error('unexpected call');});
   const broken={...good,url,info:{...good.info,url,code_url:url}};
   page.scripts.push(broken);
   assert.equal(page.isAlreadyInstalled(good),false);
   page.openScriptSource(broken);
   assert.deepEqual(page.opened,[]);
   await page.updateAllInfo();
   assert.equal(page.calls.length,0);
   page.onAddScript(good);
   assert.deepEqual(page.scripts,[broken,good]);
   assert.equal(page.isAlreadyInstalled(good),true);
   const plan=Merge.prepare(configDoc(good),configDoc(broken),{defaults:configDoc(good)});
   assert.deepEqual(plan.conflicts,[]);
   assert.deepEqual(plan.finish({}).render.scripts,[good,broken]);
  }
 }
});
test('a saved legacy info ID allows version selection and metadata refresh without editing the stored ID',async()=>{
 const page=catalogPage((_,url)=>url.endsWith('/versions')
  ?{data:{list:[{version:'2',script_id:367},{version:'1',script_id:367}]}}
  :{data:catRow(367)});
 const legacy=catalogRow('scriptcat','367');
 delete legacy.id;
 page.scripts.push(legacy);
 assert.equal(page.isAlreadyInstalled(catalogRow('scriptcat',367)),true);
 await page.showScriptVersionList(legacy);
 page.changeScriptVersion({version:'1'});
 await page.updateAllInfo();
 assert.equal(page.state.script_status[legacy.url],'done');
 assert.equal(new URL(legacy.info.code_url).searchParams.get('version'),'1');
 assert.equal(legacy.id,undefined);
});
test('version and refresh responses from another source never replace a working URL',async()=>{
 const fork=catalogRow('greasyfork',367);
 const original=structuredClone(fork);
 const mismatch={...catalogRow('scriptcat',367).info,version:'2'};
 const page=catalogPage((_,url)=>url.endsWith('/versions.json')?[mismatch]:mismatch);
 page.scripts.push(fork);
 await page.showScriptVersionList(fork);
 assert.equal(page.state.versionSelector.visible,false);
 await page.updateAllInfo();
 assert.equal(page.state.script_status[fork.url],'error');
 assert.deepEqual(fork,original);
});
test('merging equal IDs across search providers retains both scripts, even against a default with the same name',()=>{
 const fork=catalogRow('greasyfork',367),cat=catalogRow('scriptcat',367);
 const local={id:367,isLocalScript:true,url:'local.user.js',info:{name:'OCS 网课助手'}};
 const direct={...cat,isInternetLinkScript:true};
 for(const other of [fork,local,direct]){
  for(const [before,after] of [[other,cat],[cat,other]]){
   const current=configDoc(before),incoming=configDoc(after);
   const plan=Merge.prepare(current,incoming,{defaults:current});
   assert.deepEqual(plan.conflicts,[]);
   assert.deepEqual(plan.finish({}).render.scripts,[before,after]);
   assert.deepEqual(current.render.scripts,[before]);
   assert.deepEqual(incoming.render.scripts,[after]);
  }
 }
});
test('legacy catalog imports distinguish sources, normalize string IDs and keep independent overwrite choices',()=>{
 const fork=catalogRow('greasyfork',367),cat=catalogRow('scriptcat',367);
 const legacy={...cat};delete legacy.id;
 const invalid={url:'https://scriptcat.org/scripts/code/undefined/old.user.js',info:{name:'OCS 网课助手'}};
 const nextCat=catalogRow('scriptcat','367','?version=1'),nextFork=catalogRow('greasyfork','367','?version=2');
 for(const currentCat of [cat,legacy]){
  const source=configDoc(fork,currentCat,invalid);
  const plan=Merge.prepare(source,configDoc(nextCat,nextFork));
  assert.deepEqual(plan.conflicts.map(c=>c.id),['script:scriptcat:367','script:greasyfork:367']);
  assert.notEqual(plan.conflicts[0].label,plan.conflicts[1].label);
  const merged=plan.finish({'script:scriptcat:367':'overwrite','script:greasyfork:367':'skip'});
  assert.deepEqual(merged.render.scripts,[fork,nextCat,invalid]);
  assert.deepEqual(source.render.scripts,[fork,currentCat,invalid]);
  assert.deepEqual(Merge.prepare(merged,configDoc(fork,nextCat)).conflicts,[]);
 }
});

test('a source page can describe a script but cannot act as its effective download URL',async()=>{
 for(const [provider,detail,invalid] of [
   ['scriptcat','https://scriptcat.org/script-show-page/367',['https://scriptcat.org/scripts/code/367/','https://scriptcat.org/script-show-page/367/feedback']],
   ['greasyfork','https://greasyfork.org/zh-CN/scripts/367-example',['https://greasyfork.org/scripts/367-example/feedback','https://update.greasyfork.org/scripts/367/']]
 ]){
  const good=catalogRow(provider,367);
  good.info.url=detail;
  for(const link of [detail,...invalid]){
   for(const fallback of [false,true]){
    const page=catalogPage(()=>{throw Error('unexpected call');});
    const old=structuredClone(good);
    if(fallback){old.url=link;delete old.info.code_url;}else old.info.code_url=link;
    page.scripts.push(old);
    assert.equal(page.isAlreadyInstalled(good),false);
    await page.updateAllInfo();
    await page.showScriptVersionList(old);
    assert.equal(page.calls.length,0);
    page.onAddScript(good);
    assert.deepEqual(page.scripts,[old,good]);
    const plan=Merge.prepare(configDoc(good),configDoc(old),{defaults:configDoc(good)});
    assert.deepEqual(plan.conflicts,[]);
    assert.deepEqual(plan.finish({}).render.scripts,[good,old]);
   }
  }
  const page=catalogPage(()=>{throw Error('unexpected call');});
  // An older export can still use the detail page as its top-level source.
  page.scripts.push({...good,url:detail});
  assert.equal(page.isAlreadyInstalled(good),true);
 }
});
test('the same effective URL drives legacy selection, refresh and launch until automatic updates are restored',async()=>{
 for(const provider of ['greasyfork','scriptcat']){
  const fork=provider==='greasyfork';
  const page=catalogPage(fork?forkReply:(_,url)=>url.endsWith('/versions')?
    {data:{list:[{version:'5.10.7',script_id:367},{version:'5.10.6',script_id:367}]}}:{data:catRow(367)});
  const old=fork?{id:forkInfo.id,url:forkVersions[1].code_url,info:{...forkInfo}}:catalogRow(provider,367);
  if(!fork)old.url='https://scriptcat.org/scripts/code/367/'+encodeURIComponent(old.info.name)+'.user.js?version=5.10.6';
  delete old.info.code_url;
  page.scripts.push(old);
  await page.showScriptVersionList(old);
  assert.equal(page.getVersionSelectorCurrentScriptVersion(),fork?'5.8.0':'5.10.6');
  if(fork)delete old.info.code_url;
  await page.updateAllInfo();
  assert.equal(old.info.code_url,old.url);
  await page.showScriptVersionList(old);
  page.changeScriptVersion(page.state.versionSelector.list[0]);
  assert.equal(old.info.code_url,fork?forkInfo.code_url:old.url.split('?')[0]);
  await page.updateAllInfo();
  assert.equal(old.info.code_url,fork?forkInfo.code_url:old.url.split('?')[0]);
 }
});
test('malformed ScriptCat name encoding is a single skipped row and valid supplementary characters survive',async()=>{
 const list=[catRow(367,'\ud800'),catRow(368,'\udfff'),catRow(369,'demo \u{1f9ed}')];
 const page=catalogPage(()=>({data:{list}}));
 await page.searchOne(page.cat,'encoding');
 assert.deepEqual(Array.from(page.cat.list,s=>s.id),[369]);
 assert.equal(decodeURIComponent(new URL(page.cat.list[0].url).pathname),'/scripts/code/369/demo \u{1f9ed}.user.js');
 assert.match(page.cat.warning,/忽略 2/);
 list.pop();
 await page.searchOne(page.cat,'malformed');
 assert.match(page.cat.error,/格式异常/);
});


test('catalog records with only info.code_url still match the correct provider and reject detail pages',async()=>{
 for(const provider of ['scriptcat','greasyfork']){
  const good=catalogRow(provider,367),stored={info:{...good.info}};
  const page=catalogPage(()=>{throw Error('unexpected request');});
  page.scripts.push(stored);
  assert.equal(page.isAlreadyInstalled(good),true);
  page.onAddScript(good);
  assert.equal(page.scripts.length,1);
  const plan=Merge.prepare(configDoc(stored),configDoc(good),{defaults:configDoc(stored)});
  assert.equal(plan.finish({}).render.scripts.length,1);
  stored.info.code_url=provider==='scriptcat'?'https://scriptcat.org/script-show-page/367':'https://greasyfork.org/scripts/367-test';
  assert.equal(page.isAlreadyInstalled(good),false);
  page.onAddScript(good);
  assert.equal(page.scripts.length,2);
 }
});
test('GreasyFork search isolates malformed rows, invalid links and mixed sources',async()=>{
 const bad=[null,{...forkInfo,name:' '},{...forkInfo,version:''},{...forkInfo,version:'\udfff'},
  {...forkInfo,code_url:forkInfo.url},{...forkInfo,code_url:forkInfo.code_url.replace('457151','456')},
  {...forkInfo,code_url:'https://scriptcat.org/scripts/code/457151/test.user.js',url:'https://scriptcat.org/script-show-page/457151'}];
 const page=catalogPage(()=>bad);
 bad.splice(1,0,forkInfo);
 await page.searchOne(page.fork,'mixed');
 assert.deepEqual(Array.from(page.fork.list,r=>r.id),[457151]);
 assert.match(page.fork.warning,/忽略 7/);
 bad.splice(1,1);
 await page.searchOne(page.fork,'all bad');
 assert.match(page.fork.error,/格式异常/);
 bad.length=0;
 await page.searchOne(page.fork,'none');
 assert.equal(page.fork.error,'');
});
test('invalid ScriptCat versions are not offered for installation and a valid supplementary character survives',async()=>{
 const page=catalogPage(()=>({data:{list:['\ud800','\udfff','5.\u{1f9ed}'].map((version,i)=>({...catRow(367+i),script:{version}}))}}));
 await page.searchOne(page.cat,'version');
 assert.deepEqual(Array.from(page.cat.list,r=>r.id),[369]);
 assert.match(page.cat.warning,/忽略 2/);
});
test('version choices ignore duplicates and malformed history but never promote an older version when latest is invalid',async()=>{
 for(const fork of [true,false]){
  const list=fork?[...forkVersions]:['5.10.7','5.10.6','5.10.5'].map(version=>({version,script_id:367}));
  const page=catalogPage(()=>fork?list:{data:{list}});
  const script=fork?{id:forkInfo.id,url:forkInfo.code_url,info:{...forkInfo}}:catalogRow('scriptcat',367);
  page.scripts.push(script);
  list.splice(2,0,list[1],{...list[1],version:' '},{...list[1],version:'\ud800'},null);
  await page.showScriptVersionList(script);
  assert.equal(page.state.versionSelector.visible,true);
  assert.deepEqual(Array.from(page.state.versionSelector.list,r=>r.version),[list[0].version,list[1].version,list.at(-1).version]);
  const untouched=script.info.code_url;
  list[0]={...list[0],version:' '};
  await page.showScriptVersionList(script);
  assert.equal(page.state.versionSelector.visible,false);
  assert.match(page.notices.at(-1)[1],/格式异常/);
  assert.equal(script.info.code_url,untouched);
 }
});
test('detail refresh preserves the last valid record on invalid text or inconsistent GreasyFork metadata',async()=>{
 for(const bad of [{...forkInfo,version:' '},{...forkInfo,id:12},{...forkInfo,name:'\udfff'}]){
  const page=catalogPage(()=>bad);
  const script={id:forkInfo.id,url:forkInfo.code_url,info:{...forkInfo}};
  page.scripts.push(script);
  await page.updateAllInfo();
  assert.equal(page.state.script_status[script.url],'error');
  assert.deepEqual(script.info,forkInfo);
 }
});

test('Removing an in-flight script frees version selection and late replies cannot disturb a re-added script',async()=>{
 for(const lateError of [true,false]){
  const pending=[];
  const page=catalogPage((method,url)=>url.endsWith('/versions.json')
   ?new Promise((resolve,reject)=>pending.push({resolve,reject})):forkReply(method,url));
  await page.searchOne(page.fork,'fixture');
  const [result]=page.fork.list;
  page.onAddScript(result);
  const [first]=page.scripts;
  const selector=page.state.versionSelector;
  const old=page.showScriptVersionList(first);
  assert.equal(selector.loading,true);
  page.onRemoveScript(first);
  assert.equal(selector.loading,false);
  assert.equal(selector.currentScript,undefined);
  page.onAddScript(result);
  const [current]=page.scripts;
  const active=page.showScriptVersionList(current);
  assert.equal(pending.length,2);
  const count=page.notices.length;
  if(lateError) pending[0].reject(Error('HTTP 429'));
  else pending[0].resolve(forkVersions);
  await old;
  assert.equal(page.notices.length,count);
  assert.equal(selector.currentScript,current);
  assert.equal(selector.loading,true);
  assert.equal(selector.visible,false);
  pending[1].resolve(forkVersions);
  await active;
  assert.equal(selector.loading,false);
  assert.equal(selector.visible,true);
  page.changeScriptVersion(selector.list[1]);
  assert.equal(current.info.pinned_version,'5.8.0');
  assert.equal(first.info.pinned_version,undefined);
 }
});

for(const source of ['cat','fork'])for(const rejectOld of [false,true]){
 test('Manual refresh ignores removed '+source+' details after re-add ('+(rejectOld?'failure':'success')+')',async()=>{
  let pending,requests=0;
  const page=catalogPage((method,url)=>{
   const fork=source==='fork';
   if(!url.endsWith(fork?'/457151.json':'/367'))return fork?forkReply(method,url):{data:{list:[catRow(367)]}};
   if(++requests===1)return new Promise((resolve,reject)=>pending={resolve,reject});
   return fork?forkInfo:{data:catRow(367)};
  });
  await page.searchOne(page[source],'fixture');
  const [result]=page[source].list;
  page.onAddScript(result);
  const [removed]=page.scripts;
  const old=page.updateAllInfo(true);
  page.onRemoveScript(removed);
  page.onAddScript(result);
  const [current]=page.scripts;
  current.enable=false;
  const before=JSON.stringify(current);
  if(rejectOld)pending.reject(Error('offline'));
  else pending.resolve(source==='fork'?{...forkInfo,name:'stale'}:{data:{...catRow(367),name:'stale'}});
  await old;
  assert.deepEqual(page.notices,[]);
  assert.equal(JSON.stringify(current),before);
  assert.equal(requests,1);
  await page.updateAllInfo(true);
  assert.equal(requests,2);
  assert.deepEqual(page.notices,[['success','已更新 1 个脚本的信息。']]);
  assert.equal(current.enable,false);
 });
}
test('Empty manual refresh still explains when no catalog entries exist',async()=>{
 const page=catalogPage(()=>{throw Error('unexpected request');});
 await page.updateAllInfo();
 assert.deepEqual(page.notices,[]);
 await page.updateAllInfo(true);
 assert.deepEqual(page.notices,[['info','没有可更新的网络脚本。']]);
 assert.equal(page.calls.length,0);
});
test('Manual refresh counts only entries still present after both providers finish',async()=>{
 for(const failFirst of [false,true]){
  let finish;
  const page=catalogPage((method,url)=>{
   if(url.endsWith('/457151.json'))return new Promise(resolve=>finish=resolve);
   if(url.endsWith('/367')){if(failFirst)throw Error('offline');return {data:catRow(367)};}
   return url.includes('greasyfork.org')?forkReply(method,url):{data:{list:[catRow(367)]}};
  });
  for(const name of ['cat','fork']){
   await page.searchOne(page[name],'fixture');
   page.onAddScript(page[name].list[0]);
  }
  const [removed]=page.scripts;
  const old=page.updateAllInfo(true);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(page.state.script_status[removed.url],failFirst?'error':'done');
  page.onRemoveScript(removed);
  page.onAddScript(page.cat.list[0]);
  finish(forkInfo);
  await old;
  assert.deepEqual(page.notices,[['success','已更新 1 个脚本的信息。']]);
 }
});

for(const scenario of ['removed','re-added','retained','partial','present','network-failure']){
 test('Refresh rechecks local script membership before reporting a missing file: '+scenario,async()=>{
  let release;
  const reads=[];
  const page=catalogPage((method,url)=>url.endsWith('/457151.json')?
   new Promise((resolve,reject)=>release={resolve,reject}):forkReply(method,url),{
   callSync(operation,url){
    assert.equal(operation,'existsSync');
    reads.push(url);
    return scenario==='present';
   }
  });
  await page.searchOne(page.fork,'fixture');
  page.onAddScript(page.fork.list[0]);
  const local={isLocalScript:true,url:'file:///synthetic/missing.user.js'};
  page.scripts.push(local);
  if(scenario==='partial')page.scripts.push({...local,url:'file:///synthetic/other.user.js'});
  const pending=page.updateAllInfo(true);
  const expectedReads=page.scripts.slice(1).map(s=>s.url);
  assert.deepEqual(reads,expectedReads);
  if(scenario!=='retained')page.onRemoveScript(local);
  if(scenario==='re-added')page.scripts.push({...local});
  assert.deepEqual(page.notices,[]);
  if(scenario==='network-failure')release.reject(Error('fixture offline'));
  else release.resolve({...forkInfo,name:'refreshed'});
  await pending;
  assert.deepEqual(reads,expectedReads);
  assert.equal(page.notices.length,1);
  if(scenario==='network-failure'){
   assert.equal(page.notices[0][0],'warning');
   assert.match(page.notices[0][1],/已更新 0 个脚本，1 个更新失败/);
  }else{
   assert.equal(page.scripts[0].info.name,'refreshed');
   assert.deepEqual(page.notices[0],['partial','retained'].includes(scenario)?
    ['warning','1 个本地脚本不存在，请检查文件路径。']:['success','已更新 1 个脚本的信息。']);
  }
 });
}
