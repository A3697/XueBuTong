'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {createManager,readOfficialQr,parseScreenshot,parseSolve,classifyError,dayKey}=require('../src/fusion/soutijiang.cjs');
const PUBLIC_KEY="MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEArLOazQ51dUP3qzzciHnUYzHK4wXCDrDybA4Bt4lcMgGrrr8nv7Z4rHZdeipPJ5fsvc2xHWfPKoqGBQVZfkpa21NYg2+cn7uWoQZ5+fEIQQiOe356K7zlnB/kjrBoDnCqSO+QMbNMdvTah9txeh31K4am6cRdhZEFkAtUk6XvHhtUzlo8+QSbXSONPChgLRxxT+Ymh75htZchXsVwFjdI9VfSnGg+TzTYHESZjmjZ16sti5jyWoQMAIpGNJA/6r9CMkNe6JFmbd2CckNlNdNgux4q9cshxmFHocLYcmq/b3JqmlvJZYq5l2OpfGai2R0coaGPu9WKitQIcFWEkqRwyQIDAQAB";
const question={type:'single',title:'下面哪个数是二的平方？',options:[{label:'A',text:'2'},{label:'B',text:'4'}],images:[]};
const hit=()=>({message:{errNo:0,list:[{question:question.title,answer:'4'}]}});
function deferred(){let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return{promise,resolve,reject};}
function fixture(t,{enabled=true,loggedIn=true,identity,sessionFactory,checkFiles=false}={}){
 const base=path.resolve(process.env.XBT_TEST_TMP||process.cwd()),root=fs.mkdtempSync(path.join(base,'soutijiang-unit-'));
 const ext=path.join(root,'ocs-profile/downloads/extensions/daxuesoutijiang');fs.mkdirSync(ext,{recursive:true});
 const manifest={key:PUBLIC_KEY,manifest_version:3,version:'1.17.6',background:{service_worker:'static/background/index.js'}};fs.writeFileSync(path.join(ext,'manifest.json'),JSON.stringify(manifest));
 const profiles={A:{soutijiangEnabled:enabled},B:{soutijiangEnabled:enabled}},calls=[],sessions=new Map(),responses={A:[],B:[]};let now=Date.parse('2026-11-14T08:00:00Z');
 const factory=async input=>{
  const uid=path.basename(path.dirname(input.profile)),s={loggedIn,closedValue:false,images:0,input,user:async()=>({loggedIn:s.loggedIn,providerUid:identity||'provider-'+uid,name:'Sample '+uid}),loginQr:async()=>({qrImage:'data:image/png;base64,fixture',loginMethod:'official-app-qr'}),image:async()=>{s.images++;return'data:image/jpeg;base64,fixture';},message:async(type,data)=>{calls.push({uid,type,data});if(type==='updateUserInfo')return{};if(type==='LogOut'){s.loggedIn=false;return{success:true};}const response=responses[uid].shift()||hit();if(response instanceof Error)throw response;return typeof response==='function'?response():response;},closed:()=>s.closedValue,close:async()=>{s.closedValue=true;}};
  s.screenshot=(image,ms)=>s.message('ScreenshotSearch',{image},ms);s.screenshotAi=(image,ms)=>s.message('ScreenshotAi',{image},ms);sessions.set(uid,s);return sessionFactory?sessionFactory(input,s):s;
 };
 const manager=createManager({root,controller:{data:{profiles}},sessionFactory:factory,clock:()=>now,minimumIntervalMs:0});
 // Unit fixtures model the transport, not an installed official package.
 if(!checkFiles)manager.extension=()=>({installed:true,compatible:true,version:manifest.version,directory:ext});
 t.after(async()=>{await manager.dispose();assert.equal(path.dirname(path.resolve(root)),base);assert.match(path.basename(root),/^soutijiang-unit-/);if(fs.existsSync(root))fs.rmSync(root,{recursive:true,force:true});});
 return{root,ext,manifest,manager,profiles,calls,sessions,responses,setNow:v=>{now=v;}};
}
test('disabled accounts never start a helper or issue a query',async t=>{const f=fixture(t,{enabled:false});await assert.rejects(f.manager.query('A',question),e=>e.code==='soutijiang_disabled');assert.equal(f.sessions.size,0);assert.equal(f.manager.view('A').enabled,false);});
test('missing official extension is an explicit installation requirement',async t=>{const f=fixture(t,{checkFiles:true});fs.unlinkSync(path.join(f.ext,'manifest.json'));assert.equal((await f.manager.state('A')).installed,false);await assert.rejects(f.manager.login('A'),e=>e.code==='soutijiang_extension_missing');assert.equal(f.sessions.size,0);});
test('unverified extension version cannot issue requests',async t=>{const f=fixture(t,{checkFiles:true});fs.writeFileSync(path.join(f.ext,'manifest.json'),JSON.stringify({...f.manifest,version:'99.0.0'}));await assert.rejects(f.manager.query('A',question),e=>e.code==='soutijiang_extension_incompatible');assert.equal(f.sessions.size,0);});
test('account profiles are independent and state never contains provider credentials',async t=>{const f=fixture(t);await f.manager.login('A');await f.manager.login('B');assert.notEqual(f.sessions.get('A').input.profile,f.sessions.get('B').input.profile);const state=await f.manager.state('A');assert.equal(state.name,'Sample A');assert.equal(state.loggedIn,true);assert.equal('providerUid'in state,false);assert.equal('DXUSS'in state,false);assert.equal(f.sessions.size,2);});
test('ordinary polling does not start a helper but explicit probe restores login without searching',async t=>{const f=fixture(t);await f.manager.state('A',{refresh:true});assert.equal(f.sessions.size,0);const state=await f.manager.probe('A');assert.equal(state.loggedIn,true);assert.deepEqual(f.calls.map(x=>x.type),['updateUserInfo']);assert.equal(f.sessions.get('A').images,0);await f.manager.stop('A');assert.equal((await f.manager.state('A',{connect:true})).loggedIn,true);assert.deepEqual(f.calls.map(x=>x.type),['updateUserInfo','updateUserInfo']);});
test('confirmed login marker persists across stop but requires its independent profile',async t=>{const f=fixture(t);assert.equal(f.manager.configured('A'),false);await f.manager.probe('A');assert.equal(f.manager.configured('A'),true);await f.manager.stop('A');assert.equal(f.manager.configured('A'),true);const restored=createManager({root:f.root,controller:{data:{profiles:f.profiles}}});assert.equal(restored.configured('A'),true);const saved=fs.readFileSync(path.join(f.root,'bridge-data/soutijiang/bindings.json'),'utf8');assert.equal(saved.includes('provider-'),false);fs.renameSync(path.join(f.root,'bridge-data/soutijiang/A/profile'),path.join(f.root,'saved-test-profile'));assert.equal(restored.configured('A'),false);await restored.dispose();});

