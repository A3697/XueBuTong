'use strict';
// Real browser export through the official open-shadow-root structure; no network.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {readOfficialQr}=require('../src/fusion/soutijiang.cjs');
const runtime=process.env.XBT_RUNTIME_ROOT,qa=process.env.XBT_QA_ROOT;
if(!runtime||!qa)throw Error('Set XBT_RUNTIME_ROOT and XBT_QA_ROOT');
const {chromium}=require(path.join(runtime,'ocs-lab/resources/app/node_modules/playwright-core'));
const report={passed:false,checks:[],errors:[]};
(async()=>{let browser;try{
 browser=await chromium.launch({executablePath:path.join(runtime,'ocs-lab/resources/bin/chrome/chrome/chrome.exe'),headless:true});
 const page=await browser.newPage();page.on('pageerror',e=>report.errors.push(e.message));await page.route('**/*',r=>r.abort());
 await page.setContent('<plasmo-csui></plasmo-csui>');
 await page.evaluate(()=>{
  const root=document.querySelector('plasmo-csui').attachShadow({mode:'open'});
  root.innerHTML='<div class="login-provider-tabs"><button role="tab">微信</button><button role="tab">搜题酱/Wakeup</button></div><div class="login-qrcode-ready"><canvas width="140" height="140"></canvas></div>';
  const ctx=root.querySelector('canvas').getContext('2d');ctx.fillStyle='white';ctx.fillRect(0,0,140,140);ctx.fillStyle='black';
  // A deterministic pixel fixture detects smoothing, clipping and changed bytes.
  for(let y=0;y<140;y++)for(let x=0;x<140;x++)if((x*17+y*13)%7<3)ctx.fillRect(x,y,1,1);
 });
 const qr=await readOfficialQr(page,'app');assert.equal(qr.loginMethod,'official-app-qr');assert.match(qr.message,/【我的】.*【扫一扫】/);
 const verified=await page.evaluate(async url=>{
  const image=new Image();image.src=url;await image.decode();const canvas=document.createElement('canvas');canvas.width=image.width;canvas.height=image.height;const ctx=canvas.getContext('2d');ctx.drawImage(image,0,0);
  const original=document.querySelector('plasmo-csui').shadowRoot.querySelector('canvas').getContext('2d').getImageData(0,0,140,140).data,actual=ctx.getImageData(0,0,image.width,image.height).data;
  let white=true,identical=true;
  for(let y=0;y<image.height;y++)for(let x=0;x<image.width;x++){
   const i=(y*image.width+x)*4;
   if(x<48||y<48||x>=468||y>=468){if(actual[i]!==255||actual[i+1]!==255||actual[i+2]!==255||actual[i+3]!==255)white=false;}
   else{const j=(Math.floor((y-48)/3)*140+Math.floor((x-48)/3))*4;for(let c=0;c<4;c++)if(actual[i+c]!==original[j+c])identical=false;}
  }
  return {width:image.width,height:image.height,white,identical};
 },qr.qrImage);
 assert.deepEqual(verified,{width:516,height:516,white:true,identical:true});assert.deepEqual(report.errors,[]);
 report.checks.push('App QR located inside official shadow root','all original pixels preserved without smoothing','48 px white quiet zone on all four sides','App scanner entry explained');report.passed=true;
}catch(error){report.error=error.stack;process.exitCode=1;}finally{await browser?.close();fs.writeFileSync(path.join(qa,'app-qr-export-result.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));}})();
