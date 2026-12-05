'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),http=require('node:http');
const source=fs.readFileSync(path.join(__dirname,'../assets/defaults/ocs.user.js'),'utf8');
function between(start,end){const i=source.indexOf(start),j=source.indexOf(end,i+start.length);assert(i>=0&&j>i);return source.slice(i,j);}
test('actual enhanced OCS cache uses complete context and retains identical-question hits',async()=>{
 const caches=[],cfg={imageOptimize:false,answererWrappers:[{fusionContext:'account-settings-1'}]},store={get:()=>true},elements={options:[{text:'3'},{text:'4'}]},ctx={type:'single'},searches=[];
 const context=vm.createContext({globalThis:{XBTExtraTasks:{courseName:()=> '数学'}},lib:{$store:store,$message:{warn(){}}},$:{sleep:async()=>{}},CommonProject:{scripts:{settings:{cfg}}},BackgroundProject:{scripts:{data:{methods:{}}}},extractTextWithImages:o=>({text:o.text}),buildAnswererEnv:async p=>({env:{...p},imageUrls:[]}),defaultAnswerWrapperHandler:async(w,env)=>{searches.push(env);return[{name:'fixture',results:[{question:env.title,answer:env.fusionOptions.indexOf('4')===1?'B':'A'}]}];}});
 context.globalThis.XBTManualMaterials={reason:()=>''};
 const find=vm.runInContext('('+between('  function findInQuestionCaches(', '  function onDevtoolsOpen(').trim()+')',context);
 context.BackgroundProject.scripts.data.methods.searchAnswerInCaches=async(title,search,key)=>{const hit=find(caches,title,key);if(hit.length)return hit;const result=await search();for(const info of result)for(const r of info.results)caches.push({title,answer:r.answer,from:info.name,fusionContext:r.extra_data.fusionContext});return result;};
 const create=vm.runInContext('('+between('  function createCommonAnswerer(options) {','  function workPreCheckMessage(').trim()+')',context),answer=create({period:0,titleTransform:()=> '哪一个数是偶数？'});
 ctx.elements=elements;
 assert.equal((await answer(elements,ctx))[0].results[0].answer,'B');
 assert.equal((await answer(elements,ctx))[0].results[0].answer,'B');assert.equal(searches.length,1);
 elements.options.reverse();assert.equal((await answer(elements,ctx))[0].results[0].answer,'A');assert.equal(searches.length,2);
 cfg.answererWrappers[0].fusionContext='account-settings-2';await answer(elements,ctx);assert.equal(searches.length,3);
 assert.equal(find([{title:'哪一个数是偶数？',answer:'D'}],'哪一个数是偶数？','new-context').length,0);
});
test('custom wrapper receives blanks, course, task kind and images through real HTTP',async t=>{
 let received;const server=http.createServer(async(req,res)=>{let raw='';for await(const b of req)raw+=b;received=JSON.parse(raw);res.end(JSON.stringify({answer:['北京','上海']}));});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));
 const adapter=require('../src/fusion/ocs-wrapper-adapter.cjs').createWrapperAdapter({wrapper:{url:'http://127.0.0.1:'+server.address().port,method:'post',data:{question:{handler:'return env=>env'}},handler:'return r=>[undefined,r.answer]'}});
 const q={title:'两空',type:'completion',options:[],blankCount:2,courseName:'地理',taskKind:'question',images:['data:image/png;base64,fixture']};await adapter(q);
 for(const key of ['blankCount','courseName','taskKind','images'])assert.deepEqual(received.question[key],q[key]);
});
test('inline image data reaches optimized question images without a network download',async()=>{
 const image='data:image/png;base64,aGVsbG8=',q={title:'图 <img src="'+image+'">',options:[]};let calls=0;
 const value=await require('../src/fusion/question-images.cjs').prepare(q,{read:async()=>{calls++;throw Error('no network');},convert:b=>b});
 assert.equal(calls,0);assert.deepEqual(value.images,[image]);assert(value.suggestion_title.includes('[图片1]'));
});
