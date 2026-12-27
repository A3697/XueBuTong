'use strict';
// Original official mounted UI hook + original executor, with synthetic service replies.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=process.env.XBT_RUNTIME_ROOT,qa=process.env.XBT_QA_ROOT,source=path.resolve(__dirname,'..');
if(!root||!qa)throw Error('Set XBT_RUNTIME_ROOT and XBT_QA_ROOT');
const {chromium}=require(root+'/ocs-lab/resources/app/node_modules/playwright-core');
const adapter=require(process.env.XBT_ADAPTER||path.join(source,'src/fusion/soutijiang-homework.cjs'));
const prior=fs.readFileSync(path.join(source,'build/verify_soutijiang_homework.cjs'),'utf8');
const fixture=Function('return ('+prior.slice(prior.indexOf('function fixture()'),prior.indexOf('\n(async()=>'))+')')();
const profile=fs.mkdtempSync(path.join(qa,'ui-entry-profile-'));
(async()=>{let context,attachment;const report={passed:false,synthetic:true};try{
 context=await chromium.launchPersistentContext(profile,{executablePath:root+'/ocs-lab/resources/bin/chrome/chrome/chrome.exe',headless:false,ignoreDefaultArgs:['--disable-extensions'],args:['--headless=new','--no-proxy-server','--disable-component-update','--disable-extensions-except='+root+'/ocs-profile/downloads/extensions/daxuesoutijiang','--load-extension='+root+'/ocs-profile/downloads/extensions/daxuesoutijiang']});
 await context.route(/^https?:/,r=>r.request().url()==='https://i.chaoxing.com/mooc-ans/mooc2/work/dowork?fixture=1'?r.fulfill({contentType:'text/html',body:fixture()}):r.abort());
 const page=await context.newPage(),cdp=await context.newCDPSession(page),worlds=[];cdp.on('Runtime.executionContextCreated',({context})=>worlds.push(context));await cdp.send('Runtime.enable');
 await page.goto('https://i.chaoxing.com/mooc-ans/mooc2/work/dowork?fixture=1',{waitUntil:'domcontentloaded'});
 let world;for(let n=0;n<100;n++){world=worlds.find(w=>w.origin==='chrome-extension://egfkhocobmgeafdbjbphhfdfbmlobgdc');if(world){const r=await cdp.send('Runtime.evaluate',{contextId:world.id,expression:'!!globalThis.parcelRequire4416?.modules?.["8OitU"]',returnByValue:true});if(r.result.value)break;}await new Promise(r=>setTimeout(r,100));}
 const run=async expression=>{const r=await cdp.send('Runtime.evaluate',{contextId:world.id,expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value;};
 report.before=await run('('+async function(){
  const r=parcelRequire4416,vue=r('exhC9'),state=r('x56xj'),requests=[];state.workStatus.value=state.BrushExamStatus.start;state.hasDoneTask.value=state.ExamAnswerMode.normal;
  const noop=()=>{},bus={on:noop,off:noop,emit:noop},ref=vue.ref;
  const overrides={vue,'./cxExamVar':state,'@components/BrushCourse/hooks/brushVar':{toastText:ref('')},
   '@components/AiChat/hooks/commonVar':{vipAnswerLimitNoticeShown:ref(false),vipAnswerLimitReached:ref(false)},
   '@utils/storage':{storage:{get:async()=> '1',set:async()=>{}}},
   '@common/message/solveExercise':{solveExerciseRequest:async q=>{requests.push(q);return {errNo:0,result:{index:q.index,option:'ABCD'[q.index%4],questionType:q.questionType,isAccurate:1}};}},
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
 report.after=await run(`(()=>{const {state,requests}=__qaEntry;return {count:state.questionCount.value,status:state.workStatus.value,requests:requests.length,questionTypes:requests.map(q=>q.questionType),filled:[...document.querySelectorAll('.reading_answer input')].map(e=>e.value),adapter:__xuebutongSoutiHomework.summary()};})()`);
 const expected=process.env.XBT_EXPECT_REPRO==='1'?3:15;assert.equal(report.after.count,expected);assert.equal(report.after.requests,expected);assert.equal(report.after.status,'done');
 if(expected===15)assert.deepEqual(report.after.filled,Array.from({length:15},(_,i)=>'ABCD'[i%4]));
 report.passed=true;report.reproduced=expected===3;
}catch(error){report.error=String(error.stack).slice(0,1500);process.exitCode=1;}finally{
 await attachment?.dispose();await context?.close();assert.equal(path.dirname(profile),path.resolve(qa));fs.rmSync(profile,{recursive:true,force:true});
 const file=process.env.XBT_EXPECT_REPRO==='1'?'ui-entry-before.json':'ui-entry-after.json';fs.writeFileSync(path.join(qa,file),JSON.stringify(report,null,2));console.log(JSON.stringify(report));
}})();
