'use strict';
// Exercise the actual page.evaluate/port conversion, before parseScreenshot.
// No browser profile, credentials, or external network is used.
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm');
const Core=require('../src/fusion/soutijiang.cjs');
const question={type:'judgement',title:'一加一等于二。',options:[{label:'A',text:'正确'},{label:'B',text:'错误'}],images:[]};
const event=(name,body)=>({type:23,data:{event:name,data:typeof body==='string'?body:JSON.stringify(body)}});
const recognized=event('recognition',{errNo:0,data:{contentType:28}}),finish=event('finish',{errNo:0});
const response=content=>[recognized,event('notification',{errNo:0,data:{contentType:28,ban:0,content}}),finish];
async function sessionFor(events,{sessionReply={errNo:0,data:{sessionId:'fixture'}},noModules=false}={}){
 let closeCount=0,posts=0,listener,disconnectListener;
 const kinds={CreateSSE:21,CloseSSE:22,SSEData:23,SSEOpen:24,SSEError:25,SSEClose:26};
 const context=vm.createContext({setTimeout,clearTimeout,console,chrome:{runtime:{connect:()=>({
  onMessage:{addListener(fn){listener=fn;}},onDisconnect:{addListener(fn){disconnectListener=fn;}},
  postMessage(value){if(value.body.type===21){posts++;queueMicrotask(()=>{for(const item of events)if(item.disconnect)disconnectListener();else listener(item);});}},
  disconnect(){closeCount++;disconnectListener();}
 })}}});
 if(!noModules)context.parcelRequire4416=id=>id==='785n3'?{fetchSessionId:async()=>sessionReply}:id==='8YU2f'?{MessageType:kinds}:{default:()=>1176};
 const page={url:()=>`chrome-extension://${Core.EXTENSION_ID}/options.html`,goto:async()=>{},waitForFunction:async()=>{},evaluate:async(fn,args)=>{context.input=args;return vm.runInContext('('+fn.toString()+')(input)',context);}};
 const browser={serviceWorkers:()=>[{url:page.url}],pages:()=>[page],close:async()=>{}};
 const session=await Core.createChromeSession({root:'.',profile:'fixture',extension:{directory:'fixture'},chromium:{launchPersistentContext:async()=>browser}});
 return {session,stats:()=>({closeCount,posts})};
}
for(const mask of [1,true,'1','true'])for(const encoded of [false,true])test(`raw SSE entitlement mask ${JSON.stringify(mask)}, JSON content ${encoded}, absent questions`,async()=>{
 const content={activityId:'fixture',showVipMask:mask,imgUrl:'https://example.invalid/entitlement.png'};
 const f=await sessionFor(response(encoded?JSON.stringify(content):content));
 const result=await f.session.screenshot('data:image/jpeg;base64,fixture',500);
 assert.throws(()=>Core.parseScreenshot(question,result),e=>e.code==='soutijiang_answer_restricted');
 assert.deepEqual(f.stats(),{posts:1,closeCount:1});
});
test('explicit unmasked empty list alone is a miss; numeric zero is not a restriction',async()=>{
 const f=await sessionFor(response({questionList:[],showVipMask:0}));
 assert.deepEqual(Core.parseScreenshot(question,await f.session.screenshot('',500)),{kind:'miss',explicitMiss:true});
});
test('raw SSE valid answer remains usable and duplicate terminal events close only once',async()=>{
 const f=await sessionFor([...response({questionList:[{question:question.title,answer:'正确'}],showVipMask:false}),finish,{type:25}]);
 assert.deepEqual(Core.parseScreenshot(question,await f.session.screenshot('',500)),{kind:'hit',answer:'对'});
 assert.deepEqual(f.stats(),{posts:1,closeCount:1});
});
for(const [label,events,code]of [
 ['missing list',response({activityId:'fixture'}),'soutijiang_response_invalid'],
 ['invalid content',response('{'),'soutijiang_response_invalid'],
 ['invalid JSON',[event('notification','{')],'soutijiang_response_invalid'],
 ['null body',[event('notification','null')],'soutijiang_response_invalid'],
 ['array body',[event('notification','[]')],'soutijiang_response_invalid'],
 ['wrong type',[event('recognition',{errNo:0,data:{contentType:99}}),...response({questionList:[]}).slice(1)],'soutijiang_response_invalid'],
 ['missing result',[finish],'soutijiang_response_incomplete'],
 ['early close',[recognized,{type:26}],'soutijiang_response_incomplete'],
 ['disconnect',[{disconnect:true}],'soutijiang_session_unavailable'],
 ['transport failure',[{type:25}],'soutijiang_network_error'],
 ['invalid error field',[event('notification',{errNo:'0',data:{content:{questionList:[]}}})],'soutijiang_response_invalid'],
])test(`raw SSE ${label} never becomes a miss or loses its diagnostic category`,async()=>{
 const f=await sessionFor(events);
 await assert.rejects(f.session.screenshot('',500),e=>e.code===code);
 assert.equal(f.stats().closeCount,1);
});
for(const [error,message,action]of [[303,'登录失效','login'],[15,'今日次数已用尽','blocked'],[999,'今日截图搜题次数已用尽','quota'],[999,'会员权益不足','blocked']])test(`raw SSE error ${error}/${action} retains classification`,async()=>{
 const f=await sessionFor([event('message',{errNo:error,errstr:message})]);
 const parsed=Core.parseScreenshot(question,await f.session.screenshot('',500));assert.equal(Core.classifyError(parsed),action);
});
test('verification ban with success errNo stops before a nominal answer',async()=>{
 const f=await sessionFor([event('verification',{errNo:0,data:{ban:1}}),...response({questionList:[]})]);
 const parsed=Core.parseScreenshot(question,await f.session.screenshot('',500));assert.equal(Core.classifyError(parsed),'blocked');
});
test('session creation login failure sends no screenshot request',async()=>{
 const f=await sessionFor([],{sessionReply:{errNo:303}}),result=await f.session.screenshot('',500);
 assert.equal(Core.classifyError(Core.parseScreenshot(question,result)),'login');assert.equal(f.stats().posts,0);
});
test('unknown official modules and missing session are explicit compatibility errors',async()=>{
 const missing=await sessionFor([],{noModules:true}),invalid=await sessionFor([],{sessionReply:{errNo:0,data:{}}});
 await assert.rejects(missing.session.screenshot('',500),e=>e.code==='soutijiang_extension_incompatible');
 await assert.rejects(invalid.session.screenshot('',500),e=>e.code==='soutijiang_response_invalid');
});
test('timeout closes SSE and does not silently return an empty list',async()=>{
 const f=await sessionFor([]);await assert.rejects(f.session.screenshot('',15),e=>e.code==='soutijiang_timeout');assert.equal(f.stats().closeCount,1);
});
test('malformed list items and missing solve fields are errors, not evidence for random answers',()=>{
 assert.throws(()=>Core.parseScreenshot(question,{message:{errNo:0,list:[{unexpected:'field'}]}}),e=>e.code==='soutijiang_answer_invalid');
 for(const result of [{},[],{showVipMask:1},{answerHide:1,answer:'正确'}])assert.throws(()=>Core.parseSolve(question,{errNo:0,result}));
 for(const message of ['会员权益不足','需要付费订阅','今日次数耗尽，请购买VIP'])assert.equal(Core.classifyError({method:'solve',error:999,message}),'blocked');
});

