'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const Core=require('../src/fusion/soutijiang.cjs');
const recorded=require('./fixtures/soutijiang-choice-2600.json');
const permutations=items=>items.length?items.flatMap((item,i)=>permutations(items.filter((_,j)=>i!==j)).map(rest=>[item,...rest])):[[]];

// Three real failures reproduced on 2026-12-03. No account/session data retained.
for(const [i,row] of recorded.entries()){
 test(`recorded SolveExercise dotted multiple answer ${i+1}`,()=>{
  assert.equal(Core.parseSolve(row.question,row.solve).answer,row.expected);
 });
 test(`restricted screenshot falls through pool and gateway to recorded solve ${i+1}`,async t=>{
  const fs=require('node:fs'),path=require('node:path');
  const {createPool}=require('../src/fusion/soutijiang-pool.cjs'),{createGateway}=require('../src/fusion/gateway/index.cjs');
  const base=path.resolve(process.env.XBT_TEST_TMP||process.cwd()),root=fs.mkdtempSync(path.join(base,'souti-dotted-')),calls=[];
  const controller={data:{profiles:{fixture:{soutijiangEnabled:true,soutijiangMethods:{screenshot:true,solve:true},soutijiangAccounts:{items:[{id:'default',enabled:true,remark:''}]}}}}};
  const pool=createPool({root,controller,minimumIntervalMs:0,sessionFactory:async()=>({user:async()=>({loggedIn:true,providerUid:'fixture'}),image:async()=>'',closed:()=>false,close:async()=>{},screenshot:async()=>{throw Error('restricted screenshot must not run');},message:async type=>{calls.push(type);return row.solve;}})});
  pool.saved={fixture:{default:{methodRestrictions:{screenshot:true,solve:false}}}};
  pool.engine.extension=()=>({installed:true,compatible:true,version:'1.17.6'});
  const gateway=createGateway({mode:'live',accounts:[{id:'fixture',searchMethods:[{id:'soutijiang',enabled:true},{id:'xingchan-ai',enabled:false},{id:'xingchan-bank',enabled:false}]}],soutijiangSearch:(id,q)=>pool.query(id,q)});
  t.after(async()=>{await gateway.close();await pool.dispose();assert.equal(path.dirname(fs.realpathSync(root)),fs.realpathSync(base));fs.rmSync(root,{recursive:true});});
  assert.deepEqual(await gateway.queryBrowser('fixture',row.question),{kind:'hit',answer:row.expected});
  assert.deepEqual(calls,['SolveExercise']);assert.equal(pool.rows('fixture')[0].solveUsed,1);
 });
 test(`recorded bank summary and texts map consistently in all 24 orders ${i+1}`,()=>{
  const expectedTexts=new Set(row.question.options.filter(option=>row.expected.includes(option.label)).map(option=>option.text));
  for(const order of permutations(row.question.options)){
   const question={...row.question,options:order.map((option,index)=>({...option,label:String.fromCharCode(65+index)}))};
   const expected=question.options.filter(option=>expectedTexts.has(option.text)).map(option=>option.label).join('');
   assert.equal(Core.parseScreenshot(question,{message:row.bank}).answer,expected,order.map(option=>option.label).join(''));
  }
 });
}

const q={type:'multiple',title:'选出两种颜色。',options:[{label:'A',text:'红色'},{label:'B',text:'蓝色'},{label:'C',text:'圆形'}]};
const bank=answer=>({message:{errNo:0,list:[{question:q.title+'\nA. 圆形\nB. 红色\nC. 蓝色',answer}]}});
test('dotted letters use bank order; answer summaries never add extra selections',()=>{
 for(const answer of ['B.C.','BC<br/>B. 红色<br/>C. 蓝色','B.C.<br/>B. 红色<br/>C. 蓝色'])assert.equal(Core.parseScreenshot(q,bank(answer)).answer,'AB');
 assert.throws(()=>Core.parseScreenshot(q,{message:{errNo:0,list:[{question:q.title,answer:'B.C.'}]}}),e=>e.code==='soutijiang_answer_invalid');
});
test('conflicting or incomplete bank details remain errors',()=>{
 for(const answer of ['BC<br/>B. 红色','BC<br/>B. 红色<br/>B. 蓝色','BC<br/>A. 红色<br/>C. 蓝色','BC<br/>B. 红色<br/>C. 绿色','BC<br/>解析尚未确定'])assert.throws(()=>Core.parseScreenshot(q,bank(answer)),e=>e.code==='soutijiang_answer_invalid',answer);
 const conflict=bank('BC<br/>B. 红色<br/>C. 蓝色');conflict.message.list.push({question:q.title,answer:'A. 圆形'});
 assert.throws(()=>Core.parseScreenshot(q,conflict),e=>e.code==='soutijiang_answer_ambiguous');
});
test('dotted formats do not weaken the complete-answer or option guards',()=>{
 for(const value of ['A.B.','Ａ．Ｂ．','A. B.','A、B','A,B'])assert.equal(Core.parseSolve(q,{errNo:0,result:{option:value}}).answer,'AB');
 for(const value of ['A.B. 可能','答案可能是 A.B.','A.B.Z.','A.B.\n解析尚未确定'])assert.throws(()=>Core.parseSolve(q,{errNo:0,result:{option:value}}),e=>e.code==='soutijiang_answer_invalid');
 assert.throws(()=>Core.parseSolve({...q,type:'single'},{errNo:0,result:{option:'A.B.'}}),e=>e.code==='soutijiang_answer_invalid');
 assert.equal(Core.parseScreenshotAi(q,{message:{errNo:0,aiText:'# 答案\nA.B.\n# 解析\nC 不符合'}}).answer,'AB');
 assert.throws(()=>Core.parseScreenshotAi(q,{message:{errNo:0,aiText:'# 解析\nA.B. 仍需判断'}}),e=>e.code==='soutijiang_answer_invalid');
});
