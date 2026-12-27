'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),{EventEmitter}=require('node:events');
const version=require('../src/fusion/product-version.cjs'),{disableBackgroundMode}=require('../src/fusion/browser-background-mode.cjs');
test('Soutijiang extension startup without userscripts is intentional; OCS still warns',async()=>{
 const file=fs.readFileSync(path.join(__dirname,'../src/ocs-app/lib/src/worker/index.js'),'utf8'),header=file.slice(file.indexOf('var __awaiter'),file.indexOf('var __importDefault'));
 const source=file.slice(file.indexOf('function setupUserScripts('),file.indexOf('function runPlaywrightScripts('));
 const context={Promise};vm.createContext(context);vm.runInContext(header+'\n'+source+';this.setup=setupUserScripts;',context);
 assert.equal((await context.setup({userscripts:[],config:{browserScript:'soutijiang'}})).length,0);
 assert.equal((await context.setup({userscripts:[],config:{browserScript:'ocs'}})).length,1);
});
test('display and update ordering retain the release revision',()=>{
 assert.equal(version.display({version:'2.6.2',updateRevision:5}),'2.6.2(5)');assert.equal(version.display({version:'2.6.1'}),'2.6.1');
 for(const [a,b,expected]of [['2.6.2(6)','2.6.2(5)',true],['2.6.2(5)','2.6.2(5)',false],['2.6.2','2.6.2(5)',false],['2.6.3','2.6.2(99)',true],['2.6.2(10)','2.6.2(9)',true]])assert.equal(version.newer(a,b),expected);
 for(const value of ['2.6.2(0)','2.6.2(-1)','2.6.2(65536)','2.6.2(test)'])assert.throws(()=>version.parts(value));
 assert.throws(()=>version.display({version:'2.6.2',updateRevision:'5'}));
});
test('browser preference disables background mode without discarding other settings or a corrupt original',t=>{
 const base=path.resolve(process.env.XBT_TEST_TMP||__dirname),root=fs.mkdtempSync(path.join(base,'background-test-')),file=path.join(root,'Local State');
 t.after(()=>{assert.equal(path.dirname(root),base);fs.rmSync(root,{recursive:true});});
 const original=JSON.stringify({background_mode:{enabled:true,other:42},extensions:{keep:'fixture'}});fs.writeFileSync(file,original);
 assert.equal(disableBackgroundMode(root),true);assert.deepEqual(JSON.parse(fs.readFileSync(file)),{background_mode:{enabled:false,other:42},extensions:{keep:'fixture'}});assert.equal(fs.readFileSync(file+'.xuebutong-background-backup','utf8'),original);
 const stamp=fs.statSync(file).mtimeMs;assert.equal(disableBackgroundMode(root),false);assert.equal(fs.statSync(file).mtimeMs,stamp);
 fs.writeFileSync(file,'invalid fixture');assert.throws(()=>disableBackgroundMode(root));assert.equal(fs.readFileSync(file,'utf8'),'invalid fixture');
});
for(const kind of ['CXPhoneLoginScript','CXUnitLoginScript'])test(kind+' forwards the worker OCR endpoint through the actual login flow',async()=>{
 const calls=[],exports={},page=new EventEmitter();let url='';
 const utils={slowType:async()=>{},breakVerifyCode:async(_p,_a,_i,opts)=>calls.push(opts)};
 class Script extends EventEmitter{constructor(_config,body){super();this.run=body.run;}}
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../src/ocs-app/lib/src/scripts/automation/wk/cx.js'),'utf8'),{exports,setTimeout,clearTimeout,Promise,require:id=>id==='../../utils'?utils:{PlaywrightScript:Script}});
 const locator={first(){return this;},waitFor:async opts=>assert.equal(opts.state,'visible')};
 Object.assign(page,{waitForFunction:async(_check,_arg,options)=>assert.ok(options.timeout>0),locator:()=>locator,evaluate:async()=>[],goto:async next=>{calls.push(next);url='https://passport2.chaoxing.com/login';},url:()=>url,waitForTimeout:async()=>{},waitForLoadState:async()=>{},fill:async()=>{},$:async selector=>['#numVerCode','#vercode'].includes(selector)?{}:null,click:async selector=>{if(selector==='#loginBtn'){url='https://i.chaoxing.com/base';page.emit('load',page);}}});
 const errors=[];exports[kind].on('script-error',e=>errors.push(e));const opts={ocrApiUrl:'http://localhost:12345/ocr',ocrApiImageKey:'image',detBackgroundKey:'det_bg',detTargetKey:'det_target'};
 await exports[kind].run(page,{phone:'fixture',id:'fixture',password:'fixture',unit:'fixture'},opts);
 assert.deepEqual(errors,[]);assert.equal(calls[0],'http://i.chaoxing.com/');assert.equal(calls[1].ocrApiUrl,opts.ocrApiUrl);assert.equal(calls[1].ocrApiImageKey,'image');assert.equal(page.listenerCount('load'),0);assert.equal(page.listenerCount('close'),0);
});
