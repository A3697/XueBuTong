'use strict';
const fs=require('fs'),path=require('path'),vm=require('vm'),http=require('http'),crypto=require('crypto'),assert=require('assert/strict');
const {createRequire}=require('module');
const root=process.env.XBT_RUNTIME_ROOT;if(!root)throw Error('Set XBT_RUNTIME_ROOT to an installed XueBuTong directory.');
const w=path.resolve(__dirname,'..'),record=fs.mkdtempSync(path.join(process.env.XBT_QA_ROOT||require('os').tmpdir(),'xbt-script-install-'));fs.mkdirSync(path.join(record,'test-temp'));console.log('Test artifacts:',record);
const {chromium}=require(root+'/ocs-lab/resources/app/node_modules/playwright-core');
const worker=path.join(w,'src/ocs-app/lib/src/worker/index.js'),text=fs.readFileSync(worker,'utf8');
const retries=[];
const logger={log:console.log,warn:message=>{
 retries.push(message);console.warn(message);
 fs.appendFileSync(path.join(record,'installer-retries.jsonl'),JSON.stringify({step:results.length+1,message})+'\n');
}};
const box={require:createRequire(worker),console:logger,setTimeout,clearTimeout,URL};vm.createContext(box);
vm.runInContext(text.slice(text.indexOf('async function initScripts('),text.indexOf('\nfunction send('))+';this.install=initScripts;',box);
const local=require(path.join(w,'src/ocs-app/lib/src/local-userscripts.js'));
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
let body=Buffer.concat([fs.readFileSync(w+'/assets/defaults/ocs.user.js'),Buffer.from('\n// prior same-version regression fixture\n')]);
const server=http.createServer((req,res)=>{res.setHeader('Content-Type','application/javascript');res.end(body)});
const results=[];
(async()=>{
 await new Promise(ok=>server.listen(0,'127.0.0.1',ok));const url='http://127.0.0.1:'+server.address().port+'/script.user.js';
 const profile=fs.mkdtempSync(path.join(record,'test-temp/scriptcat-'));
 const ctx=await chromium.launchPersistentContext(profile,{executablePath:root+'/ocs-lab/resources/bin/chrome/chrome/chrome.exe',headless:false,viewport:null,ignoreDefaultArgs:['--disable-extensions','--enable-automation'],args:['--load-extension='+root+'/ocs-profile/downloads/extensions/scriptcat','--no-proxy-server','--no-first-run','--no-default-browser-check']});
 try{
  const chromeId='ndcooeababalnlpkfedmmbbbgkljhpjf',receipt=path.join(profile,'test-receipt.json');
  const isManager=w=>w.url().startsWith('chrome-extension://'+chromeId+'/');
  if(!ctx.serviceWorkers().some(isManager))await ctx.waitForEvent('serviceworker',{predicate:isManager,timeout:15000});
  const config={scriptManagers:[{id:'scriptcat',chromeId}],bundledUpdate:{url,hash:hash(body),receipt,force:true}};
  const version=body.toString().match(/^\/\/\s*@version\s+(\S+)/m)[1];
  const events=[];
  ctx.on('console',msg=>{if(msg.text().startsWith('xbt-install-qa:'))events.push(msg.text().slice('xbt-install-qa:'.length));});
  // Delay only the install UI's own message. Independent probes still get real
  // metadata, reproducing the enabled button with an uninitialized script.
  await ctx.addInitScript(({chromeId,url})=>{
   if(location.href.split('?')[0]!=='chrome-extension://'+chromeId+'/src/install.html')return;
   const send=chrome.runtime.sendMessage.bind(chrome.runtime);
   chrome.runtime.sendMessage=(...args)=>{
    if(args[0]?.action!=='serviceWorker/script/getInstallInfo'||!new Error().stack.includes(location.origin+'/src/'))return send(...args);
    console.log('xbt-install-qa:delayed');
    if(typeof args.at(-1)==='function'){setTimeout(()=>send(...args),1200);return;}
    return new Promise(ok=>setTimeout(ok,1200)).then(()=>send(...args));
   };
   document.addEventListener('click',()=>{
    const ready=document.querySelector('#install-app-container')?.textContent.includes(url);
    console.log('xbt-install-qa:'+(ready?'ready-click':'early-click'));
   },true);
  },{chromeId,url});
  const run=async(name,{click=true,retry=false}={})=>{
   // The newly created profile is empty. The first worker event may precede
   // chrome.storage initialization, so read prior bytes only on updates.
   const before=results.length?await local.installedBundledDigest(ctx,chromeId):null;
   retries.length=events.length=0;
   const began=Date.now(),warnings=await box.install([url],ctx,config,{timeoutMs:40000,itemTimeoutMs:18000});
   const stored=await local.installedBundledDigest(ctx,chromeId);
   const receiptHash=fs.existsSync(receipt)?JSON.parse(fs.readFileSync(receipt,'utf8')).sha256:null;
   const timing=click?events.includes('delayed')&&events.filter(e=>e==='ready-click').length===1&&!events.includes('early-click'):events.length===0;
   const recovered=retry?retries.length===1&&retries[0].includes('暂时不可用'):retries.length===0;
   const row={name,version,milliseconds:Date.now()-began,warnings,retries:[...retries],events:[...events],before:before?.sha256||null,hash:stored?.sha256,enabled:stored?.status===1,receiptHash,expected:config.bundledUpdate.hash,
    pass:timing&&recovered&&!warnings.length&&stored?.status===1&&stored.sha256===config.bundledUpdate.hash&&stored.sha256===receiptHash&&(click?before?.sha256!==stored.sha256:before?.sha256===stored.sha256)};
   results.push(row);console.log(JSON.stringify(row));assert(row.pass);
  };
  await run('fresh profile, real ScriptCat');
  // Upstream version is deliberately unchanged; a stale success receipt must
  // not cause the actual old manager content to be trusted.
  body=fs.readFileSync(w+'/assets/defaults/ocs.user.js');config.bundledUpdate.hash=hash(body);config.bundledUpdate.force=false;
  fs.writeFileSync(receipt,JSON.stringify({schema:1,sha256:hash(body)}));
  await run('same '+version+' version, stale receipt, new fusion bytes');
  const pages=ctx.pages().length;await run('already installed content verified without installer tab',{click:false});assert.equal(ctx.pages().length,pages);
  // A transient manager error is shown only for the first fresh install page.
  // No storage or installation responses are fabricated; the retry installs
  // and verifies real bytes through ScriptCat.
  body=Buffer.from(body.toString()+'\n// installer retry regression fixture\n');config.bundledUpdate.hash=hash(body);
  let first=true;ctx.on('page',async p=>{
   if(!first)return;
   await p.waitForURL('chrome-extension://'+chromeId+'/**',{timeout:4000}).catch(()=>{});
   if(!first||!p.url().includes('/install.html'))return;first=false;
   await p.waitForSelector('#install-app-container',{timeout:4000}).catch(()=>{});
   await p.evaluate(()=>{const n=document.createElement('div');n.className='arco-alert-error';n.textContent='安装失败：暂时不可用（回归测试）';document.body.append(n)}).catch(()=>{});
  });
  await run('transient manager error, one bounded retry, actual content verified',{retry:true});
  body=Buffer.from(body.toString()+'// hash mismatch fixture\n');config.bundledUpdate.hash='f'.repeat(64);config.force_update_script=true;
  retries.length=events.length=0;
  const saved=fs.readFileSync(receipt,'utf8'),warnings=await box.install([url],ctx,config,{timeoutMs:18000,itemTimeoutMs:7500,pollMs:100});
  const actual=await local.installedBundledDigest(ctx,chromeId);
  const row={name:'mismatched installed content never writes success receipt',warnings,retries,events,hash:actual?.sha256,
   pass:warnings.length>0&&retries.length===1&&!events.includes('early-click')&&actual?.sha256===hash(body)&&fs.readFileSync(receipt,'utf8')===saved};
  results.push(row);console.log(JSON.stringify(row));assert(row.pass);
 }finally{await ctx.close();server.close();fs.writeFileSync(path.join(record,'real-installer-results.json'),JSON.stringify(results,null,2));}
})().catch(e=>{console.error(e.stack);server.close();process.exitCode=1});
