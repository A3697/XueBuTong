'use strict';
// Exercise the supplied extension and its damaged/unknown counterparts only in an isolated directory.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {inspectExtension,SUPPORTED_VERSION}=require('../src/fusion/soutijiang-compat.cjs');
const {XBT_RUNTIME_ROOT:runtime,XBT_UI_OUT:output,XBT_STJ_OFFICIAL_1176:official}=process.env;
if(!runtime||!output||!official)throw Error('Set XBT_RUNTIME_ROOT, XBT_UI_OUT and XBT_STJ_OFFICIAL_1176');
const {chromium}=require(path.join(runtime,'ocs-lab/resources/app/node_modules/playwright-core'));
const source=path.join(__dirname,'../src/fusion'),errors=[];
async function verify(){
 fs.mkdirSync(output,{recursive:true});
 const tmp=fs.mkdtempSync(path.join(output,'local-check-')),copy=path.join(tmp,'extension');
 let browser;
 try{
  fs.cpSync(official,copy,{recursive:true});
  const manifest=path.join(copy,'manifest.json'),original=fs.readFileSync(manifest);
  const file=path.join(copy,'main.7ee886d8.js'),bytes=fs.readFileSync(file);
  browser=await chromium.launch({executablePath:path.join(runtime,'ocs-lab/resources/bin/chrome/chrome/chrome.exe'),headless:true});
  const page=await browser.newPage({viewport:{width:780,height:700}});
  await page.route('**/*',route=>{errors.push('unexpected network request');return route.abort();});
  page.on('pageerror',e=>errors.push(e.message));
  await page.setContent('<main id="bank" style="width:480px"></main><div id="selector"></div>');
  for(const f of ['ocs-ui/renderer.css','dialogs.css'])await page.addStyleTag({path:path.join(source,f)});
  for(const f of ['dialogs.js','soutijiang-ui.js'])await page.addScriptTag({path:path.join(source,f)});
  let forced=0;
  await page.exposeFunction('inspectLocal',force=>{
   if(force)forced++;
   const {directory,...publicReport}=inspectExtension(copy,{force});return publicReport;
  });
  await page.evaluate(async()=>{
   const bridge={checkSoutijiangCompatibility:()=>inspectLocal(true),
    getSoutijiangState:async()=>{
     const report=await inspectLocal(false);
     return {uid:'mock',selectedId:'example',...report,compatibilityMessage:report.message,compatibilityStatus:report.status,
      accounts:[{id:'example',name:'示例',configured:true,enabled:true}],phase:'idle',loggedIn:false};
    }};
   const config={bridge,uid:'mock',enabled:true};
   window.view=FusionSoutijiangUI.mount(document.querySelector('#bank'),config);
   window.view.setVisible(true);
   window.selector=FusionSoutijiangUI.mountSelector(document.querySelector('#selector'),config);
  });
  const login=page.getByRole('button',{name:'获取登录二维码'}),button=page.getByRole('button',{name:'兼容性自检'});
  await page.getByText('官方扩展 · '+SUPPORTED_VERSION+' · 自检通过').waitFor({timeout:5000});
  const results=[];
  async function check(name,pattern,passes){
   await button.click({timeout:3000});
   await page.getByText('搜题酱兼容性自检',{exact:true}).waitFor({timeout:3000});
   const detail=await page.locator('.fusion-dialog-detail').innerText();
   assert.match(detail,pattern);assert.equal((detail.match(/^[✓✗—]/gm)||[]).length,8);
   assert.equal((detail.match(/^✓/gm)||[]).length,passes);
   assert.equal(detail.includes(copy),false);
   await page.screenshot({path:path.join(output,name+'.png')});
   await page.getByRole('button',{name:'关闭',exact:true}).last().click();
   await page.waitForFunction(()=>!document.querySelector('.fusion-dialog-detail'));
   await page.waitForFunction(()=>!Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='兼容性自检').disabled);
   assert.equal(await login.isEnabled(),passes===8);
   assert.equal(await page.evaluate(()=>view.enabled),true);
   await page.evaluate(()=>window.selector.refresh());
   assert.equal(await page.locator('#selector select').isEnabled(),passes===8);
   results.push({name,passes});
  }
  await check('official',/✓  课程与题目识别/,8);
  fs.writeFileSync(file,Buffer.concat([bytes,Buffer.from('/*changed*/')]));
  await check('damaged',/✗  浏览器作业与换号/,7);
  fs.writeFileSync(file,bytes);
  fs.writeFileSync(manifest,JSON.stringify({...JSON.parse(original),version:'9.9.9'}));
  await check('unknown',/✗  适配版本/,2);
  fs.unlinkSync(manifest);
  await check('missing',/✗  安装清单/,0);
  fs.writeFileSync(manifest,original);
  await check('repaired',/✓  课程与题目识别/,8);
  assert.equal(forced,5);assert.deepEqual(errors,[]);
  await page.evaluate(()=>{window.view.dispose();window.selector.dispose();});
  const report=JSON.stringify({results,forced,errors},null,2);
  fs.writeFileSync(path.join(output,'compat-ui.json'),report);console.log(report);
 }finally{
  if(browser)await browser.close();
  if(path.dirname(tmp)===path.resolve(output))fs.rmSync(tmp,{recursive:true,force:true});
 }
}
verify().catch(e=>{console.error(e);process.exitCode=1;});