test('actual raw SSE numeric mask falls through the same login to solve through pool and gateway',async t=>{
 const fs=require('node:fs'),path=require('node:path'),{createPool}=require('../src/fusion/soutijiang-pool.cjs'),{createGateway}=require('../src/fusion/gateway/index.cjs');
 const base=path.resolve(process.env.XBT_TEST_TMP||process.cwd()),root=fs.mkdtempSync(path.join(base,'souti-channel-chain-')),calls=[];
 const controller={data:{profiles:{A:{soutijiangEnabled:true,soutijiangAccounts:{items:[{id:'default',remark:'',enabled:true}]}}}}};
 const f=await sessionFor(response({activityId:'fixture',showVipMask:1,imgUrl:'https://example.invalid/vip.png'}));
 const pool=createPool({root,controller,minimumIntervalMs:0,sessionFactory:async()=>({...f.session,user:async()=>({loggedIn:true,providerUid:'same-login',name:'fixture'}),image:async()=>'',closed:()=>false,screenshot:async(...args)=>{calls.push('screenshot');return f.session.screenshot(...args);},message:async type=>{assert.equal(type,'SolveExercise');calls.push('solve');return{errNo:0,result:{answer:'正确'}};}})});pool.engine.extension=()=>({installed:true,compatible:true,version:'1.17.6'});
 const gateway=createGateway({mode:'live',accounts:[{id:'A',searchMethods:[{id:'soutijiang',enabled:true},{id:'xingchan-ai',enabled:false},{id:'xingchan-bank',enabled:false}]}],soutijiangSearch:(id,q)=>pool.query(id,q)});
 t.after(async()=>{await gateway.close();await pool.dispose();assert.equal(path.dirname(fs.realpathSync(root)),fs.realpathSync(base));fs.rmSync(root,{recursive:true});});
 for(let i=0;i<2;i++)assert.deepEqual(await gateway.queryBrowser('A',question),{kind:'hit',answer:'对'});
 assert.deepEqual(calls,['screenshot','solve','solve']);assert.equal(pool.attention.snapshot().items.length,0);const state=pool.rows('A')[0];assert.equal(state.screenshotUsed,0);assert.equal(state.solveUsed,2);assert.equal(state.methodRestrictions.screenshot,true);assert.equal(state.blocked,false);
});
for(const next of ['second-account','ai','none'])test(`raw entitlement flows through manager, pool, gateway and ${next} without waiting or retrying`,async t=>{
 const fs=require('node:fs'),path=require('node:path'),{createPool}=require('../src/fusion/soutijiang-pool.cjs'),{createGateway}=require('../src/fusion/gateway/index.cjs');
 const base=path.resolve(process.env.XBT_TEST_TMP||process.cwd()),root=fs.mkdtempSync(path.join(base,'souti-raw-chain-')),second='b'.repeat(24),requests=[],logs=[];
 let now=Date.parse('2026-11-24T12:00:00Z'),notifications=0,aiCalls=0;
 const controller={data:{profiles:{A:{soutijiangEnabled:true,soutijiangMethods:{screenshot:true,solve:false},soutijiangAccounts:{items:[{id:'default',remark:'',enabled:true},...(next==='second-account'?[{id:second,remark:'',enabled:true}]:[])]}}}},appendLog:(...row)=>logs.push(row)};
 const pool=createPool({root,controller,minimumIntervalMs:0,clock:()=>now,onAttention:()=>notifications++,sessionFactory:async input=>{
  const good=input.profile.includes(second),f=await sessionFor(response(good?{questionList:[{question:question.title,answer:'正确'}]}:{showVipMask:1}));
  return {...f.session,user:async()=>({loggedIn:true,providerUid:good?'second':'first',name:'fixture'}),image:async()=>'',closed:()=>false,screenshot:async(...args)=>{requests.push(good?'second':'first');return f.session.screenshot(...args);}};
 }});
 pool.engine.extension=()=>({installed:true,compatible:true,version:'1.17.6'});
 const gateway=createGateway({mode:'live',accounts:[{id:'A',searchMethods:[{id:'soutijiang',enabled:true},{id:'xingchan-ai',enabled:next==='ai'},{id:'xingchan-bank',enabled:false}]}],soutijiangSearch:(id,q)=>pool.query(id,q),originalSearch:async()=>{aiCalls++;return {kind:'hit',answer:'对'};}});
 t.after(async()=>{await gateway.close();await pool.dispose();assert.equal(path.dirname(fs.realpathSync(root)),fs.realpathSync(base));fs.rmSync(root,{recursive:true});});
 for(let i=0;i<2;i++){
  if(next==='none')await assert.rejects(gateway.queryBrowser('A',question),e=>e.code==='search_incomplete_due_to_errors');
  else assert.deepEqual(await gateway.queryBrowser('A',question),{kind:'hit',answer:'对'});
 }
 assert.equal(requests.filter(x=>x==='first').length,1);assert.equal(notifications,1);assert.equal(logs.length,2);assert(logs.every(row=>/权益受限/.test(row[2])));
 assert.equal(pool.attention.find('A','default').code,'soutijiang_answer_restricted');assert.equal(pool.rows('A')[0].screenshotExhausted,false);assert.equal(pool.rows('A')[0].solveExhausted,false);
 assert.equal(aiCalls,next==='ai'?2:0);now+=600001;pool.attention.snapshot();assert.equal(pool.attention.find('A','default').state,'skipped');
});

