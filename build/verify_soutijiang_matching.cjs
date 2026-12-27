'use strict';
// Original official mounted UI hook + original executor, with synthetic service replies.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=process.env.XBT_RUNTIME_ROOT,qa=process.env.XBT_QA_ROOT,source=path.resolve(__dirname,'..');
if(!root||!qa)throw Error('Set XBT_RUNTIME_ROOT and XBT_QA_ROOT');
const {chromium}=require(root+'/ocs-lab/resources/app/node_modules/playwright-core');
const adapter=require(process.env.XBT_ADAPTER||path.join(source,'src/fusion/soutijiang-homework.cjs'));
const fixture=require('./fixtures/soutijiang-matching.cjs');
const profile=fs.mkdtempSync(path.join(qa,'matching-profile-'));
function verifyMatchingQuestion({index,questionText,options}){
 const group=Math.floor(index/10)+1,letters=Array.from(group===1?'ABCDEFGHIJ':'ABCDEFGHI');
 const paragraphs=letters.map(letter=>`[${letter}] Group ${group} paragraph ${letter}: a complete and distinct passage associated only with this group.`);
 const expectedOptions=letters.map(letter=>`${letter}. 段落 ${letter}`);
 const expectedText=[
  `Group ${group}: match each statement with the correct paragraph.`,'','【阅读原文】',...paragraphs,'',
  '【本题】','根据上文，选择与下列陈述最相符的段落字母。',`(${index%10+1}) 【单选题】Statement ${index+1}?`,
  '【选项】',...expectedOptions
 ].join('\n');
 assert.deepEqual(options,expectedOptions,`matching options for child ${index+1}`);
 assert.equal(questionText,expectedText,`all paragraphs of group ${group}, one statement and separate option lines for child ${index+1}`);
}
(async()=>{let context,attachment;const report={passed:false,synthetic:true};try{
 context=await chromium.launchPersistentContext(profile,{executablePath:root+'/ocs-lab/resources/bin/chrome/chrome/chrome.exe',headless:false,ignoreDefaultArgs:['--disable-extensions'],args:['--headless=new','--no-proxy-server','--disable-component-update','--disable-extensions-except='+root+'/ocs-profile/downloads/extensions/daxuesoutijiang','--load-extension='+root+'/ocs-profile/downloads/extensions/daxuesoutijiang']});
 await context.route(/^https?:/,r=>r.request().url()==='https://i.chaoxing.com/mooc-ans/mooc2/work/dowork?fixture=1'?r.fulfill({contentType:'text/html',body:fixture()}):r.abort());
 const page=await context.newPage(),cdp=await context.newCDPSession(page),worlds=[];cdp.on('Runtime.executionContextCreated',({context})=>worlds.push(context));await cdp.send('Runtime.enable');
 await page.goto('https://i.chaoxing.com/mooc-ans/mooc2/work/dowork?fixture=1',{waitUntil:'domcontentloaded'});
 let world;for(let n=0;n<100;n++){world=worlds.find(w=>w.origin==='chrome-extension://egfkhocobmgeafdbjbphhfdfbmlobgdc');if(world){const r=await cdp.send('Runtime.evaluate',{contextId:world.id,expression:'!!globalThis.parcelRequire4416?.modules?.["8OitU"]',returnByValue:true});if(r.result.value)break;}await new Promise(r=>setTimeout(r,100));}
 const run=async expression=>{const r=await cdp.send('Runtime.evaluate',{contextId:world.id,expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value;};
 report.before=await run('('+async function(){
  const r=parcelRequire4416,vue=r('exhC9'),state=r('x56xj'),requests=[];state.workStatus.value=state.BrushExamStatus.start;state.hasDoneTask.value=state.ExamAnswerMode.skip;
  const noop=()=>{},bus={on:noop,off:noop,emit:noop},ref=vue.ref;
  const overrides={vue,'./cxExamVar':state,'@components/BrushCourse/hooks/brushVar':{toastText:ref('')},
   '@components/AiChat/hooks/commonVar':{vipAnswerLimitNoticeShown:ref(false),vipAnswerLimitReached:ref(false)},
   '@utils/storage':{storage:{get:async()=> '1',set:async()=>{}}},
   '@common/message/solveExercise':{solveExerciseRequest:async q=>{requests.push(q);return {errNo:0,result:{index:q.index,option:String.fromCharCode(65+(q.index%(q.options.length||4))),questionType:q.questionType,isAccurate:1}};}},
   '@utils/util':{sleep:async()=>{}},'~utils/chrome':{sendToBackground:noop},'~utils/aegis':{APMPlusSendEvent:noop},'@utils/track':{zstrack:noop},
   '@utils/cxDom':{handleCourseList:async()=>({courseId:'fixture',courseName:'fixture'})},'@utils/mittBus':{__esModule:true,default:bus},
   '~components/AiChat/hooks/useNewPanelVar':{__esModule:true,default:()=>({createAndInsertReplyMessage:noop,resetBrushExam:noop,stopCurrentBrushTasks:noop})}};
  const entry=r.modules.i7V6v,executor={exports:{}};entry[0](key=>Object.hasOwn(overrides,key)?overrides[key]:r(entry[1][key]),executor,executor.exports);
  const homeEntry=r.modules['8OitU'],home={exports:{}},homeDeps={vue,'~components/BrushExam/hooks/cxExamVar':state,'~components/BrushExam/hooks/useCxExam':executor.exports,'@utils/track':{zstrack:noop},'~utils/aegis':{APMPlusSendEvent:noop},'@utils/mittBus':{__esModule:true,default:bus},'@utils/util':{sleep:async()=>{}},'./commonVar':{resetVipAnswerLimitState:noop,enableExam:ref(false)}};
  homeEntry[0](key=>Object.hasOwn(homeDeps,key)?homeDeps[key]:r(homeEntry[1][key]),home,home.exports);
  const host=document.createElement('div');host.id='qa-control-host';host.style.cssText='position:fixed;z-index:2147483647;left:10px;top:10px;background:white;padding:20px';document.body.append(host);const shadow=host.attachShadow({mode:'open'}),slot=document.createElement('div');shadow.append(slot);
  const app=vue.createApp({setup(){const ui=home.exports.useBrushExamHome();return()=>vue.h('button',{id:'qa-start',onClick:ui.handleStartCxExam},'开始答题');}});app.mount(slot);await vue.nextTick();globalThis.__qaEntry={state,requests,app};return {cachedCount:state.questionCount.value,groups:state.topicsArr.value.map(g=>g.arr.length)};
 }.toString()+')()');
 assert.equal(report.before.cachedCount,3,'official onMounted caches the three parents before adaptation');
 attachment=await adapter.attach(context,{root});
 await page.locator('#qa-start').click();
 for(let n=0;n<100;n++){const done=await run('__qaEntry.state.workStatus.value === "done"');if(done)break;await new Promise(r=>setTimeout(r,50));}
 const {requests,...after}=await run(`(()=>{const {state,requests}=__qaEntry;return {count:state.questionCount.value,status:state.workStatus.value,requests:requests.map(q=>({id:q.questionId,index:q.index,type:q.questionType,options:q.options,questionText:q.questionText})),filled:[...document.querySelectorAll('.B-answerCon')].map(e=>e.querySelector('.check_answer')?.getAttribute('data')||''),serialized:[...document.querySelectorAll('.bTypeWrap')].map(e=>JSON.parse(e.previousElementSibling.value).map(r=>r.content)),adapter:__xuebutongSoutiHomework.summary()};})()`);
 report.after={...after,requests:requests.map(({id,index,type,options,questionText})=>({id,index,type,optionCount:options.length,textLength:questionText.length}))};
 const expected=process.env.XBT_EXPECT_REPRO==='1'?3:30;
 assert.equal(report.after.count,expected);assert.equal(report.after.requests.length,expected===30?29:3);assert.equal(report.after.status,'done');
 if(expected===30){
  assert.deepEqual(report.after.filled,Array.from({length:30},(_,i)=>String.fromCharCode(65+i%(i<10?10:9))));
  assert.deepEqual(report.after.serialized.flat(),report.after.filled);assert.equal(new Set(report.after.requests.map(q=>q.id)).size,29);
  assert.deepEqual(requests.map(q=>q.index),Array.from({length:29},(_,i)=>i+1),'skip only the already saved first child');
  for(const request of requests){assert.equal(request.type,'单选题');verifyMatchingQuestion(request);}
  // The saved child must still have complete context if the user later switches to redo mode.
  verifyMatchingQuestion(await run(`(()=>{const first=document.getElementsByClassName('questionLi')[0];return {index:0,questionText:first.innerText,options:Array.from(first.getElementsByClassName('answerBg'),e=>e.innerText.trim())};})()`));
  assert.equal(await page.locator('.questionLi').count(),3);assert.equal(await page.locator('#topicNumberScroll li').count(),3);
  report.unsupported=await run(`(()=>{const before=[...document.querySelectorAll('.bTypeWrap')].map(e=>e.previousElementSibling.value);document.querySelector('.B-answerCon span').remove();const missing=__xuebutongSoutiHomework.summary();const image=document.createElement('img');document.querySelectorAll('.bTypeWrap')[1].querySelector('.stem_answer').append(image);const imageFallback=__xuebutongSoutiHomework.summary();return {missing,imageFallback,answersUnchanged:JSON.stringify(before)===JSON.stringify([...document.querySelectorAll('.bTypeWrap')].map(e=>e.previousElementSibling.value)),finishedCount:__qaEntry.state.questionCount.value};})()`);
  assert.equal(report.unsupported.missing.questions,21);assert.equal(report.unsupported.imageFallback.questions,12);assert(report.unsupported.answersUnchanged);assert.equal(report.unsupported.finishedCount,30);
 }
 report.passed=true;report.reproduced=expected===3;
}catch(error){report.error=String(error.stack).slice(0,1500);process.exitCode=1;}finally{
 await attachment?.dispose();await context?.close();assert.equal(path.dirname(profile),path.resolve(qa));fs.rmSync(profile,{recursive:true,force:true});
 const file=process.env.XBT_EXPECT_REPRO==='1'?'matching-ui-before.json':'matching-ui-after.json';fs.writeFileSync(path.join(qa,file),JSON.stringify(report,null,2));console.log(JSON.stringify(report));
}})();
