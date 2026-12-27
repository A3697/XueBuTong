'use strict';
// A DOM view in the official extension's isolated world. The platform's own
// document, answer-card numbering and saved fields remain untouched.
const path=require('node:path');
const {inspectExtension,EXTENSION_ID}=require('./soutijiang-compat.cjs');
// Keep a single official executor and a single callback. The quota observer
// and the extension's VIP check can finish in either order. A manual switch,
// logout or screenshot quota never grants a retry.
function installResume(runtime,state){
 if(!runtime?.sendMessage||!runtime.onMessage?.addListener)return;
 const send=runtime.sendMessage.bind(runtime);
 const brushCxExam=48; // 1.17.6 ~consts.MessageType.BrushCxExam
 runtime.sendMessage=function(message,callback){
  const data=message?.data;
  if(arguments.length!==2||typeof callback!=='function'||message?.messageType!=='SolveExercise'||
     data?._msgType!==brushCxExam||data.questionFrom!=='cxExam'||!Number.isInteger(data.index))return send(...arguments);
  const task=state(),running=()=>task?.BrushExamStatus&&state()===task&&task.workStatus?.value===task.BrushExamStatus.stop&&
   data.index>=0&&data.index<task.questionCount?.value;
  if(!running())return send(message,callback);
  let rotated=false,limit,timer;
  const cleanup=()=>{clearTimeout(timer);runtime.onMessage.removeListener(login);};
  const finish=()=>{
   cleanup();
   if(!rotated||!running())return callback(limit);
   // Bypass this wrapper on the retry, including if the next account is
   // also exhausted. Let the official client handle its final result.
   try{return send(message,callback);}catch{return callback(limit);}
  };
  const login=(event,sender)=>{
   if(sender?.id!==runtime.id||sender.tab||event?.messageType!=='getUserInfoByTab'||event.xbtResumeSolve!==true||!event.data?.uid)return;
   rotated=true;
   if(limit)finish();
  };
  runtime.onMessage.addListener(login);
  try{
   return send(message,response=>{
    if(runtime.lastError||response?.errNo!==4002||!running()||
       (response.result?.index!=null&&response.result.index!==data.index)){cleanup();return callback(response);}
    limit=response;
    if(rotated)return finish();
    timer=setTimeout(finish,15000);
   });
  }catch(error){cleanup();throw error;}
 };
}
function install(resume){
 if(globalThis.chrome?.runtime?.id!=='egfkhocobmgeafdbjbphhfdfbmlobgdc'||!/(?:^|\.)chaoxing\.com$/.test(location.hostname)||!/(?:^|\/)work\/dowork$/.test(location.pathname))return false;
 if(globalThis.__xuebutongSoutiHomework)return true;
 const original={classes:document.getElementsByClassName.bind(document),id:document.getElementById.bind(document),query:document.querySelectorAll.bind(document)};
 const types={'单选题':'0','多选题':'1','判断题':'3'},names={'0':'单选题','1':'多选题','2':'填空题','3':'判断题','4':'简答题','5':'名词解释','6':'论述题','7':'计算题','8':'其他题','9':'分录题','10':'资料题','11':'连线题','14':'完形填空','15':'阅读理解','20':'信息匹配题'};
 const text=el=>(el?.innerText||el?.textContent||'').trim();
 // Type 20 shares paragraph options but stores all child answers in one JSON
 // field. Present each statement separately and forward clicks to its native
 // span, letting the platform serialize and preserve the sibling answers.
 const matchingRows=parent=>{
  if(parent.querySelector('input[id^="answertype"]')?.value!=='20')return null;
  const group=parent.querySelector('.bTypeWrap'),passage=parent.querySelector('h3.mark_name'),id=parent.getAttribute('data');
  if(!group||!passage||!id||!original.id('answer'+id)||parent.querySelector('img,canvas,.font-cxsecret'))return null;
  const options=new Map();
  for(const option of group.querySelectorAll('.stem_answer > .clearfix')){
   const label=text(option.querySelector('.fl')).replace(/[.．、]$/,'').trim(),content=text(option.querySelector('.p_wid805'));
   if(!/^[A-Z]$/.test(label)||!content||options.has(label))return null;options.set(label,content);
  }
  const children=Array.from(group.querySelectorAll('.B-answer-ct'));
  if(options.size<2||!children.length)return null;
  const result=[];
  for(const [index,node]of children.entries()){
   const stem=node.querySelector('.B-tit'),controls=Array.from(node.querySelectorAll('.B-answerCon > span[data]'));
   const labels=controls.map(control=>control.getAttribute('data'));
   if(!stem||!text(stem)||controls.length!==options.size||new Set(labels).size!==options.size||labels.some(label=>!options.has(label)))return null;
   result.push({node,parent,passage,stem,type:'单选题',matching:true,id:id+'_match_'+(index+1),options:controls.map(control=>({control,label:control.getAttribute('data')})),paragraphs:options});
  }
  return result;
 };
 const rows=()=>{
  const parents=Array.from(original.classes('questionLi')),result=[];let expanded=0;
  for(const parent of parents){
   const matching=matchingRows(parent);if(matching){result.push(...matching);expanded++;continue;}
   const children=Array.from(parent.querySelectorAll('.readComprehensionQues > .reading_answer'));
   const passage=parent.querySelector('h3.mark_name');
   // Unsupported/missing controls stay with the official implementation.
   const supported=children.length&&text(passage)&&!passage.querySelector('img,canvas,.font-cxsecret')&&!passage.matches('.font-cxsecret')&&children.every(child=>{
    const type=text(child.querySelector('.read_type')).replace(/[()（）]/g,'');
    return types[type]&&text(child.querySelector('.reader_answer_tit'))&&child.querySelector('input[id^="answer"]')&&child.querySelectorAll('.stem_answer .hoverDiv').length>=2&&!child.querySelector('img,canvas,.font-cxsecret');
   });
   if(!supported){result.push({node:parent,type:names[parent.querySelector('input[id^="answertype"]')?.value]||'其他题',parent});continue;}
   expanded++;
   for(const child of children)result.push({node:child,parent,passage,type:text(child.querySelector('.read_type')).replace(/[()（）]/g,'')});
  }
  return {items:result,expanded};
 };
 const cleanClone=el=>{const copy=el.cloneNode(true);for(const node of [copy,...copy.querySelectorAll('*')])for(const attr of Array.from(node.attributes))if(/^on/i.test(attr.name))node.removeAttribute(attr.name);return copy;};
 // The extension reads innerText from detached nodes, then sends answerBg
 // separately as options. Keep the whole source in the stem, including when
 // a consumer removes the trailing options. Block tags alone add no newlines.
 const questionHeading=row=>{
  const source=row.matching
   ?text(row.passage)+'\n\n【阅读原文】\n'+Array.from(row.paragraphs,([letter,body])=>'['+letter+'] '+body).join('\n')
   :'【阅读原文】\n'+text(row.passage);
  const prompt=row.matching?'根据上文，选择与下列陈述最相符的段落字母。\n':'';
  return source+'\n\n【本题】\n'+prompt+text(row.stem||row.node.querySelector('.reader_answer_tit'))+'\n【选项】';
 };
 const optionView=(control,label)=>{
  const nativeMarker=control.querySelector('.num_option'),body=control.querySelector('.answer_p');
  const letter=label||text(nativeMarker).replace(/[.．、]$/,'').trim();
  if(!label&&(!/^[A-Z]$/.test(letter)||!text(body)))return cleanClone(control);
  const copy=document.createElement('div'),marker=document.createElement('span');
  marker.className=label?'num_option'+(control.classList.contains('check_answer')?' check_answer':''):nativeMarker.className;
  marker.textContent=letter;
  copy.append(marker,'. '+(label?'段落 '+letter:text(body)));
  return copy;
 };
 const virtualQuestion=row=>{
  if(!row.passage)return row.node;
  const wrapper=document.createElement('div'),heading=document.createElement('h3'),type=document.createElement('input');
  const id=row.id||row.node.querySelector('input[id^="answer"]').id.slice('answer'.length);wrapper.className='questionLi';wrapper.setAttribute('data',id);
  heading.textContent=questionHeading(row);wrapper.appendChild(heading);
  type.type='hidden';type.id='answertype'+id;type.value=types[row.type];wrapper.appendChild(type);
  const options=row.matching?row.options:Array.from(row.node.querySelectorAll('.stem_answer .hoverDiv')).map(control=>({control}));
  for(const {control,label}of options){
   const copy=optionView(control,label);
   copy.classList.add('answerBg');
   if(row.type==='多选题')copy.querySelector('.num_option')?.classList.add('num_option_dx');
   copy.addEventListener('click',event=>{event.preventDefault();event.stopPropagation();control.click();});wrapper.append('\n',copy);
  }
  Object.defineProperty(wrapper,'scrollIntoView',{value:options=>row.node.scrollIntoView(options)});
  return wrapper;
 };
 const answered=row=>row.matching?row.options.some(option=>option.control.classList.contains('check_answer')):row.passage?!!row.node.querySelector('input[id^="answer"]')?.value.trim():!!original.id('answerSheet'+row.parent.getAttribute('data'))?.classList.contains('active');
 const card=items=>{
  const container=document.createElement('div');let prior='',list;
  items.forEach((row,index)=>{
   if(prior!==row.type){const label=document.createElement('div');label.className='topicNumber_checkbox';label.textContent=row.type;container.appendChild(label);list=document.createElement('ul');list.className='topicNumber_list';container.appendChild(list);prior=row.type;}
   const li=document.createElement('li');li.id='answerSheet'+index;li.textContent=String(index+1);if(answered(row))li.classList.add('active');list.appendChild(li);
  });return container;
 };
 const collection=items=>Object.assign(items,{item:index=>items[index]||null,namedItem:name=>items.find(item=>item.id===name||item.getAttribute('name')===name)||null});
 document.getElementsByClassName=function(name){if(name==='questionLi'){const state=rows();if(state.expanded)return collection(state.items.map(virtualQuestion));}return original.classes(name);};
 document.getElementById=function(id){if(id==='topicNumberScroll'&&original.id(id)){const state=rows();if(state.expanded)return card(state.items);}return original.id(id);};
 document.querySelectorAll=function(selector){if(selector==='#topicNumberScroll .topicNumber_list li'){const state=rows();if(state.expanded)return card(state.items).querySelectorAll('.topicNumber_list li');}return original.query(selector);};
 // The official panel caches its count/groups once in onMounted. CDP injection
 // can arrive after that hook, so the DOM view alone leaves a three-question loop.
 // Reconcile the existing shared refs before the user's button handler runs;
 // do not create another executor, reset an active run or alter saved answers.
 let resynced=0,scheduled=null,bootTimer=null,attempts=0;
 const officialState=()=>globalThis.parcelRequire4416?.cache?.x56xj?.exports;
 if(typeof resume==='function')resume(globalThis.chrome.runtime,officialState);
 function synchronize(){
  const official=officialState();
  if(!official?.questionCount||official.workStatus?.value!==official.BrushExamStatus?.start)return;
  const state=rows();if(!state.expanded)return;
  const allowed=new Set(['单选题','多选题','填空题','判断题','简答题','分录题','资料题','连线题','名词解释','论述题','计算题','其他题']);
  const groups=[];
  state.items.forEach((row,index)=>{
   let questionType=row.type.match(/[\u4e00-\u9fa5]+题/)?.[0]||'其他题';if(!allowed.has(questionType))questionType='简答题';
   let group=groups.at(-1);if(!group||group.type!==row.type){group={type:row.type,questionType,arr:[]};groups.push(group);}
   group.arr.push({countIndex:index,index:index+1,base64:'',isAccurate:-1,option:'',active:false});
  });
  const shape=value=>JSON.stringify((value||[]).map(group=>[group.questionType,group.arr.map(item=>item.countIndex)]));
  if(official.questionCount.value===state.items.length&&shape(official.topicsArr.value)===shape(groups))return;
  official.topicsArr.value=groups;official.questionCount.value=state.items.length;
  official.accurateCount.value=0;official.notAccurateCount.value=0;resynced++;
 }
 const schedule=()=>{if(scheduled===null)scheduled=setTimeout(()=>{scheduled=null;synchronize();},0);};
 const beforeClick=()=>{synchronize();schedule();};
 const observer=new MutationObserver(schedule);observer.observe(document,{childList:true,subtree:true});
 document.addEventListener('click',beforeClick,true);
 const warmup=()=>{synchronize();if(++attempts<50)bootTimer=setTimeout(warmup,200);};warmup();
 window.addEventListener('pagehide',event=>{if(event.persisted)return;observer.disconnect();document.removeEventListener('click',beforeClick,true);clearTimeout(scheduled);clearTimeout(bootTimer);},{once:true});
 globalThis.__xuebutongSoutiHomework={summary:()=>{const state=rows();return {parents:original.classes('questionLi').length,questions:state.items.length,expanded:state.expanded,matchingQuestions:state.items.filter(row=>row.matching).length,officialCount:officialState()?.questionCount?.value,resynced};}};
 return true;
}
async function attach(context,{root,onError=()=>{}}={}){
 const report=inspectExtension(path.join(root,'ocs-profile/downloads/extensions/daxuesoutijiang'));
 if(!report.compatible)throw Error(report.message+' 请在应用中心运行兼容性自检。');
 let closed=false,warned=false;const sessions=new Map(),pending=new Map(),source='('+install.toString()+')('+installResume.toString()+')';
 async function observe(page){
  if(closed||page.isClosed()||sessions.has(page))return;
  const client=await context.newCDPSession(page);if(closed||page.isClosed()){await client.detach().catch(()=>{});return;}sessions.set(page,client);
  client.on('Runtime.executionContextCreated',({context:world})=>{
   if(world.origin!=='chrome-extension://'+EXTENSION_ID||world.auxData?.isDefault)return;
   void client.send('Runtime.evaluate',{contextId:world.id,expression:source,returnByValue:true}).then(result=>{if(result.exceptionDetails)throw Error('homework_adapter_failed');}).catch(()=>{if(!closed&&!page.isClosed()&&!warned){warned=true;onError('搜题酱组合题适配未完成，请刷新作业页后重试。');}});
  });
  page.once('close',()=>{sessions.delete(page);void client.detach().catch(()=>{});});await client.send('Runtime.enable');
 }
 const add=page=>{if(pending.has(page))return pending.get(page);const job=observe(page).finally(()=>pending.delete(page));pending.set(page,job);return job;};
 const opened=page=>{void add(page).catch(()=>{if(!closed&&!warned){warned=true;onError('搜题酱作业适配连接失败，请重启账号浏览器。');}});};
 const dispose=async()=>{if(closed)return;closed=true;context.off('page',opened);context.off('close',dispose);await Promise.allSettled(pending.values());await Promise.allSettled([...sessions.values()].map(c=>c.detach()));sessions.clear();};
 context.on('page',opened);context.once('close',dispose);
 try{await Promise.all(context.pages().map(add));}catch(error){await dispose();throw error;}
 return {dispose};
}
module.exports={install,installResume,attach};