test('helper background setting preserves other local state and keeps the original backup',async t=>{
 const f=fixture(t),profile=f.manager.profilePath('A'),file=path.join(profile,'Local State');fs.mkdirSync(profile,{recursive:true});
 const original=JSON.stringify({background_mode:{enabled:true,extra:7},os_crypt:{encrypted_key:'fixture-only'},profile:{last_used:'Default'}});fs.writeFileSync(file,original);
 await f.manager.ensure('A');assert.deepEqual(JSON.parse(fs.readFileSync(file,'utf8')),{background_mode:{enabled:false,extra:7},os_crypt:{encrypted_key:'fixture-only'},profile:{last_used:'Default'}});
 assert.equal(fs.readFileSync(file+'.xuebutong-background-backup','utf8'),original);
 const before=fs.statSync(file).mtimeMs;await f.manager.stop('A');await f.manager.ensure('A');assert.equal(fs.statSync(file).mtimeMs,before);assert.equal(fs.readFileSync(file+'.xuebutong-background-backup','utf8'),original);
});

test('invalid helper local state is preserved and never starts a browser',async t=>{
 const f=fixture(t),profile=f.manager.profilePath('A'),file=path.join(profile,'Local State');fs.mkdirSync(profile,{recursive:true});
 for(const invalid of ['{broken','null','[]','{"background_mode":true}']){
  fs.writeFileSync(file,invalid);await assert.rejects(f.manager.ensure('A'),e=>e.code==='soutijiang_profile_invalid');assert.equal(fs.readFileSync(file,'utf8'),invalid);assert.equal(f.sessions.size,0);
 }
});
test('logout and explicit expired login clear the confirmed login marker',async t=>{const f=fixture(t);await f.manager.login('A');await f.manager.logout('A');assert.equal(f.manager.configured('A'),false);await f.manager.login('A');f.responses.A.push({message:{errNo:303}});await assert.rejects(f.manager.query('A',question));assert.equal(f.manager.configured('A'),false);});
test('successful screenshot answer stops before automatic-answer quota',async t=>{const f=fixture(t);assert.deepEqual(await f.manager.query('A',question),{kind:'hit',answer:'B'});assert.deepEqual(f.calls.map(x=>x.type),['ScreenshotSearch']);});
test('inline title and option images select the official image solver even without separate attachments',async t=>{
 const f=fixture(t);f.profiles.A.soutijiangMethods={screenshot:false,solve:true};
 for(const q of [{...question,title:question.title+'<img src="https://example.invalid/diagram.png">'},{...question,options:[question.options[0],{label:'B',text:'4<img src="https://example.invalid/option.png">'}]},question]){
  f.responses.A.push({errNo:0,result:{option:'B',isAccurate:1}});await f.manager.query('A',q);
 }
 assert.deepEqual(f.calls.map(c=>c.data.llmType),['img','img','']);
});
test('solve includes choice context in the official questionText and follows reordered choices',async t=>{
 const f=fixture(t);f.profiles.A.soutijiangMethods={screenshot:false,solve:true};
 for(const [options,expected]of [[question.options,'B'],[[question.options[1],question.options[0]].map((o,i)=>({...o,label:String.fromCharCode(65+i)})),'A']]){
  f.responses.A.push({errNo:0,result:{option:expected,isAccurate:1}});
  assert.deepEqual(await f.manager.query('A',{...question,options}),{kind:'hit',answer:expected});
  const data=f.calls.at(-1).data;assert.equal(data.questionText,question.title.normalize('NFKC')+'\n'+options.map(o=>o.label+'. '+o.text).join('\n'));assert.deepEqual(data.options,options.map(o=>o.label+'. '+o.text));
 }
 assert.deepEqual(f.calls.map(c=>c.type),['SolveExercise','SolveExercise']);
});
test('solve leaves questions without choices intact',async t=>{
 const f=fixture(t);f.profiles.A.soutijiangMethods={screenshot:false,solve:true};f.responses.A.push({errNo:0,result:{answer:'4'}});
 assert.deepEqual(await f.manager.query('A',{type:'completion',title:'2 的平方是（）。',options:[],blankCount:1}),{kind:'hit',answer:['4']});
 assert.equal(f.calls[0].data.questionText,'2 的平方是()。');assert.deepEqual(f.calls[0].data.options,[]);
});
test('a bank hit or screenshot AI hit clears a previous error without changing quota flags',async t=>{
 const f=fixture(t);f.responses.A.push({message:{errNo:905000}});await assert.rejects(f.manager.query('A',question));assert.equal(f.manager.view('A').status,'attention');
 await f.manager.query('A',question);let state=f.manager.view('A');assert.equal(state.status,'ready');assert.equal(state.error,'');assert.equal(state.message,'');assert.equal(state.blocked,false);assert.equal(state.screenshotExhausted,false);
 f.responses.A.push({message:{errNo:905000}},{message:{errNo:0,list:[]}},{message:{errNo:0,aiText:'# 答案\nB'}});await assert.rejects(f.manager.query('A',question));assert.deepEqual(await f.manager.query('A',question),{kind:'hit',answer:'B'});state=f.manager.view('A');assert.equal(state.status,'ready');assert.equal(state.error,'');
});
test('screenshot answer letters are mapped through returned option text',()=>{const raw={message:{errNo:0,list:[{question:question.title+'\nA. 4\nB. 2',answer:'A'}]}};assert.deepEqual(parseScreenshot(question,raw),{kind:'hit',answer:'B'});raw.message.list[0].question=question.title;assert.throws(()=>parseScreenshot(question,raw),e=>e.code==='soutijiang_answer_invalid');});
test('current official screenshot HTML and equivalent prompt prefix map by option text, ignoring its AI placeholder',()=>{
 const q={type:'single',title:'下列属于单糖的是（）。',options:[{label:'A',text:'淀粉'},{label:'B',text:'葡萄糖'},{label:'C',text:'乳糖'},{label:'D',text:'蔗糖'}]},raw={protocol:'sse',message:{errNo:0,list:[
  {question:'下面属于单糖的是( )<p>A. 葡萄糖</p><p>B. 蔗糖</p><p>C. 乳糖</p><p>D. 淀粉</p>',answer:'A. 葡萄糖'},
  {question:{content:'<p>下列糖类中属于多糖的是()</p><p>A.葡萄糖</p><p>B.蔗糖</p><p>C.乳糖</p><p>D.淀粉</p>'},answer:[{content:'D'}]},
  {question:'单选题\n下列属于单糖的是()。()\nA.葡萄糖\nB.蔗糖\nC.乳糖\nD.淀粉',answer:'',isAi:true,isLastAi:1}
 ]}};assert.deepEqual(parseScreenshot(q,raw),{kind:'hit',answer:'B'});raw.message.list.shift();assert.deepEqual(parseScreenshot(q,raw),{kind:'miss',explicitMiss:true});
});
test('SSE login, permission and rate errors are never mistaken for screenshot quotas',()=>{
 for(const error of [15,304,410004])assert.equal(classifyError({method:'screenshot',protocol:'sse',error,message:'今日次数已用尽'}),'blocked');
 for(const error of [12,303])assert.equal(classifyError({method:'screenshot',protocol:'sse',error,message:''}),'login');
 for(const error of [3,4002])assert.equal(classifyError({method:'screenshot',protocol:'sse',error,message:''}),'failed');
 assert.equal(classifyError({method:'screenshot',protocol:'sse',error:999,message:'今日会员权益次数已用尽，请开通VIP'}),'blocked');
 assert.equal(classifyError({method:'screenshot',protocol:'sse',error:999,message:'今日截图搜题次数已用尽'}),'quota');
});
test('conflicting exact matches never become a guessed answer',()=>{const raw=hit();raw.message.list.push({question:question.title,answer:'2'});assert.throws(()=>parseScreenshot(question,raw),e=>e.code==='soutijiang_answer_ambiguous');});
test('recorded official multi-blank delimiter matches the requested count and preserves C#',()=>{
 const q={title:'2+3=____;4+5=____',type:'completion',options:[],blankCount:2};
 assert.deepEqual(parseSolve(q,{errNo:0,result:{answer:'',option:'5 # 9'}}),{kind:'hit',answer:['5','9']});
 assert.deepEqual(parseSolve({...q,blankCount:1},{errNo:0,result:{answer:'C#'}}),{kind:'hit',answer:['C#']});
 for(const value of ['5 # 9 # 10','5 # ','5,9'])assert.throws(()=>parseSolve(q,{errNo:0,result:{answer:'',option:value}}),e=>e.code==='soutijiang_answer_invalid');
});
test('empty screenshot bank invokes its official AI tab without consuming automatic-answer quota',async t=>{const f=fixture(t);f.profiles.A.soutijiangMethods={screenshot:true,solve:false};f.responses.A.push({message:{errNo:0,list:[]}},{message:{errNo:0,aiText:'# 答案\nB'}});assert.deepEqual(await f.manager.query('A',question),{kind:'hit',answer:'B'});assert.deepEqual(f.calls.map(x=>x.type),['ScreenshotSearch','ScreenshotAi']);assert.equal(f.manager.quotas['provider-A'].solveSuccessful,undefined);});
test('explicit screenshot quota exhaustion switches once to solve',async t=>{const f=fixture(t);f.responses.A.push({message:{errNo:4002},transport:{errstr:'今日截图搜题次数已达上限'}},{errNo:0,result:{option:'B'}});assert.deepEqual(await f.manager.query('A',question),{kind:'hit',answer:'B'});assert.deepEqual(f.calls.map(x=>x.type),['ScreenshotSearch','SolveExercise']);assert.equal(f.manager.view('A').screenshotExhausted,true);f.responses.A.push({errNo:0,result:{option:'A'}});assert.deepEqual(await f.manager.query('A',question),{kind:'hit',answer:'A'});assert.equal(f.calls.at(-1).type,'SolveExercise');});
test('unknown screenshot errors are not assumed to be quota exhaustion',async t=>{const f=fixture(t);f.responses.A.push({message:{errNo:4002}});await assert.rejects(f.manager.query('A',question),e=>e.code==='soutijiang_provider_error');assert.equal(f.calls.length,1);assert.equal(f.manager.view('A').screenshotExhausted,false);});
test('both limits persist and skip later questions until next China calendar day',async t=>{const f=fixture(t);f.responses.A.push({message:{errNo:4002},transport:{errstr:'截图搜题额度已耗尽'}},{errNo:4002,result:{isVip:true}});await assert.rejects(f.manager.query('A',question),e=>e.code==='soutijiang_daily_exhausted');assert.equal(f.calls.length,2);await assert.rejects(f.manager.query('A',{...question,title:'另一道题目'}),e=>e.code==='soutijiang_daily_exhausted');assert.equal(f.calls.length,2);assert.ok(fs.existsSync(path.join(f.root,'bridge-data/soutijiang/quota.json')));f.setNow(Date.parse('2026-11-14T16:00:01Z'));assert.deepEqual(await f.manager.query('A',question),{kind:'hit',answer:'B'});assert.equal(f.calls.at(-1).type,'ScreenshotSearch');});
test('a provider login reused by two learning accounts shares its exhausted quota',async t=>{const f=fixture(t,{identity:'same-provider'});f.responses.A.push({message:{errNo:1},transport:{errstr:'截图搜题次数已达到上限'}},{errNo:4002});await assert.rejects(f.manager.query('A',question),e=>e.code==='soutijiang_daily_exhausted');await assert.rejects(f.manager.query('B',question),e=>e.code==='soutijiang_daily_exhausted');assert.equal(f.calls.length,2);});
test('login errors do not drain quotas or trigger retries',async t=>{const f=fixture(t);f.responses.A.push({message:{errNo:303}});await assert.rejects(f.manager.query('A',question),e=>e.code==='soutijiang_login_required');assert.equal(f.calls.length,1);assert.equal(f.manager.view('A').loggedIn,false);assert.equal(f.manager.view('A').screenshotExhausted,false);});
test('verification stops subsequent requests instead of attempting to bypass it',async t=>{const f=fixture(t);f.responses.A.push({message:{errNo:410004}});await assert.rejects(f.manager.query('A',question),e=>e.code==='soutijiang_verification_required');await assert.rejects(f.manager.query('A',question),e=>e.code==='soutijiang_verification_required');assert.equal(f.calls.length,1);});
test('status refresh preserves verification notices and detects logged-out sessions',async t=>{const f=fixture(t);await f.manager.login('A');f.sessions.get('A').loggedIn=false;assert.equal((await f.manager.state('A',{refresh:true})).status,'login-required');f.sessions.get('A').loggedIn=true;f.responses.A.push({message:{errNo:410004}});await assert.rejects(f.manager.query('A',question),e=>e.code==='soutijiang_verification_required');const state=await f.manager.state('A',{refresh:true});assert.equal(state.blocked,true);assert.equal(state.status,'attention');assert.equal(state.error,'soutijiang_verification_required');});
test('identical concurrent requests are coalesced',async t=>{const f=fixture(t),pending=deferred();f.responses.A.push(()=>pending.promise);const a=f.manager.query('A',question),b=f.manager.query('A',question);assert.equal(a,b);pending.resolve(hit());assert.deepEqual(await a,{kind:'hit',answer:'B'});assert.equal(f.calls.length,1);});
test('the gateway timeout is not question identity, but the full passage and choice order are',async t=>{
 const f=fixture(t);f.profiles.A.soutijiangMethods={screenshot:false,solve:true};
 f.responses.A.push(...Array(3).fill({errNo:0,result:{option:'A',isAccurate:1}}));
 const base={...question,title:'【阅读原文】One\n【本题】'+question.title};
 const first=f.manager.query('A',{...base,timeoutMs:50000}),again=f.manager.query('A',{...base,timeoutMs:49999});
 const another=f.manager.query('A',{...base,title:base.title.replace('One','Two')});
 const reordered=f.manager.query('A',{...base,options:[{label:'A',text:'4'},{label:'B',text:'2'}]});
 await Promise.all([first,again,another,reordered]);assert.equal(first,again);assert.equal(f.calls.length,3);
});
function oversizedFixture(t){
 return fixture(t,{sessionFactory:async(input,s)=>{
  s.image=async()=>{throw Object.assign(new Error('fixture render limit'),{code:'soutijiang_image_too_large'});};return s;
 }});
}
test('star gateway delivers all paragraphs, final task and labelled choices to text solve when the screenshot is too tall',async t=>{
 const f=oversizedFixture(t),{createGateway}=require('../src/fusion/gateway/index.cjs');
 const gateway=createGateway({mode:'live',accounts:[{id:'A',searchMethods:[{id:'soutijiang',enabled:true},{id:'xingchan-ai',enabled:false},{id:'xingchan-bank',enabled:false}]}],soutijiangSearch:(uid,q)=>f.manager.query(uid,q)});
 const options=[...'ABCDEFGHIJ'].map(label=>({label,text:'段落 '+label}));
 const title='【阅读原文】\n'+options.map(({label})=>'['+label+'] '+'Plain text. '.repeat(110)+'End '+label).join('\n')+'\n【本题】\nWhich paragraph mentions the final result?';
 assert.ok(title.length>13000&&title.length<16000);
 f.responses.A.push({errNo:0,result:{option:'J',isAccurate:1}});
 const result=await gateway.queryBrowser('A',{normalized:true,type:'single',title,options,courseName:'外语'});
 assert.deepEqual(result,{kind:'hit',answer:'J'});assert.equal(f.calls.length,1);assert.equal(f.calls[0].type,'SolveExercise');
 const data=f.calls[0].data,choices=options.map(o=>o.label+'. '+o.text);
 assert.equal(data.questionText,[title,...choices].join('\n'));assert.deepEqual(data.options,choices);
 assert.equal(data.courseName,'外语');assert.equal(data.base64,'');assert.equal(data.llmType,'');
 assert.equal(f.manager.view('A').screenshotExhausted,false);
});
test('oversized screenshots never silently drop diagrams or activate a disabled text solver',async t=>{
 const f=oversizedFixture(t);
 for(const imageQuestion of [{...question,images:['data:image/png;base64,AAAA']},{...question,title:question.title+'<img src="https://example.invalid/q.png">'}]){
  await assert.rejects(f.manager.query('A',imageQuestion),e=>e.code==='soutijiang_image_too_large');
 }
 f.profiles.A.soutijiangMethods={screenshot:true,solve:false};
 await assert.rejects(f.manager.query('A',question),e=>e.code==='soutijiang_image_too_large');assert.equal(f.calls.length,0);
});
test('different accounts issue provider requests sequentially',async t=>{const f=fixture(t),pending=deferred();f.responses.A.push(()=>pending.promise);const a=f.manager.query('A',question),b=f.manager.query('B',question);await new Promise(setImmediate);assert.deepEqual(f.calls.map(x=>x.uid),['A']);pending.resolve(hit());await Promise.all([a,b]);assert.deepEqual(f.calls.map(x=>x.uid),['A','B']);});
test('stopping an account cancels its queued work',async t=>{const f=fixture(t),pending=deferred();f.responses.A.push(()=>pending.promise);const a=f.manager.query('A',question),b=f.manager.query('B',question);const check=assert.rejects(b,e=>e.code==='soutijiang_cancelled');await f.manager.stop('B');pending.resolve(hit());await a;await check;assert.deepEqual(f.calls.map(x=>x.uid),['A']);});
test('stopping during helper creation waits for and closes the late helper',async t=>{const pending=deferred(),f=fixture(t,{sessionFactory:async(_,s)=>{await pending.promise;return s;}});const start=f.manager.login('A'),check=assert.rejects(start,e=>e.code==='soutijiang_cancelled');let stopped=false;const stop=f.manager.stop('A').then(()=>{stopped=true;});await new Promise(setImmediate);assert.equal(stopped,false);pending.resolve();await Promise.all([stop,check]);assert.equal(f.sessions.get('A').closedValue,true);});
test('QR comes from the session and disappears after the user logs in',async t=>{const f=fixture(t,{loggedIn:false});const state=await f.manager.login('A');assert.equal(state.status,'awaiting-login');assert.match(state.qrImage,/^data:image\/png/);f.sessions.get('A').loggedIn=true;const ready=await f.manager.state('A',{refresh:true});assert.equal(ready.loggedIn,true);assert.equal(ready.qrImage,'');});
test('only an explicit second login renews a pending QR and polling preserves it',async t=>{const f=fixture(t,{loggedIn:false});await f.manager.login('A');const first=f.sessions.get('A');await f.manager.state('A',{refresh:true});assert.equal(f.sessions.get('A'),first);assert.equal(first.closedValue,false);await f.manager.login('A');assert.equal(first.closedValue,true);assert.notEqual(f.sessions.get('A'),first);assert.equal(f.manager.view('A').status,'awaiting-login');});
test('login UI transition from removed App canvas to WeChat never waits on the removed node',async()=>{
 const vm=require('node:vm');let step=0,removedReads=0,front=0;
 const pixels=new Uint8ClampedArray(100*100*4);for(let i=3;i<pixels.length;i+=4)pixels[i]=255;
 const appCanvas={width:100,height:100,getBoundingClientRect:()=>({width:100,height:100}),getContext:()=>({getImageData:()=>({data:pixels})}),toDataURL:()=> 'data:image/png;base64,app'};
 const image={src:'https://open.weixin.qq.com/connect/qrcode/sample',complete:true,naturalWidth:470,naturalHeight:470,getBoundingClientRect:()=>({width:160,height:160})};
 const frame={url:()=> 'https://open.weixin.qq.com/connect/qrconnect',evaluate:async fn=>vm.runInNewContext('('+fn.toString()+')()',{URL,getComputedStyle:()=>({visibility:'visible'}),document:{body:{innerText:''},images:[image],createElement:()=>({getContext:()=>({drawImage(){}}),toDataURL:()=> 'data:image/png;base64,wechat'})}})};
 const page={bringToFront:async()=>{front++;},frames:()=>++step>=3?[frame]:[],locator:()=>({evaluateAll:async fn=>fn(step===1?[appCanvas]:[]),waitFor:()=>{removedReads++;throw Error('must not wait for removed nodes');}})};
 const qr=await readOfficialQr(page);assert.equal(qr.loginMethod,'wechat-qr');assert.equal(qr.qrImage,'data:image/png;base64,wechat');assert.equal(removedReads,0);assert.equal(front,1);
});
test('official unavailable and expired QR notices surface immediately',async()=>{
 for(const [message,code]of [['微信登录暂时不可用','soutijiang_wechat_unavailable'],['二维码已过期','soutijiang_qr_expired']]){
  const frame={url:()=> 'https://open.weixin.qq.com/connect/qrconnect',evaluate:async fn=>require('node:vm').runInNewContext('('+fn.toString()+')()',{document:{body:{innerText:message}}})};
  await assert.rejects(readOfficialQr({bringToFront:async()=>{},frames:()=>[frame]}),e=>e.code===code);
 }
});
test('visible official login reuses the same profile and remains recoverable after its window closes',async t=>{
 const f=fixture(t,{loggedIn:false});await f.manager.login('A');const first=f.sessions.get('A');
 const visible=await f.manager.login('A',{visible:true}),second=f.sessions.get('A');assert.equal(first.closedValue,true);assert.equal(second.input.visible,true);assert.equal(first.input.profile,second.input.profile);assert.equal(visible.loginMethod,'official-window');
 second.loggedIn=true;assert.equal((await f.manager.state('A',{refresh:true})).loggedIn,true);await f.manager.stop('A');assert.equal(f.manager.configured('A'),true);
});
test('logout uses the official logout operation and closes only its helper',async t=>{const f=fixture(t);await f.manager.login('A');await f.manager.login('B');await f.manager.logout('A');assert.equal(f.sessions.get('A').closedValue,true);assert.equal(f.sessions.get('B').closedValue,false);assert.equal(f.manager.view('A').loggedIn,false);});
test('network failure closes its helper and is never counted as a miss',async t=>{const f=fixture(t);f.responses.A.push(Error('network'));await assert.rejects(f.manager.query('A',question),e=>e.code==='soutijiang_request_failed');assert.equal(f.calls.length,1);assert.equal(f.sessions.get('A').closedValue,true);});
test('malformed or hidden answers never become a usable answer',()=>{assert.throws(()=>parseScreenshot(question,{message:{errNo:0}}));const raw=hit();raw.message.list[0].answerHide=true;assert.throws(()=>parseScreenshot(question,raw),e=>e.code==='soutijiang_answer_restricted');assert.throws(()=>parseSolve(question,{errNo:0}));assert.deepEqual(parseSolve({type:'judgement',options:[]},{errNo:0,result:{answer:false}}),{kind:'hit',answer:'错'});});
test('unsafe account paths are rejected before creating a session',async t=>{const f=fixture(t);await assert.rejects(f.manager.login('../outside'),e=>e.code==='invalid_account');assert.equal(f.sessions.size,0);});
test('Windows and object reserved account names are rejected',async t=>{const f=fixture(t);for(const uid of ['CON','nul','COM1','LPT9','constructor','__proto__'])await assert.rejects(f.manager.login(uid),e=>e.code==='invalid_account');assert.equal(f.sessions.size,0);});
test('connect state reports missing or incompatible extension as a displayable state',async t=>{const f=fixture(t,{checkFiles:true});fs.unlinkSync(path.join(f.ext,'manifest.json'));let state=await f.manager.state('A',{connect:true});assert.equal(state.installed,false);assert.equal(state.error,'soutijiang_extension_missing');fs.writeFileSync(path.join(f.ext,'manifest.json'),JSON.stringify({...f.manifest,version:'99.0.0'}));state=await f.manager.state('A',{connect:true});assert.equal(state.compatible,false);assert.equal(state.error,'soutijiang_extension_incompatible');});
test('quota classification is explicit and uses the intended calendar',()=>{assert.equal(classifyError({method:'screenshot',error:4002,message:''}),'failed');assert.equal(classifyError({method:'solve',error:4002,message:''}),'quota');assert.equal(dayKey(Date.parse('2026-11-14T15:59:59Z')),'2026-11-14');assert.equal(dayKey(Date.parse('2026-11-14T16:00:00Z')),'2026-11-15');});
test('with automatic answers disabled, a screenshot restriction is cached without requesting solve',async t=>{const f=fixture(t);f.profiles.A.soutijiangMethods={screenshot:true,solve:false};const masked=hit();masked.protocol='sse';masked.message.info={showVipMask:true};f.responses.A.push(masked);await assert.rejects(f.manager.query('A',question),e=>e.code==='soutijiang_answer_restricted');await assert.rejects(f.manager.query('A',question),e=>e.code==='soutijiang_answer_restricted');assert.equal(f.calls.length,1);assert.equal(f.manager.view('A').blocked,false);assert.equal(f.manager.view('A').methodRestrictions.screenshot,true);assert.equal(f.manager.view('A').screenshotExhausted,false);});