// Recorded 2026-11-24: five real synthetic questions using the official AI tab.
// Credentials, identifiers and image bytes removed; answer chunks retained.
for(const recorded of require('./fixtures/soutijiang-ai-five-2515.json'))test(`recorded screenshot -> AI stream -> pool -> gateway: ${recorded.type}`,async t=>{
 const fs=require('node:fs'),path=require('node:path'),{createPool}=require('../src/fusion/soutijiang-pool.cjs'),{createGateway}=require('../src/fusion/gateway/index.cjs');
 const base=path.resolve(process.env.XBT_TEST_TMP||process.cwd()),root=fs.mkdtempSync(path.join(base,'souti-recorded-')),calls=[];let later=0;
 const [bank,ai]=await Promise.all(recorded.ports.map(port=>sessionFor(port.events)));
 const controller={data:{profiles:{A:{soutijiangEnabled:true,soutijiangMethods:{screenshot:true,solve:false},soutijiangAccounts:{items:[{id:'default',remark:'',enabled:true}]}}}}};
 const pool=createPool({root,controller,minimumIntervalMs:0,sessionFactory:async()=>({...bank.session,user:async()=>({loggedIn:true,providerUid:'fixture',name:'fixture'}),image:async()=>'',closed:()=>false,
 screenshot:async(...args)=>{calls.push('bank');return bank.session.screenshot(...args);},screenshotAi:async(...args)=>{calls.push('screenshot-ai');return ai.session.screenshotAi(...args);},message:async()=>{throw Error('SolveExercise must remain disabled');}})});pool.engine.extension=()=>({installed:true,compatible:true,version:'1.17.6'});
 const gateway=createGateway({mode:'live',accounts:[{id:'A',searchMethods:[{id:'soutijiang',enabled:true},{id:'xingchan-ai',enabled:true},{id:'xingchan-bank',enabled:false}]}],soutijiangSearch:(uid,q)=>pool.query(uid,q),originalSearch:async()=>{later++;throw Error('later AI must not run after a hit');}});
 t.after(async()=>{await gateway.close();await pool.dispose();assert.equal(path.dirname(fs.realpathSync(root)),fs.realpathSync(base));fs.rmSync(root,{recursive:true});});
 assert.deepEqual(await gateway.queryBrowser('A',{...recorded.question,images:[]}),{kind:'hit',answer:recorded.expected});assert.deepEqual(calls,['bank','screenshot-ai']);assert.equal(later,0);assert.equal(pool.rows('A')[0].solveUsed,0);assert.equal(pool.rows('A')[0].screenshotUsed,1);
 assert.deepEqual(bank.stats(),{posts:1,closeCount:1});assert.deepEqual(ai.stats(),{posts:1,closeCount:1});
});

