'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),http=require('node:http');
const {buildPrompt,studentDescription}=require('../src/fusion/ai-study-prompt.cjs');
const {createGateway}=require('../src/fusion/gateway/index.cjs');
const methods=[{id:'xingchan-ai',enabled:true},{id:'xingchan-bank',enabled:false}];
const short={title:'讨论牛顿第二定律的适用条件',type:'short',options:[],courseName:'大学物理',images:[]};
test('ordinary short-answer questions stay factual even when their text contains discussion wording',()=>{
 const ordinary=buildPrompt(short,2025,new Date(2026,10,25));
 const discussion=buildPrompt({...short,taskKind:'discussion'},2025,new Date(2026,10,25));
 assert.match(ordinary,/大二学生/);assert.match(ordinary,/普通简答题直接回答知识点/);
 assert.doesNotMatch(ordinary,/以符合上述学年的大学生表达方式/);
 assert.match(discussion,/课堂讨论题/);assert.match(discussion,/每个子问题/);assert.match(discussion,/不捏造本人/);
 for(const text of [ordinary,discussion]){assert(text.includes(short.title));assert.match(text,/大学物理/);assert.match(text,/仅包含 answer 字段/);}
 assert.equal(studentDescription(2025,new Date(2026,7,31)),'大一学生');
 assert.equal(studentDescription(2025,new Date(2026,8,1)),'大二学生');assert.equal(studentDescription(null),'大学生');
});
async function server(t,fn){const s=http.createServer(fn);await new Promise(resolve=>s.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>s.close(resolve)));return 'http://127.0.0.1:'+s.address().port;}
test('direct AI gateway sends both templates and preserves every answer type',async t=>{
 const calls=[],cases=[
  {...short,type:'single',options:[{label:'A',text:'甲'},{label:'B',text:'乙'}],answer:'B'},
  {...short,type:'multiple',options:[{label:'A',text:'甲'},{label:'B',text:'乙'},{label:'C',text:'丙'}],answer:'AC'},
  {...short,type:'judgement',answer:'对'},
  {...short,type:'completion',blankCount:2,answer:['甲','乙']},
  {...short,answer:'普通简答正文'}, {...short,taskKind:'discussion',answer:'讨论观点与理由正文'}
 ];
 const url=await server(t,async(req,res)=>{let raw='';for await(const part of req)raw+=part;const body=JSON.parse(raw);const i=calls.push(body)-1;res.setHeader('Content-Type','application/json');res.end(JSON.stringify({choices:[{message:{content:JSON.stringify({answer:cases[i].answer})}}]}));});
 const gateway=createGateway({mode:'live',accounts:[{id:'fixture',enrollmentYear:2025,searchMethods:methods,ai:{endpoint:url+'/v1/chat/completions',model:'fixture',apiKey:'fixture',timeoutMs:2000}}]});t.after(()=>gateway.close());
 for(const q of cases)assert.deepEqual(await gateway.queryBrowser('fixture',q),{kind:'hit',answer:q.answer});
 assert.equal(calls.length,6);assert(calls.slice(0,5).every(c=>!c.messages[0].content.includes('以符合上述学年的大学生表达方式')));
 assert.match(calls[5].messages[0].content,/以符合上述学年的大学生表达方式/);
 assert.match(calls[3].messages[0].content,/填空数量：2 个/);
});
test('protected-provider route carries explicit discussion metadata and rejects invalid combinations',async t=>{
 const calls=[],url=await server(t,async(req,res)=>{let raw='';for await(const part of req)raw+=part;calls.push(JSON.parse(raw));res.setHeader('Content-Type','application/json');res.end(JSON.stringify({kind:'hit',answer:'正文'}));});
 const gateway=createGateway({mode:'live',accounts:[{id:'fixture',enrollmentYear:2025,searchMethods:methods,aiProviders:[{id:'xingchan-ai',driver:'xingchan-original-ai',baseUrl:'https://example.invalid/v1',endpoint:url+'/query',sessionToken:'fixture',model:'fixture',type:'openai',apiKey:'fixture',timeoutMs:2000}]}]});t.after(()=>gateway.close());
 for(const taskKind of ['question','discussion'])await gateway.queryBrowser('fixture',{...short,taskKind,enrollmentYear:2000});
 assert.deepEqual(calls.map(x=>x.taskKind),['question','discussion']);assert(calls.every(x=>x.enrollmentYear===2025));
 await assert.rejects(gateway.queryBrowser('fixture',{...short,taskKind:'invalid'}),e=>e.code==='invalid_question_task_kind');
 await assert.rejects(gateway.queryBrowser('fixture',{...short,type:'judgement',taskKind:'discussion'}),e=>e.code==='invalid_question_task_kind');
 assert.equal(calls.length,2);
});
