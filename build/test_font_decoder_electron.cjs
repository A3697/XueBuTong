// Runs as the main file of an isolated Electron fixture, never the installed app.
'use strict';
const {app,BrowserWindow}=require('electron'),fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const qa=process.env.XBT_QA_ROOT,source=path.resolve(__dirname,'..');
if(!qa)throw Error('XBT_QA_ROOT required');
app.setPath('userData',path.join(qa,'font-electron-userdata'));app.disableHardwareAcceleration();app.commandLine.appendSwitch('disable-background-networking');app.on('window-all-closed',()=>{});
const result={passed:false,electron:process.versions.electron,checks:[],shown:0,windowsAfter:0,externalRequests:0,fixture:'Synthetic remapped local Windows font and independent generated FRB2 table; no live platform font sample'};
app.on('browser-window-created',(_event,win)=>win.on('show',()=>result.shown++));
require('node:https').get=()=>{result.externalRequests++;throw Error('Offline fixture forbids remote fetch');};
app.whenReady().then(async()=>{
 const service=require('../src/fusion/font-decoder.cjs'),{createGateway}=require('../src/fusion/gateway/index.cjs');
 const fixture=JSON.parse(fs.readFileSync(path.join(qa,'font-fixture.json'),'utf8'));
 const generator=new BrowserWindow({show:false,webPreferences:{nodeIntegration:false,contextIsolation:true,sandbox:true,partition:'font-reference-fixture'}});
 let encodedReference;
 try{
  await generator.loadURL('data:text/html,<title>Offline font fixture</title>');
  const input={font:fs.readFileSync(path.join(qa,'simsun.ttc.reference.ttf')).toString('base64'),text:fixture.expected};
  encodedReference=await generator.webContents.executeJavaScript(`(${async function(input){
   const font=new FontFace('fixture-reference',Uint8Array.from(atob(input.font),c=>c.charCodeAt(0)).buffer);await font.load();document.fonts.add(font);
   const chars=[...new Set(input.text)],grids=[16,24],vectors=[];
   const canvas=document.createElement('canvas');canvas.width=canvas.height=480;const ctx=canvas.getContext('2d',{willReadFrequently:true});
   for(const ch of chars){
    ctx.clearRect(0,0,480,480);ctx.font='360px "fixture-reference"';ctx.textBaseline='alphabetic';ctx.fillStyle='#fff';ctx.fillText(ch,(480-ctx.measureText(ch).width)/2,384);
    const pixels=ctx.getImageData(0,0,480,480).data;
    vectors.push(grids.map(n=>{
     const step=480/n,packed=new Uint8Array(n*n/8);
     for(let y=0;y<n;y++)for(let x=0;x<n;x++){
      let sum=0;for(let py=y*step;py<(y+1)*step;py++)for(let px=x*step;px<(x+1)*step;px++)sum+=pixels[(py*480+px)*4+3];
      if(sum/(step*step)>30)packed[(y*n+x)>>3]|=1<<(7-((y*n+x)&7));
     }return packed;
    }));
   }
   const bytes=new Uint8Array(20+chars.length*4+chars.length*(16*16+24*24)/8),view=new DataView(bytes.buffer);
   bytes.set([70,82,66,50]);[chars.length,30,16,24].forEach((v,i)=>view.setUint32(4+i*4,v,true));chars.forEach((c,i)=>view.setUint32(20+i*4,c.codePointAt(0),true));let off=20+chars.length*4;
   for(let g=0;g<2;g++)for(const row of vectors){bytes.set(row[g],off);off+=row[g].length;}
   document.fonts.delete(font);return btoa(String.fromCharCode(...bytes));
  }.toString()})(${JSON.stringify(input)})`);
 }finally{generator.destroy();}
 const reference=Buffer.from(encodedReference,'base64');fs.writeFileSync(path.join(qa,'font-synthetic-reference.bin'),reference);
 const payload={fontBase64:fs.readFileSync(path.join(qa,'simsun.ttc.fixture.ttf')).toString('base64'),chars:fixture.encoded+' z'};
 const decoded=await service.decodeFont(payload,{reference,BrowserWindow});
 assert.equal([...fixture.encoded].map(c=>decoded.map[c]).join(''),fixture.expected);assert.equal(decoded.map.z,'z');assert.equal(decoded.map[' '],' ');
 result.checks.push('Real FontFace/cmap/Canvas decoding restores all remapped glyphs and preserves unmapped characters');
 await assert.rejects(service.decodeFont(payload,{reference:fs.readFileSync(path.join(qa,'font_ref_cx.bin')),BrowserWindow}),/confidence/);
 result.checks.push('Real font mismatched to official reference is rejected instead of supplying uncertain text');
 const invalid=Buffer.alloc(20);invalid.write('wOFF');await assert.rejects(service.decodeFont({...payload,fontBase64:invalid.toString('base64')},{reference,BrowserWindow}),/format/);
 result.checks.push('Unsupported font encoding closes the window and returns an explicit failure');
 let gatewayCalls=0;const gateway=createGateway({decodeFont:async body=>{gatewayCalls++;return service.decodeFont(body,{reference,BrowserWindow});}});await gateway.listen();
 try{
  const profile=gateway.clientProfiles()[0];
  const python=path.join(process.env.XBT_RUNTIME_ROOT||'D:\\XueBuTong','python3144/python.exe');
  const child=spawn(python,['-I','-S','-B','-X','utf8',path.join(source,'build/test_font_pipeline_runtime.py')],{windowsHide:true,cwd:qa,env:{...process.env,XBT_FONT_BASE:profile.baseUrl,XBT_FONT_TOKEN:profile.apiKey,XBT_SOURCE_ROOT:source},stdio:['ignore','pipe','pipe']});
  let stdout='',stderr='';child.stdout.on('data',b=>stdout+=b);child.stderr.on('data',b=>stderr+=b);const exit=await new Promise(resolve=>child.on('exit',resolve));
  assert.equal(exit,0,stderr);const data=JSON.parse(stdout.trim().split(/\r?\n/).at(-1));assert.equal(data.passed,true);assert.equal(gatewayCalls,1);result.pipeline=data;
  result.checks.push('Python reconstructed encrypted DOM -> authenticated HTTP -> real Electron decoder -> protected parser -> original answer-field builder');
 }finally{await gateway.close();}
 result.windowsAfter=BrowserWindow.getAllWindows().length;assert.equal(result.shown,0);assert.equal(result.windowsAfter,0);assert.equal(result.externalRequests,0);result.passed=true;
}).catch(error=>{result.error=error.stack;}).finally(()=>{fs.writeFileSync(path.join(qa,'font-electron-validation.json'),JSON.stringify(result,null,2));app.exit(result.passed?0:1);});