for(const [label,events,code]of [
 ['empty finish',[finish],'soutijiang_response_incomplete'],
 ['early close',[event('notification',{errNo:0,data:{content:{text:'# 答案\nA'}}}),{type:26}],'soutijiang_response_incomplete'],
 ['bad text',response({text:{wrong:true}}),'soutijiang_response_invalid'],
 ['unrecognized question',[event('question',{errNo:0,data:{content:{moreQues:[]}}})],'soutijiang_response_invalid'],
])test(`screenshot AI ${label} never becomes a completed answer`,async()=>{const f=await sessionFor(events);await assert.rejects(f.session.screenshotAi('',500),e=>e.code===code);assert.equal(f.stats().closeCount,1);});

test('screenshot AI login and restriction stay explicit, not no-answer',async()=>{
 const f=await sessionFor([event('verification',{errNo:303})]);const parsed=Core.parseScreenshotAi(question,await f.session.screenshotAi('',500));assert.equal(Core.classifyError(parsed),'login');
 const masked=await sessionFor(response({showVipMask:1})),reply=await masked.session.screenshotAi('',500);assert.throws(()=>Core.parseScreenshotAi(question,reply),e=>e.code==='soutijiang_answer_restricted');
});

test('final answer parser accepts observed formats without harvesting analysis options',()=>{
 const q={type:'multiple',options:[{label:'A',text:'261124'},{label:'B',text:'261125'},{label:'C',text:'264272'}]};
 for(const answer of ['A,C','A、C',['A','C'],'A：261124；C：264272','A. 261124\nC. 264272'])assert.equal(Core.parseSolve(q,{errNo:0,result:{option:answer}}).answer,'AC');
 assert.equal(Core.parseScreenshotAi(q,{message:{errNo:0,aiText:'# 答案\nA：261124；C：264272\n\n# 解析\nB 不满足要求。'}}).answer,'AC');
 assert.throws(()=>Core.parseScreenshotAi(q,{message:{errNo:0,aiText:'# 解析\n可能是 A 或者 C，尚未确定。'}}),e=>e.code==='soutijiang_answer_invalid');
 assert.throws(()=>Core.parseScreenshotAi(q,{message:{errNo:0,aiText:'# 答案\n无法解答。'}}),e=>e.code==='soutijiang_answer_unavailable');
 assert.throws(()=>Core.parseSolve(q,{errNo:0,result:{option:'',answer:''}}),e=>e.code==='soutijiang_response_incomplete');
 assert.equal(Core.parseSolve(q,{errNo:0,result:{option:'unparsed',answer:['261124','264272']}}).answer,'AC');
 assert.deepEqual(Core.parseScreenshotAi({type:'completion',blankCount:2,options:[]},{message:{errNo:0,aiText:'# 答案\n1. 太阳\n2. 月球'}}).answer,['太阳','月球']);
});