test('independent switches route requests and both off performs no helper work',async t=>{
 const f=fixture(t);f.profiles.A.soutijiangMethods={screenshot:false,solve:false};await assert.rejects(f.manager.query('A',question),e=>e.code==='soutijiang_methods_disabled');assert.equal(f.sessions.size,0);
 f.profiles.A.soutijiangMethods={screenshot:false,solve:true};f.responses.A.push({errNo:0,result:{answer:'4'}});assert.equal((await f.manager.query('A',question)).answer,'B');assert.deepEqual(f.calls.map(x=>x.type),['SolveExercise']);
 f.profiles.A.soutijiangMethods={screenshot:true,solve:false};assert.equal((await f.manager.query('A',question)).answer,'B');assert.deepEqual(f.calls.map(x=>x.type),['SolveExercise','ScreenshotSearch']);assert.deepEqual(f.manager.view('B').methods,{screenshot:true,solve:true});
});
test('screenshot entitlement does not prohibit a separately authorized automatic answer',async t=>{
 const f=fixture(t);f.responses.A.push({protocol:'sse',message:{errNo:0,info:{showVipMask:1}}},{errNo:0,result:{answer:'4'}},{errNo:0,result:{answer:'4'}});
 for(let i=0;i<2;i++)assert.equal((await f.manager.query('A',question)).answer,'B');assert.deepEqual(f.calls.map(x=>x.type),['ScreenshotSearch','SolveExercise','SolveExercise']);
 const state=f.manager.view('A');assert.equal(state.blocked,false);assert.equal(state.methodRestrictions.screenshot,true);assert.equal(state.methodRestrictions.solve,false);assert.equal(state.screenshotExhausted,false);assert.equal(f.manager.quotas['provider-A'].solveSuccessful,2);assert.equal(f.manager.quotas['provider-A'].screenshotSuccessful,undefined);
});
test('restricted screenshot and exhausted solve are not reported as both quotas exhausted',async t=>{
 const f=fixture(t);f.responses.A.push({message:{errNo:0,info:{showVipMask:1}}},{errNo:4002});for(let i=0;i<2;i++)await assert.rejects(f.manager.query('A',question),e=>e.code==='soutijiang_answer_restricted');assert.equal(f.calls.length,2);assert.equal(f.manager.view('A').solveExhausted,true);assert.equal(f.manager.view('A').screenshotExhausted,false);
});
test('a disabled solve channel cannot be used when screenshot quota runs out',async t=>{
 const f=fixture(t);f.profiles.A.soutijiangMethods={screenshot:true,solve:false};f.responses.A.push({message:{errNo:1},transport:{errstr:'今日截图搜题次数已耗尽'}});await assert.rejects(f.manager.query('A',question),e=>e.code==='soutijiang_daily_exhausted');assert.equal(f.calls.length,1);
});
test('solve restriction is isolated from screenshots and can be explicitly rechecked after login',async t=>{
 const f=fixture(t);f.profiles.A.soutijiangMethods={screenshot:false,solve:true};f.responses.A.push({errNo:0,result:{answerHide:1,answer:'4'}});await assert.rejects(f.manager.query('A',question),e=>e.code==='soutijiang_answer_restricted');f.profiles.A.soutijiangMethods={screenshot:true,solve:true};assert.equal((await f.manager.query('A',question)).answer,'B');assert.equal(f.manager.view('A').methodRestrictions.solve,true);await f.manager.login('A');assert.equal(f.manager.view('A').methodRestrictions.solve,false);
});
