'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),{EventEmitter}=require('node:events');
const Config=require('../src/fusion/automation-config.js'),{PlaywrightScript}=require('../src/ocs-app/lib/src/scripts/script.js');
function dispatch(runners={}){
 const file=path.join(__dirname,'../src/ocs-app/lib/src/scripts/index.js'),exports={};
 vm.runInNewContext(fs.readFileSync(file,'utf8'),{exports,__dirname:path.dirname(file),require:id=>{
  if(id.includes('/automation/wk/'))return runners;
  if(id==='./script')return {PlaywrightScript};
  if(id.endsWith('automation-config.js'))return Config;
  return require(id);
 }});
 return exports;
}
test('official unified modes invoke the retained platform flows and release all forwarding listeners',async()=>{
 const calls=[],runners={};
 for(const id of ['CXUnitLoginScript','CXPhoneLoginScript','ZHSUnitLoginScript','ZHSPhoneLoginScript','ZJYLoginScript','ICVELoginScript','ICourseLoginScript']){
  runners[id]=new EventEmitter();runners[id].run=async(page,configs,options)=>{calls.push({id,configs,options});runners[id].emit('script-data','fixture');if(options.fail)throw Error('fixture failure');};
 }
 const exports=dispatch(runners);
 const cx=exports.scripts.find(s=>s.name==='超星-自动登录'),zhs=exports.scripts.find(s=>s.name==='智慧树-自动登录');
 let forwarded=0;zhs.on('script-data',()=>forwarded++);
 await zhs.run({}, {loginType:'unit',id:'fixture-id',schoolname:'学校甲',password:'fixture'},{});
 await zhs.run({}, {loginType:'phone',phone:'fixture-phone',password:'fixture'},{});
 await cx.run({}, {loginType:'unit'},{});await cx.run({}, {loginType:'phone'},{});
 assert.deepEqual(calls.map(c=>c.id),['ZHSUnitLoginScript','ZHSPhoneLoginScript','CXUnitLoginScript','CXPhoneLoginScript']);
 assert.equal(forwarded,2);assert.equal(calls[0].configs.schoolname,'学校甲');
 await assert.rejects(zhs.run({}, {loginType:'unit'},{fail:true}),/fixture failure/);
 for(const runner of Object.values(runners)){assert.equal(runner.listenerCount('script-data'),0);assert.equal(runner.listenerCount('script-error'),0);}
 const mooc=exports.scripts.find(s=>s.name==='中国大学MOOC-自动账号登录');await mooc.run({}, {username:'fixture@example.test'},{});assert.equal(calls.at(-1).id,'ICourseLoginScript');
});

test('only required fields for the selected platform and login type trigger manual mode',()=>{
 const {manualLoginTarget}=dispatch();
 for(const [name,configs,host] of [
  ['超星-手机密码登录',{phone:'fixture'},'i.chaoxing.com'],
  ['超星-学校机构登录',{unit:'school',id:'fixture'},'i.chaoxing.com'],
  ['智慧树-手机密码登录',{phone:'fixture'},'onlineweb.zhihuishu.com'],
  ['智慧树-学校登录',{schoolname:'school',id:'fixture'},'onlineweb.zhihuishu.com'],
  ['智慧职教-账号密码登录',{username:'fixture'},'sso.icve.com.cn'],
  ['职教云-账号密码登录',{username:'fixture'},'zjy2.icve.com.cn'],
  ['中国大学MOOC-自动账号登录',{username:'fixture'},'www.icourse163.org']
 ]){
  const full={...configs,password:'fixture-pass'};
  assert.equal(manualLoginTarget(Config.normalize({name,configs:full})),null);
  for(const field of Object.keys(full)){
   const manual=manualLoginTarget(Config.normalize({name,configs:{...full,[field]:'  '}}));
   assert.equal(new URL(manual.url).hostname,host);
   assert.equal(manual.institution,name==='超星-学校机构登录');
   assert.doesNotMatch(manual.url,/fixture/);
  }
 }
 assert.equal(manualLoginTarget(Config.normalize({name:'通用-新建页面',configs:{url:'example.test'}})),null);
});
test('timeout diagnostics omit empty fields, query strings and fill values',()=>{
 const source=fs.readFileSync(path.join(__dirname,'../src/ocs-app/lib/src/worker/index.js'),'utf8');
 const ScriptWorker={};
 vm.runInNewContext(source.slice(source.indexOf('ScriptWorker.getTransformedErrorMessage ='),source.indexOf('function formatExtensionArguments(')),{ScriptWorker,URL});
 const render=ScriptWorker.getTransformedErrorMessage;
 const timeout=new Error('locator.fill: Timeout 10000ms exceeded. private-diagnostic');
 assert.doesNotMatch(render(timeout),/操作|页面地址|参数|<|private/);
 const message=render(timeout,{url:'https://example.invalid/login?token=fixture',property:'填写',args:'fixture-pass'});
 assert.match(message,/填写.*example\.invalid/);
 assert.doesNotMatch(message,/参数|fixture|private|<|token/);
 assert.equal(render('正常说明'),'正常说明');
});
test('legacy browser log presentation preserves text and line breaks without empty HTML fields',()=>{
 const source=fs.readFileSync(path.join(__dirname,'../src/fusion/workspace-ui.js'),'utf8');
 const context={};
 vm.runInNewContext(source.slice(source.indexOf('  function browserLogText('),source.indexOf('  function readBrowserLogs(')),context);
 const message=context.browserLogText('超时<br />操作：<br>参数： <br/>页面：<a href="https://example.invalid"></a><br>请<a href="https://example.invalid">重试</a>');
 assert.equal(message,'超时\n请重试');
 assert.equal(context.browserLogText('进度 5 < 10'),'进度 5 < 10');
});
