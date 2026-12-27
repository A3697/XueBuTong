'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {IntegrationController} = require('../src/fusion/controller.cjs');
const restart = require('../src/fusion/restart-policy.cjs');
const sync = require('../src/fusion/credential-sync.js');

test('startup sync skips full settings, retains names and detects real login changes', async () => {
  const uid = 'synthetic-a';
  const profile = {kind:'cx-phone', username:'13900000001', password:'synthetic', unit:''};
  const labRoot = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'login-test-'));
  try {
    const vault = {isEncryptionAvailable:()=>true, encryptString:x=>Buffer.from(x), decryptString:b=>b.toString()};
    const c = new IntegrationController({labRoot, vault});
    c.syncNativeLogin({uid,login:profile,summaryOnly:true});
    c.base(uid).displayName='Sample';
    const before = restart.loginSnapshot(c,uid);
    assert.equal(before.identity,restart.snapshot(c,uid).identity);
    assert.deepEqual(c.getSettings({uid,migrationOnly:true}),{nativeLoginConfigured:true});
    let reads=0, writes=0;
    c.persist=()=>{writes++;};
    c.getSettings=()=>{reads++; throw Error('Unexpected full read');};
    const updates=[];
    const job=sync.create({bridge:c,readNative:()=>[{uid,...profile}],onUpdate:(_,value)=>updates.push(value)});
    await job.initialize();
    await job.flush();
    assert.deepEqual(updates,[{uid,displayName:'Sample'}]);
    assert.equal(writes,0);
    profile.password='synthetic-2';
    await job.flush();
    assert.equal(reads,0);
    assert.equal(writes,1);
    assert.deepEqual(updates[1],{uid,displayName:''});
    assert.deepEqual(restart.affected(before,restart.loginSnapshot(c,uid)),['xingchan']);
  } finally {
    fs.rmSync(labRoot,{recursive:true,force:true});
  }
});

test('migration reads only legacy login and never overrides explicit native selection', async () => {
  const items=[{uid:'old',kind:'none'},{uid:'selected',kind:'none',hasNativeSelection:true}];
  const reads=[], writes=[], requests=[];
  const job=sync.create({
    bridge:{
      getSettings:req=>{reads.push(req);return {username:'sample',password:'fixture',hasPassword:true};},
      syncNativeLogin:req=>{requests.push(req);return {uid:req.uid};}
    },
    readNative:()=>items, writeNative:record=>{writes.push(record.uid);items[0]=record;}
  });
  await job.initialize();
  await job.flush();
  assert.deepEqual(reads,[{uid:'old',migrationOnly:true}]);
  assert.deepEqual(writes,['old']);
  assert.equal(requests.length,2);
  assert.ok(requests.every(req=>req.summaryOnly));
});

test('archive and spreadsheet dependencies load only for an actual operation', async () => {
  const operations=[], loaded=[], api={};
  let canceled=true;
  const stubs={
    electron:{dialog:{showSaveDialog:async()=>({canceled,filePath:'sheet.xlsx'})}},
    axios:{}, '../logger':{Logger:()=>({})},
    'adm-zip':class { addLocalFile(){} writeZip(file,done){operations.push(file);done();} },
    unzipper:{Open:{file:async()=>({extract:({path})=>operations.push(path)})}},
    xlsx:{utils:{book_new:()=>({})},writeFile:(_,file)=>operations.push(file)}
  };
  const code=fs.readFileSync(path.join(__dirname,'../src/ocs-app/lib/src/utils/index.js'),'utf8');
  vm.runInNewContext(code,{exports:api,require:id=>{
    if(['adm-zip','unzipper','xlsx'].includes(id))loaded.push(id);
    return stubs[id]||require(id);
  }});
  api.exportExcel([],'cancel');
  await Promise.resolve();
  assert.deepEqual(loaded,[]);
  await api.zip('source','archive.zip');
  await api.unzip('archive.zip','target');
  canceled=false;
  api.exportExcel([],'save');
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(loaded,['adm-zip','unzipper','xlsx']);
  assert.deepEqual(operations,['archive.zip','target','sheet.xlsx']);
});

test('shortcut activation uses only the main window, without a second startup or early blank window', async () => {
  const {EventEmitter} = require('node:events');
  const app = new EventEmitter(), win = new EventEmitter(), api = {};
  let handler, marker;
  let minimized=false, visible=false, destroyed=false;
  const calls=[];
  Object.assign(win, {
    isDestroyed:()=>destroyed, isVisible:()=>visible, isMinimized:()=>minimized,
    getNativeWindowHandle:()=>Buffer.from([77,0,0,0,0,0,0,0]),
    hookWindowMessage:(id,cb)=>{assert.equal(id,0x8058);handler=cb;},
    show:()=>{calls.push('show');visible=true;}, restore:()=>{calls.push('restore');minimized=false;},
    focus:()=>calls.push('focus'), webContents:{send:()=>calls.push('ipc')}
  });
  app.getAppPath=()=>path.resolve('ocs-lab/resources/app');
  const source=fs.readFileSync(path.join(__dirname,'../src/ocs-app/lib/src/tasks/global.listener.js'),'utf8');
  const mocks={'../window':{},electron:{app},fs:{writeFileSync:(file,value)=>{marker=[file,value];}}};
  vm.runInNewContext(source,{exports:api, require:id=>mocks[id]||require(id), process:{platform:'win32',pid:123},setImmediate});
  api.globalListenerRegister(win);
  assert.deepEqual(marker,[path.resolve('evidence/main-window.txt'),'123 77']);
  const shortcut=async()=>{handler();await new Promise(resolve=>setImmediate(resolve));return calls.splice(0);};
  assert.deepEqual(await shortcut(),[]);
  win.emit('show');
  minimized=true;
  assert.deepEqual(await shortcut(),['restore','show','focus']);
  assert.deepEqual(await shortcut(),['focus']);
  visible=false;
  assert.deepEqual(await shortcut(),['show','focus']);
  visible=false;
  app.emit('second-instance',{},['app.exe']);
  assert.deepEqual(calls.splice(0),['show','focus']);
  destroyed=true;
  assert.deepEqual(await shortcut(),[]);
});

