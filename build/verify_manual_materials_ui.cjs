'use strict';
// Full official libraries plus the composed enhancement, with only test exports
// for internal entry points. All DOM, accounts, cache and requests are synthetic.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..'),runtime=process.env.XBT_RUNTIME_ROOT,qa=process.env.XBT_QA_ROOT;
if(!runtime||!qa)throw Error('Set isolated XBT_RUNTIME_ROOT and XBT_QA_ROOT');
const record=fs.mkdtempSync(path.join(qa,'manual-ocs-ui-')),adapter=require('../src/fusion/ocs-enhancement.cjs');
const {chromium}=require(path.join(runtime,'ocs-lab/resources/app/node_modules/playwright-core'));
const result={checks:[],errors:[],network:[],passed:false,record};
(async()=>{let browser,page;try{
 browser=await chromium.launch({executablePath:path.join(runtime,'ocs-lab/resources/bin/chrome/chrome/chrome.exe'),headless:true});
 const baseline=require('../assets/defaults/ocs-script.json').upstreamVersion;
 for(const version of ['5.4.0','5.4.2','5.6.5','5.6.8','5.9.0',baseline]){
  page=await browser.newPage();page.setDefaultTimeout(10000);page.on('pageerror',error=>result.errors.push({version,error:error.message}));
  await page.route('**/*',route=>{result.network.push(route.request().url());return new URL(route.request().url()).hostname==='xbt-fixture.test'?route.fulfill({contentType:'text/html',body:'<!doctype html><html><meta charset="utf-8"><body><h1>Manual material fixture</h1><p>Offline synthetic course</p></body></html>'}):route.abort();});
  await page.addInitScript(version=>{
   const values=new Map([['background.update.autoNotify',false],['background.app.closeSync',true]]),listeners=new Map();let next=0;const tab={};
   Object.assign(globalThis,{GM_info:{script:{name:'OCS 网课助手',version,namespace:'https://enncy.cn'},scriptHandler:'Tampermonkey',version:'5.0'},unsafeWindow:window,
    GM_getValue:(k,d)=>values.has(k)?values.get(k):d,GM_setValue:(k,v)=>{const prev=values.get(k);values.set(k,v);if(JSON.stringify(prev)!==JSON.stringify(v))for(const l of listeners.values())if(l.k===k)l.f(k,prev,v,false);},GM_listValues:()=>[...values.keys()],GM_deleteValue:k=>values.delete(k),
    GM_addValueChangeListener:(k,f)=>{listeners.set(++next,{k,f});return next;},GM_removeValueChangeListener:id=>listeners.delete(id),GM_getTab:cb=>cb(tab),GM_saveTab:v=>Object.assign(tab,v),GM_notification:()=>{},GM_getResourceText:()=>'',
    GM_xmlhttpRequest:opts=>{queueMicrotask(()=>opts.onerror?.({error:'Offline fixture'}));return {abort(){}};}});
   globalThis.fetch=window.fetch.bind(window);
  },version);
  await page.goto('http://xbt-fixture.test/');
  let code=adapter.compose(fs.readFileSync(version===baseline?path.join(root,'assets/defaults/ocs.upstream.user.js'):path.join(__dirname,'fixtures/ocs-'+version+'.upstream.user.js')),{root,enhanced:true}).code;
  const anchor='  exports2.OCSWorker = OCSWorker;';assert.equal(code.split(anchor).length,2);
  code=code.replace(anchor,anchor+'\n  globalThis.__qaOcs = {createCommonAnswerer,JobRunner,CORSUtils,workOrExam:workOrExam$1,message:lib.$message};');
  await page.addScriptTag({content:'(function(){\n'+code+'\n})();'});
  await page.waitForFunction(()=>!!globalThis.__qaOcs);
  const checks=await page.evaluate(async()=>{
   const checks=[],title='请同学们确认每页实验报告页脚处均已签好姓名和学号，并且授课教师已经盖章。然后将写好的实验报告扫描，上传到答案栏中。';
   const api=__qaOcs,settings=OCS.CommonProject.scripts.settings.cfg;
   OCS.$.sleep=async()=>{};api.CORSUtils.panelNormal=()=>{};api.CORSUtils.pinWorkPanel=()=>{};
   settings['randomWork-choice']=true;settings['randomWork-complete']=true;settings['randomWork-completeTexts-textarea']='RANDOM MUST NOT REPLACE';
   let caches=[],resolves=0;
   OCS.BackgroundProject.scripts.data.methods.searchAnswerInCaches=async text=>{caches.push(text);return [{name:'Fixture cache',results:[{question:text,answer:'CACHE TEXT',extra_data:{fusionExplicitMiss:true}}]}];};
   const answerer=api.createCommonAnswerer({titleTransform:()=>title,period:0,answererWrappers:[{}]});
   const ctx={elements:{type:[{value:'4'}],options:[]},searchInfos:[]};
   let error='';try{await answerer(ctx.elements,ctx);}catch(e){error=e.message;}
   if(!ctx.fusionManualRequired||!error.includes('待人工处理')||caches.length)throw Error('Manual question reached cache');
   checks.push('manual question rejected before cache read');
   for(const upload of ['save','force',0,100,'nomove']){
    let called=0;new OCS.OCSWorker({}).uploadHandler({results:[{ctx,result:{finish:false}},{ctx:{},result:{finish:true}}],type:upload,callback:()=>called++});
    if(called)throw Error('Mixed form auto submitted/saved '+upload);
   }checks.push('mixed form blocks save, force and all thresholds');
   for(const text of ['简述霍尔效应的原理','如何上传实验报告？','请说明实验报告上传的步骤','请说明将实验报告扫描，上传到答案栏的步骤','如何将实验报告扫描，上传到答案栏？','请问将实验报告扫描，上传到答案栏需要什么步骤？','请估算实验报告扫描后上传到答案栏需要的时间。']){
    const ordinary=api.createCommonAnswerer({titleTransform:()=>text,period:0,answererWrappers:[{}]});
    const c={type:'completion',elements:{options:[]}};const answers=await ordinary(c.elements,c);if(c.fusionManualRequired||answers[0].results[0].answer!=='CACHE TEXT')throw Error('Ordinary short answer blocked');
   }checks.push('ordinary short answers and upload knowledge questions still read cache');
   const choiceCtx={elements:{type:[{value:'0'}],options:[]}};await answerer(choiceCtx.elements,choiceCtx);if(choiceCtx.fusionManualRequired)throw Error('Choice question incorrectly blocked');
   checks.push('choice type resolved before cache guard');
   let submitted=0;new OCS.OCSWorker({}).uploadHandler({results:[{ctx:{},result:{finish:true}}],type:'force',callback:()=>submitted++});if(submitted!==1)throw Error('Ordinary force behavior changed');
   checks.push('ordinary force submission remains available');
   // Exercise the actual Chaoxing chapter runner and its random fallback,
   // resolver, result panel and submit callback against a populated form.
   for(const managed of [false,true])for(const mixed of [false,true])for(const existing of ['', 'MY EXISTING ANSWER']){
    GM_setValue('fusion.managedAnswers',managed);caches=[];let saves=0;
    const frame=document.createElement('iframe');document.body.append(frame);
    const doc=frame.contentDocument;
    doc.body.innerHTML='<div class="TiMu"><div class="Zy_TItle"><div class="clearfix"></div></div><input id="answertype1" value="4"><ul><li><textarea>MY EXISTING ANSWER</textarea></li></ul></div>';
    doc.querySelector('textarea').value=existing;
    doc.querySelector('.clearfix').textContent=title;
    if(mixed){const ordinary=doc.querySelector('.TiMu').cloneNode(true);ordinary.querySelector('.clearfix').textContent='简述霍尔效应的原理';ordinary.querySelector('input').id='answertype2';ordinary.querySelector('textarea').value='';doc.body.prepend(ordinary);}
    frame.contentWindow.btnBlueSubmit=frame.contentWindow.submitCheckTimes=frame.contentWindow.noSubmit=()=>saves++;
    await api.JobRunner.chapter(frame,{answererWrappers:[{}],period:0,upload:'force',thread:1,stopSecondWhenFinish:0,redundanceWordsText:'',answerSeparators:','});
    const texts=[...doc.querySelectorAll('textarea')].map(t=>t.value);
    if(caches.length!==(mixed?1:0)||saves||texts.at(-1)!==existing||mixed&&texts[0]!=='CACHE TEXT')throw Error('Chapter manual preservation failure '+managed+'/'+mixed+'/'+JSON.stringify({caches,saves,texts}));
    checks.push('real chapter runner preserves blank or existing text with random and force enabled / managed='+managed+'/mixed='+mixed+'/blank='+!existing);frame.remove();
   }
   // Exercise the actual Chaoxing homework/exam entry, including its title
   // transformation and both preview and single-question completion branches.
   const messages=[];
   globalThis.getTheNextQuestion=()=>{};
   for(const kind of ['info','warn','success']){
    const original=api.message[kind];api.message[kind]=function(value,...rest){messages.push({kind,text:typeof value==='string'?value:value.content});return original.call(this,value,...rest);};
   }
   for(const preview of [false,true])for(const material of [false,true])for(const existing of ['', 'MY EXISTING ANSWER']){
    messages.length=0;caches=[];let writes=0,nexts=0;
    const host=document.createElement('section');host.innerHTML='<div class="questionLi"><h3><span>1.</span><span>简答题</span></h3><div class="splitS-left"><div class="mark_name"><span>1.</span><span>简答题</span></div></div><input id="answertype1" name="type1" value="4"><div class="textDIV"><textarea></textarea></div><button data-save onclick="saveQuestion()">保存</button></div>';
    for(const node of host.querySelectorAll('h3,.mark_name'))node.append(document.createTextNode(material?title:'简述霍尔效应的原理'));
    host.querySelector('textarea').value=existing;host.querySelector('[data-save]').onclick=()=>writes++;
    if(!preview){const next=document.createElement('button');next.setAttribute('onclick','getTheNextQuestion(1)');next.addEventListener('click',()=>{nexts++;next.remove();});host.append(next);}
    document.body.append(host);
    const worker=api.workOrExam('work',{answererWrappers:[{}],period:0,thread:1,redundanceWordsText:'',answerSeparators:',',preview_mode:preview});
    await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('Homework runner timeout')),5000);worker.once('done',()=>{clearTimeout(timer);resolve();});});
    const text=host.querySelector('textarea').value;
    if(material){
     if(caches.length||writes||nexts||text!==existing)throw Error('Homework material guard failed '+JSON.stringify({preview,caches,writes,nexts,text}));
     if(!messages.some(m=>m.kind==='warn'&&m.text.includes('待人工处理')&&m.text.includes('本卷未自动保存或提交'))||messages.some(m=>m.text.includes('作业/考试完成')||m.text.includes('已完成，即将下一题')))throw Error('Homework manual feedback misleading '+JSON.stringify(messages));
    }else if(!caches.length||text!=='CACHE TEXT'||!messages.some(m=>m.text.includes('作业/考试完成')))throw Error('Ordinary homework behavior changed '+JSON.stringify({preview,caches,text,messages}));
    checks.push('real homework runner preserves manual text and shows pending feedback; ordinary answers remain available / preview='+preview+'/material='+material+'/blank='+!existing);host.remove();
   }
   return checks;
  });
  result.checks.push({version,checks});await page.screenshot({path:path.join(record,'ocs-'+version+'-manual.png')});await page.close();
 }
 assert.deepEqual(result.errors,[]);result.passed=true;
}catch(error){result.error=error.stack;result.diagnostic=await page?.evaluate(()=>({text:document.body.innerText.slice(0,1800)})).catch(()=>null);process.exitCode=1;}finally{await browser?.close();fs.writeFileSync(path.join(record,'result.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));}})();
