'use strict';
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const test=require('node:test'),assert=require('node:assert/strict');
function provider(reply){
 const code=fs.readFileSync(path.join(__dirname,'../src/ocs-app/public/assets/index.c87a5b08.js'),'utf8').replace(/\r\n/g,'\n');
 const start=code.indexOf('  scriptSearchEngines: [')+'  scriptSearchEngines: '.length;
 const end=code.indexOf('\n  ]\n});',start)+4;
 const calls=[];
 const engines=vm.runInNewContext('('+code.slice(start,end)+')',{URLSearchParams,URL,Date,remote:{methods:{call:async(...args)=>{calls.push(args);return reply(...args);}}}});
 return {engine:engines.find(e=>e.type==='greasyfork'),calls};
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
