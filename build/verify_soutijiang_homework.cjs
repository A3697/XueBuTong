'use strict';
// Untouched official 1.17.6 executor + real Chromium DOM. All questions, answers
// and network responses below are synthetic; no learning account is opened.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=process.env.XBT_RUNTIME_ROOT,qa=process.env.XBT_QA_ROOT;if(!root||!qa)throw Error('Set XBT_RUNTIME_ROOT and XBT_QA_ROOT');
const {chromium}=require(path.join(root,'ocs-lab/resources/app/node_modules/playwright-core'));
const adapter=require('../src/fusion/soutijiang-homework.cjs'),profile=fs.mkdtempSync(path.join(qa,'compound-profile-'));
function fixture(){let questions='';for(let parent=0;parent<3;parent++){
 questions+=`<div class="questionLi singleQuesId" data="${100+parent}" id="question${100+parent}"><h3 class="mark_name">Passage ${parent+1}: a complete reading passage shared only by its five questions.</h3><input id="answertype${100+parent}" value="15"><div class="readComprehensionQues">`;
 for(let child=0;child<5;child++){const index=parent*5+child,id='q'+index;questions+=`<div class="reading_answer"><div class="reader_answer_tit"><span class="read_type">(单选题)</span> Question ${index+1}?</div><input id="answer${id}" type="hidden" value=""><div class="stem_answer">`;
 for(const letter of 'ABCD')questions+=`<div class="hoverDiv" data-q="${id}" data-a="${letter}" onclick="selectChoice(this)"><span class="num_option">${letter}</span><div class="answer_p">Option ${letter} for ${index+1}</div></div>`;
 questions+='</div></div>';}
 questions+='</div></div>';}
 return '<!doctype html><meta charset="utf-8"><title>Compound homework fixture</title><div id="topicNumberScroll"><div class="topicNumber_checkbox">阅读理解</div><ul class="topicNumber_list">'+[0,1,2].map(i=>`<li id="answerSheet${100+i}">${i+1}</li>`).join('')+'</ul></div><div id="submitFocus"></div>'+questions+`<script>window.submissions=0;function selectChoice(row){const input=document.getElementById('answer'+row.dataset.q);for(const el of row.parentNode.querySelectorAll('.num_option'))el.classList.remove('check_answer');row.querySelector('.num_option').classList.add('check_answer');input.value=row.dataset.a;}</script>`;
}
(async()=>{let context,attachment;const report={checks:[],synthetic:true};try{
 context=await chromium.launchPersistentContext(profile,{executablePath:path.join(root,'ocs-lab/resources/bin/chrome/chrome/chrome.exe'),headless:false,ignoreDefaultArgs:['--disable-extensions'],args:['--headless=new','--no-proxy-server','--disable-component-update','--disable-extensions-except='+path.join(root,'ocs-profile/downloads/extensions/daxuesoutijiang'),'--load-extension='+path.join(root,'ocs-profile/downloads/extensions/daxuesoutijiang')]});
 await context.route(/^https?:/,route=>route.request().url()==='https://i.chaoxing.com/mooc-ans/mooc2/work/dowork?fixture=1'?route.fulfill({contentType:'text/html',body:fixture()}):route.abort());
 attachment=await adapter.attach(context,{root,onError:message=>report.checks.push({warning:message})});
 const page=await context.newPage(),client=await context.newCDPSession(page),worlds=[];client.on('Runtime.executionContextCreated',({context})=>worlds.push(context));await client.send('Runtime.enable');
 await page.goto('https://i.chaoxing.com/mooc-ans/mooc2/work/dowork?fixture=1',{waitUntil:'domcontentloaded'});
 let world;for(let n=0;n<100;n++){world=worlds.find(w=>w.origin==='chrome-extension://egfkhocobmgeafdbjbphhfdfbmlobgdc');if(world){const r=await client.send('Runtime.evaluate',{contextId:world.id,expression:'!!globalThis.parcelRequire4416?.modules?.i7V6v && !!globalThis.__xuebutongSoutiHomework',returnByValue:true});if(r.result.value)break;}await new Promise(r=>setTimeout(r,100));}
 assert(world,'official extension world exists');
 const result=await client.send('Runtime.evaluate',{contextId:world.id,returnByValue:true,awaitPromise:true,expression:'('+async function(){
  const registry=parcelRequire4416,entry=registry.modules.i7V6v,ref=value=>({value}),requests=[];
  const state={questionCount:ref(0),topicsArr:ref([]),accurateCount:ref(0),notAccurateCount:ref(0),workStatus:ref('running'),hasDoneTask:ref('all'),reachLimit:ref(false),BrushExamStatus:{continue:'paused',done:'done'},ExamAnswerMode:{skip:'skip'}};
  const overrides={
   vue:{ref},'./cxExamVar':state,'@components/BrushCourse/hooks/brushVar':{toastText:ref('')},
   '@components/AiChat/hooks/commonVar':{vipAnswerLimitNoticeShown:ref(false),vipAnswerLimitReached:ref(false)},
   '@utils/storage':{storage:{get:async()=> '1',set:async()=>{}}},
   '@common/message/solveExercise':{solveExerciseRequest:async data=>{requests.push(data);return {errNo:0,result:{index:data.index,option:'ABCD'[data.index%4],questionType:data.questionType,isAccurate:1}};}},
   '@utils/util':{sleep:async()=>{}},'~utils/chrome':{sendToBackground(){}},'~utils/aegis':{APMPlusSendEvent(){}},'@utils/track':{zstrack(){}},
   '@utils/cxDom':{handleCourseList:async()=>({courseId:'fixture',courseName:'fixture'})},
   '@utils/mittBus':{__esModule:true,default:{emit(){}}},
   '~components/AiChat/hooks/useNewPanelVar':{__esModule:true,default:()=>({createAndInsertReplyMessage(){},resetBrushExam(){},stopCurrentBrushTasks(){}})}
  };
  let host=document.querySelector('#dx-sibebar-container');if(!host){host=document.createElement('div');host.id='dx-sibebar-container';host.attachShadow({mode:'open'});document.body.append(host);}if(!host.shadowRoot.querySelector('.not-accurate')){const el=document.createElement('div');el.className='not-accurate';host.shadowRoot.append(el);}
  const module={exports:{}};entry[0](name=>Object.hasOwn(overrides,name)?overrides[name]:registry(entry[1][name]),module,module.exports);
  const runner=module.exports.useBrushCxExam();runner.calcQuestionCount();await runner.startBrushCxExam();
  for(let n=0;n<100&&state.workStatus.value!=='done';n++)await new Promise(r=>setTimeout(r,20));
  return {count:state.questionCount.value,groups:state.topicsArr.value.map(g=>g.arr.length),done:state.workStatus.value==='done',requests:requests.map(q=>({index:q.index,type:q.questionType,id:q.questionId,options:q.options,questionText:q.questionText})),filled:Array.from(document.querySelectorAll('.reading_answer input')).map(i=>i.value),summary:__xuebutongSoutiHomework.summary()};
 }.toString()+')()'});
 if(result.exceptionDetails)throw Error(JSON.stringify(result.exceptionDetails));const value=result.result.value;assert.equal(value.count,15);assert.equal(value.requests.length,15);assert(value.done);
 assert.deepEqual(value.requests.map(q=>q.index),Array.from({length:15},(_,i)=>i));
 value.requests=value.requests.map(({index,type,id,options,questionText})=>{
  const passage=`Passage ${Math.floor(index/5)+1}: a complete reading passage shared only by its five questions.`;
  const expectedOptions=Array.from('ABCD',letter=>`${letter}. Option ${letter} for ${index+1}`);
  const expectedText=['【阅读原文】',passage,'','【本题】',`(单选题) Question ${index+1}?`,'【选项】',...expectedOptions].join('\n');
  assert.equal(type,'单选题');assert.deepEqual(options,expectedOptions,`reading options for child ${index+1}`);
  assert.equal(questionText,expectedText,`complete passage, one question and separate option lines for child ${index+1}`);
  return {index,type,id,options:options.length,textLength:questionText.length};
 });
 assert.equal(new Set(value.requests.map(q=>q.id)).size,15);assert.deepEqual(value.filled,Array.from({length:15},(_,i)=>'ABCD'[i%4]));
 assert.equal(await page.locator('.questionLi').count(),3);assert.equal(await page.locator('#topicNumberScroll li').count(),3);
 report.checks.push('all 15 requests contain exactly the full passage, one question and its labeled options on separate lines','official executor fills all 15 native answer inputs','learning-page DOM and answer-card numbering remain unchanged');report.result=value;
 await client.detach();await attachment.dispose();await context.close();context=null;report.passed=true;fs.writeFileSync(path.join(qa,'compound-homework-test.json'),JSON.stringify(report,null,2));console.log(JSON.stringify({passed:true,checks:report.checks}));
}finally{await attachment?.dispose();await context?.close();if(path.dirname(profile)!==path.resolve(qa))throw Error('unsafe test directory');fs.rmSync(profile,{recursive:true,force:true});}})().catch(error=>{console.error(error);process.exitCode=1;});
