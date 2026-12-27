'use strict';
// Execute the unmodified official bundled mobilelearn function in an isolated
// dependency harness. These are interface tests, not a real classroom task.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'../assets/defaults/ocs.upstream.user.js'),'utf8');
function between(text,start,end){const first=text.indexOf(start);assert(first>=0&&text.indexOf(start,first+1)<0,'unique source start');const last=text.indexOf(end,first+start.length);assert(last>first,'source end');return text.slice(first,last);}
const body=between(source,'  function mobilelearn(opts) {','  function questionnaire(opts) {');
const format=between(source,'  function formatCompletionAnswer(answer) {','  function workOrExam$1(');
function harness(){
 const messages=[],events=[],saves=[],searches=[];let options,resolveWork,rejectWork;
 const context=vm.createContext({
  console:{error(){}},
  lib:{$message:{info:value=>messages.push(value),error:value=>messages.push(value)},$qs:(owner,selector)=>{saves.push({selector,owner});return owner?.save;}},
  $:{sleep:async()=>{}},
  CommonProject:{scripts:{workResults:{methods:{init(){},fillAll:async()=>{},update:async()=>{}}}}},
  BackgroundProject:{scripts:{dev:{cfg:{enable_answerer_debug:false}}}},
  OCSWorker:class {constructor(value){options=value;}doWork(){return new Promise((resolve,reject)=>{resolveWork=resolve;rejectWork=reject;});}emit(value){events.push(value);}},
  createCommonAnswerer:value=>{searches.push(value);return value;},
  extractTextWithImages:element=>({text:element.innerText}),
  removeRedundantWords:(text,words)=>words.reduce((out,word)=>out.split(word).join(''),text),
  StringUtils:{of:text=>({nowrap(){return this;},nospace(){text=text.replace(/\s/g,'');return this;},toString:()=>text})},
  simplifyWorkResult:(_row,_transform,index)=>({index})
 });
 const mobilelearn=vm.runInContext(format+'\n('+body.trim()+')',context);
 mobilelearn({redundanceWordsText:'【单选题】',answerSeparators:',,;',thread:2,answererWrappers:[{name:'fixture-bank'}],period:3});
 return {options,messages,events,saves,searches,finish:async()=>{resolveWork();await new Promise(setImmediate);},fail:async()=>{rejectWork(Error('fixture-source-failure'));await new Promise(setImmediate);}};
}
test('official classroom route waits for question DOM and decrypted font before answer worker',()=>{
 const route=between(source,'      mobilelearn: new lib.Script({','      autoRead: new lib.Script({');
 assert.match(route,/\/page\/quiz\/stu\/answerQuestion2/);
 assert.match(route,/\/page\/active\/stuActiveList/);
 assert(route.indexOf('await waitForElement(".left-question-list")')<route.indexOf('await ensureCxFontDecrypted()'));
 assert(route.indexOf('await ensureCxFontDecrypted()')<route.indexOf('workerProvider: (opts) => mobilelearn(opts)'));
 assert.match(route,/iframe_control: true/);
});
test('actual classroom worker exposes selectors, bank configuration and clean title text',()=>{
 const h=harness();assert.equal(h.options.root,'.question-item');assert.equal(h.options.elements.titles,'.question-name .html-content-box');assert.equal(h.options.elements.options,'.option-result');assert.equal(h.options.thread,2);
 assert.equal(h.searches[0].answererWrappers[0].name,'fixture-bank');
 const element={innerText:'【单选题】 测试题干',cloneNode:()=>({innerText:'【单选题】 测试题干'})};
 assert.equal(h.searches[0].titleTransform({titles:[element]}),'测试题干');
});
test('actual classroom type resolver covers single, multiple, judgement and completion',()=>{
 const {options}=harness();const type=(name,count)=>options.work.type({root:{classList:{contains:value=>value===name}},elements:{options:new Array(count)}});
 assert.equal(type('single-choice',4),'single');assert.equal(type('multiple-choice',4),'multiple');assert.equal(type('',2),'judgement');assert.equal(type('',3),'completion');
});
test('actual choice handler respects already selected options instead of toggling them off',async()=>{
 const {options}=harness();let clicks=0;const option=active=>({classList:{contains:()=>active},click:()=>clicks++});
 for(const type of ['single','multiple','judgement']){await options.work.handler(type,'A',option(false),{});await options.work.handler(type,'A',option(true),{});}
 assert.equal(clicks,3);
});
test('actual completion handler fills plain/editor controls and invokes page saveQuestion control',async()=>{
 const h=harness();let saved=0;const textarea={},frame={contentDocument:{body:{}}},owner={save:{click:()=>saved++}};
 const option={querySelector:selector=>selector==='textarea'?textarea:frame,parentElement:{parentElement:owner}};
 await h.options.work.handler('completion','fixture answer',option,{});
 assert.equal(textarea.value,'fixture answer');assert.equal(frame.contentDocument.body.innerHTML,'fixture answer');assert.equal(saved,1);assert.equal(h.saves[0].selector,'[onclick*=saveQuestion]');
 await h.options.work.handler('completion','\\frac{3}{5}',option,{});
 assert.equal(textarea.value,'3/5');assert.equal(frame.contentDocument.body.innerHTML,'3/5');assert.equal(saved,2);
});
test('worker completion explicitly requires user save/submit and makes no final submission',async()=>{
 const h=harness();await h.finish();assert.deepEqual(h.events,['done']);assert.equal(h.saves.length,0);
 assert(h.messages.some(value=>String(value?.content||value).includes('请自行检查后保存或提交')));
});
test('answer-source failure remains an error rather than reporting classroom completion',async()=>{
 const h=harness();await h.fail();assert.deepEqual(h.events,[]);assert(h.messages.some(value=>String(value).includes('fixture-source-failure')));
});
