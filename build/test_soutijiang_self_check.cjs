'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {EventEmitter}=require('node:events');
const {ApplicationSettings,PUBLIC_PAGE,STORE_ID}=require('../src/fusion/application-settings.cjs');
const {SUPPORTED_VERSION}=require('../src/fusion/soutijiang-compat.cjs');
const {attach}=require('../src/fusion/soutijiang-homework.cjs');

// Read only a saved PC release ZIP and the runtime's ZIP library. Never open a
// real profile, run extension code or connect to a browser or download service.
const {XBT_STJ_OFFICIAL_ZIP:zip,XBT_RUNTIME_ROOT:runtime}=process.env;
const official={skip:zip&&runtime?false:'Set XBT_STJ_OFFICIAL_ZIP and XBT_RUNTIME_ROOT to exercise the PC release'};
const download='https://cdn.daxuesoutijiang.com/attachfile/test.zip';
function fixture(t){
 const base=fs.realpathSync(process.env.XBT_TEST_TMP||os.tmpdir());
 const root=fs.mkdtempSync(path.join(base,'stj-install-'));
 t.after(()=>{
  assert.equal(path.dirname(fs.realpathSync(root)),base);
  assert.match(path.basename(root),/^stj-install-/);
  fs.rmSync(root,{recursive:true,force:true});
 });
 const requests=[];
 const settings=new ApplicationSettings(root,{
  fetchBytes:async url=>{
   requests.push(url);
   if(url===PUBLIC_PAGE)return Buffer.from('<a href="'+download+'">PC</a>');
   assert.equal(url,download);
   return fs.readFileSync(zip);
  },
  zipFactory:bytes=>{
   const AdmZip=require(path.resolve(runtime,'ocs-lab/resources/app/node_modules/adm-zip'));
   return new AdmZip(bytes);
  },
 });
 const dir=path.join(settings.extensions,'daxuesoutijiang');
 return {root,settings,requests,dir,manifest:path.join(dir,'manifest.json')};
}

function publicReport(report,status,root){
 assert.equal(report.status,status);
 assert.equal(report.compatible,status==='compatible');
 assert.equal(report.supportedVersion,SUPPORTED_VERSION);
 assert.ok(Number.isFinite(Date.parse(report.checkedAt)));
 assert.equal('directory' in report,false);
 assert.ok(!JSON.stringify(report).includes(path.basename(root)));
}

test('application state and manual recheck are offline and hide local paths and invalid metadata',async t=>{
 const {root,settings,dir,manifest,requests}=fixture(t);
 const missing=settings.state().soutijiang;
 publicReport(missing,'missing',root);
 assert.equal(missing.installed,false);
 assert.equal(missing.checks,settings.checkSoutijiang().checks);
 assert.notEqual(missing.checks,settings.checkSoutijiang(true).checks);
 fs.mkdirSync(dir,{recursive:true});
 fs.writeFileSync(manifest,'{"version":"private-value"');
 const invalid=settings.state().soutijiang;
 publicReport(invalid,'invalid',root);
 assert.doesNotMatch(JSON.stringify(invalid),/private-value/);
 await assert.rejects(attach(null,{root}),/兼容性自检/);
 assert.deepEqual(requests,[]);
 assert.equal(fs.existsSync(settings.file),false);
});

test('official ZIP passes preflight, preserves disabled state and runs a fresh manual scan',official,async t=>{
 const {root,settings,requests}=fixture(t);
 settings.set({group:'extensions',id:'daxuesoutijiang',enabled:false});
 const result=await settings.installSoutijiang();
 assert.equal(result.installed,true);
 assert.equal(result.version,SUPPORTED_VERSION);
 assert.equal(result.storeId,STORE_ID);
 assert.equal(result.enabled,false);
 const state=settings.state().soutijiang;
 publicReport(state,'compatible',root);
 assert.equal(state.enabled,false);
 assert.equal(state.checks.length,8);
 assert.ok(state.checks.every(row=>row.ok===true));
 assert.equal(settings.checkSoutijiang().checks,state.checks);
 const manual=settings.checkSoutijiang(true);
 publicReport(manual,'compatible',root);
 assert.notEqual(manual.checks,state.checks);
 assert.equal(settings.state().soutijiang.checks,manual.checks);
 assert.deepEqual(requests,[PUBLIC_PAGE,download]);
});

test('damaged same-version ZIP is rejected before touching installed files or settings',official,async t=>{
 const {root,settings,dir}=fixture(t);
 await settings.installSoutijiang();
 const config=fs.readFileSync(settings.file);
 const marker=path.join(dir,'previous-install.txt');
 fs.writeFileSync(marker,'preserved');
 const archive=settings.zipFactory(fs.readFileSync(zip));
 const worker=archive.getEntries().find(e=>e.entryName.endsWith('static/background/index.js'));
 const changed=Buffer.from(worker.getData());
 changed[12]^=1;
 archive.updateFile(worker.entryName,changed);
 const bytes=archive.toBuffer();
 settings.fetchBytes=async url=>url===PUBLIC_PAGE?Buffer.from(download):bytes;
 const rename=t.mock.method(fs,'renameSync');
 await assert.rejects(settings.installSoutijiang(),/自动答题与截图通道.*不一致.*安装已取消/);
 assert.equal(rename.mock.callCount(),0);
 assert.deepEqual(fs.readdirSync(settings.extensions),['daxuesoutijiang']);
 assert.equal(fs.readFileSync(marker,'utf8'),'preserved');
 assert.deepEqual(fs.readFileSync(settings.file),config);
 publicReport(settings.checkSoutijiang(true),'compatible',root);
});

test('browser adapter observes only verified installations and rejects a later unknown version before attach',official,async t=>{
 const {root,settings,manifest}=fixture(t);
 await settings.installSoutijiang();
 const context=new EventEmitter();
 let opened=0;
 context.pages=()=>{opened++;return [];};
 const session=await attach(context,{root});
 assert.equal(opened,1);
 assert.equal(context.listenerCount('page'),1);
 await session.dispose();
 const original=JSON.parse(fs.readFileSync(manifest,'utf8'));
 fs.writeFileSync(manifest,JSON.stringify({...original,version:'1.99.0'}));
 await assert.rejects(attach(context,{root}),/1\.99\.0.*尚未验证.*兼容性自检/);
 publicReport(settings.state().soutijiang,'unsupported',root);
 assert.equal(opened,1);
 assert.deepEqual(context.eventNames(),[]);
});
