'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {inspectExtension,SUPPORTED_VERSION}=require('../src/fusion/soutijiang-compat.cjs');
const {createManager}=require('../src/fusion/soutijiang.cjs');
const official=process.env.XBT_STJ_OFFICIAL_1176;

function fixture(t){
 const base=path.resolve(process.env.XBT_TEST_TMP||os.tmpdir());
 const root=fs.mkdtempSync(path.join(base,'stj-check-'));
 const dir=path.join(root,'ocs-profile/downloads/extensions/daxuesoutijiang');
 fs.mkdirSync(dir,{recursive:true});
 t.after(()=>{
  assert.equal(path.dirname(fs.realpathSync(root)),fs.realpathSync(base));
  assert.match(path.basename(root),/^stj-check-/);
  fs.rmSync(root,{recursive:true,force:true});
 });
 const manifest=data=>fs.writeFileSync(path.join(dir,'manifest.json'),typeof data==='string'?data:JSON.stringify(data));
 return {root,dir,manifest,inspect:options=>inspectExtension(dir,options)};
}
function failed(result,id){
 assert.equal(result.compatible,false);
 const check=result.checks.find(row=>row.id===id);
 assert.equal(check.ok,false);
 assert.ok(check.message);
 return check;
}
test('missing and malformed metadata are distinct and never echoed',t=>{
 const f=fixture(t);
 assert.equal(f.inspect().status,'missing');assert.equal(f.inspect().installed,false);
 assert.equal(f.inspect().supportedVersion,SUPPORTED_VERSION);
 for(const data of ['{broken','null',[],{version:'untrusted private-value'},' '.repeat(260*1024)]){
  f.manifest(data);
  const result=f.inspect();assert.equal(result.status,'invalid');assert.equal(result.installed,true);
  failed(result,'manifest');
  assert.ok(result.checks.slice(1).every(c=>c.ok===null));
  assert.doesNotMatch(JSON.stringify(result),/private-value|broken/);
 }
});
test('invalid identity stops before any plugin entry or code can run',t=>{
 const f=fixture(t);
 f.manifest({version:SUPPORTED_VERSION,manifest_version:3,key:'forged',background:{service_worker:'../bad.js'}});
 const r=f.inspect();assert.equal(r.status,'incompatible');failed(r,'identity');
 assert.ok(r.checks.slice(2).every(c=>c.ok===null));
 assert.ok(!JSON.stringify(r).includes('bad.js'));
});
test('cached checks are immutable, force reads again, and external repairs invalidate results',t=>{
 const f=fixture(t);f.manifest('null');
 const a=f.inspect();assert.equal(f.inspect(),a);
 assert.throws(()=>{a.compatible=true;},TypeError);
 assert.throws(()=>{a.checks[0].ok=true;},TypeError);
 const b=f.inspect({force:true});assert.notEqual(b,a);
 f.manifest({version:'1.17.6'});
 failed(f.inspect(),'identity');
 fs.unlinkSync(path.join(f.dir,'manifest.json'));
 assert.equal(f.inspect().status,'missing');
});
test('a previously started helper cannot bypass a failed compatibility check',async t=>{
 const f=fixture(t);
 const engine=createManager({root:f.root,controller:{data:{profiles:{A:{}}}}});t.after(()=>engine.dispose());
 let reads=0;
 engine.sessions.set('A',{closed:()=>false,close:async()=>{},user:async()=>{reads++;}});
 f.manifest('malformed');
 await assert.rejects(engine.ensure('A'),{code:'soutijiang_extension_incompatible'});
 await engine.state('A',{refresh:true});
 assert.equal(reads,0);
});
test('official PC package, same-version corruption, repair and unknown version',{skip:!official},async t=>{
 const f=fixture(t);
 const source=path.resolve(official);
 // Only static extension assets enter the isolated fixture. No vendor code runs.
 for(const rel of ['','static/background','tabs','lib']){
  const target=path.join(f.dir,rel);fs.mkdirSync(target,{recursive:true});
  for(const file of fs.readdirSync(path.join(source,rel),{withFileTypes:true})){
   if(file.isFile()&&/(\.(?:html|css|js)$|^manifest\.json$)/.test(file.name)){
    fs.copyFileSync(path.join(source,rel,file.name),path.join(target,file.name));
   }
  }
 }
 let starts=0;
 const manager=createManager({root:f.root,controller:{data:{profiles:{}}},sessionFactory:async()=>{starts++;}});
 t.after(()=>manager.dispose());
 const result=manager.extension();
 assert.equal(result.status,'compatible',result.message);assert.equal(result.compatible,true);
 assert.equal(result.checks.length,8);assert.ok(result.checks.every(c=>c.ok===true));
 assert.equal(f.inspect(),result);
 const recheck=manager.extension({force:true});assert.notEqual(recheck,result);
 assert.equal(recheck.compatible,true);assert.equal(starts,0);
 const m=JSON.parse(fs.readFileSync(path.join(f.dir,'manifest.json'),'utf8'));
 for(const [file,id] of [['static/background/index.js','background'],['options.2a742e8f.js','options'],['tabs/index.c9a1637f.css','options'],['SideBar.d70b0916.js','browser'],['lib/TyprMd5.js','course']]){
  const local=path.join(f.dir,file);
  fs.unlinkSync(local);
  assert.match(failed(manager.extension(),id).message,/缺失/);
  fs.writeFileSync(local,'throw Error("plugin must not run")');
  assert.match(failed(manager.extension(),id).message,/不一致/);
  fs.copyFileSync(path.join(source,file),local);
  assert.equal(manager.extension().compatible,true);
 }
 const worker=path.join(f.dir,'static/background/index.js');
 const corrupt=fs.readFileSync(worker);corrupt[12]^=1;fs.writeFileSync(worker,corrupt);
 failed(manager.extension(),'background');
 await assert.rejects(manager.ensure('A'),{code:'soutijiang_extension_incompatible'});
 fs.copyFileSync(path.join(source,'static/background/index.js'),worker);
 const alternate={...m,version:'1.99.0'};
 f.manifest(alternate);
 const other=f.inspect();assert.equal(other.status,'unsupported');failed(other,'version');
 assert.equal(other.version,'1.99.0');assert.ok(other.checks.slice(3).every(c=>c.ok===null));
 for(const bad of [{key:m.key+'!'}, {manifest_version:2}]){f.manifest({...m,...bad});failed(f.inspect(),'identity');}
 for(const bad of [{options_ui:null},{background:{service_worker:'../other.js'}},
  {permissions:['storage']},{content_scripts:m.content_scripts.filter(s=>!s.js.includes('cx.0d72b60b.js'))}]){
  f.manifest({...m,...bad});failed(f.inspect(),'entries');
 }
 f.manifest(m);assert.equal(f.inspect().compatible,true);
 assert.equal(starts,0);
});
