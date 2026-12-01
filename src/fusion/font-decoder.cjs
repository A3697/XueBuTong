'use strict';
// Display-font recognition stays on this computer. Only the public, fixed OCS
// reference table is downloaded; no font, question, cookie or answer is sent.
const fs=require('node:fs'),path=require('node:path'),https=require('node:https'),crypto=require('node:crypto');
const URL='https://cdn.ocsjs.com/resources/font/font_ref_cx.bin';
const MAX_FONT=4*1024*1024,MAX_TABLE=4*1024*1024;
let referenceJob, active=0;
const waiting=[], jobs=new Map(), results=new Map();
function acquire(){
 if(active<2){active++;return Promise.resolve();}
 if(waiting.length>=4)return Promise.reject(Error('font_decoder_busy'));
 return new Promise((resolve,reject)=>{
  const entry={resolve:()=>{clearTimeout(entry.timer);active++;resolve();}};
  entry.timer=setTimeout(()=>{const index=waiting.indexOf(entry);if(index>=0)waiting.splice(index,1);reject(Error('font_decoder_busy'));},20000);
  waiting.push(entry);
 });
}
function release(){active--;waiting.shift()?.resolve();}
function validateReference(bytes){
 if(!Buffer.isBuffer(bytes)||bytes.length<20||bytes.length>MAX_TABLE||bytes.toString('ascii',0,4)!=='FRB2')throw Error('font_reference_invalid');
 const count=bytes.readUInt32LE(4),threshold=bytes.readUInt32LE(8),gc=bytes.readUInt32LE(12),gf=bytes.readUInt32LE(16);
 if(count<2||count>100000||threshold>255||![8,12,16,24].includes(gc)||![16,24,32,40,48].includes(gf)||gf<gc||480%gc||480%gf||gc*gc%8||gf*gf%8||bytes.length!==20+count*4+count*(gc*gc+gf*gf)/8)throw Error('font_reference_invalid');
 for(let i=0;i<count;i++){const cp=bytes.readUInt32LE(20+i*4);if(cp>0x10ffff||cp>=0xd800&&cp<=0xdfff)throw Error('font_reference_invalid');}
 return bytes;
}
function validatePayload(value){
 if(!value||typeof value.fontBase64!=='string'||value.fontBase64.length>Math.ceil(MAX_FONT/3)*4||!/^[A-Za-z0-9+/]+={0,2}$/.test(value.fontBase64)||typeof value.chars!=='string'||[...value.chars].length>1500)throw Error('font_request_invalid');
 const font=Buffer.from(value.fontBase64,'base64');
 if(font.length<12||font.length>MAX_FONT||font.toString('base64')!==value.fontBase64)throw Error('font_request_invalid');
 return {fontBase64:value.fontBase64,chars:[...new Set(value.chars)].join('')};
}
function downloadReference(){
 return new Promise((resolve,reject)=>{
  const req=https.get(URL,res=>{
   if(res.statusCode!==200){res.resume();reject(Error('font_reference_unavailable'));return;}
   const parts=[];let size=0;
   res.on('data',part=>{size+=part.length;if(size>MAX_TABLE){res.destroy(Error('font_reference_large'));return;}parts.push(part);});
   res.on('end',()=>{try{resolve(validateReference(Buffer.concat(parts)));}catch(e){reject(e);}});res.on('error',reject);
  });
  const timer=setTimeout(()=>req.destroy(Error('font_reference_timeout')),20000);
  req.once('close',()=>clearTimeout(timer));req.on('error',reject);
 });
}
async function loadReference({cacheFile=path.join(__dirname,'../bridge-data/font-reference-cx.bin'),fetchReference=downloadReference}={}){
 let cached;
 try{const stat=fs.statSync(cacheFile);if(stat.size>MAX_TABLE)throw Error('font_reference_large');cached=validateReference(fs.readFileSync(cacheFile));if(Date.now()-stat.mtimeMs<7*86400000)return cached;}catch{}
 try{
  const bytes=validateReference(await fetchReference());
  const temporary=cacheFile+'.'+crypto.randomUUID()+'.tmp';
  try{fs.mkdirSync(path.dirname(cacheFile),{recursive:true});fs.writeFileSync(temporary,bytes);fs.renameSync(temporary,cacheFile);}catch{}finally{try{fs.unlinkSync(temporary);}catch{}}
  return bytes;
 }catch(error){if(cached)return cached;throw error;}
}
async function render(payload,reference,{BrowserWindow,timeoutMs=40000}={}){
 BrowserWindow??=require('electron').BrowserWindow;
 const win=new BrowserWindow({show:false,width:64,height:64,skipTaskbar:true,webPreferences:{nodeIntegration:false,contextIsolation:true,sandbox:true,backgroundThrottling:false,partition:'xbt-font-'+crypto.randomUUID()}});
 const contents=win.webContents;let timer;
 try{
  contents.session.setPermissionRequestHandler((_a,_b,callback)=>callback(false));
  contents.session.webRequest.onBeforeRequest((details,callback)=>callback({cancel:!details.url.startsWith('data:text/html,')}));
  contents.setWindowOpenHandler(()=>({action:'deny'}));contents.on('will-navigate',event=>event.preventDefault());
  return await Promise.race([
   (async()=>{
    await win.loadURL('data:text/html,'+encodeURIComponent('<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-eval\'; font-src data: blob:"><title>本地题目字体识别</title>'));
    await contents.executeJavaScript(fs.readFileSync(path.join(__dirname,'font-decoder-renderer.js'),'utf8'));
    return contents.executeJavaScript('globalThis.xbtDecodeFont('+JSON.stringify({...payload,referenceBase64:reference.toString('base64')})+')');
   })(),
   new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('font_decode_timeout')),timeoutMs);})
  ]);
 }finally{clearTimeout(timer);if(!win.isDestroyed())win.destroy();}
}
async function decodeFont(value,options={}){
 const payload=validatePayload(value);
 const key=crypto.createHash('sha256').update(payload.fontBase64).update('\0').update(payload.chars).digest('hex');
 const cacheable=!options.reference&&!options.BrowserWindow;
 if(cacheable&&results.has(key))return results.get(key);
 if(cacheable&&jobs.has(key))return jobs.get(key);
 const deadline=Date.now()+60000;
 const job=(async()=>{
  await acquire();
  try{
   const reference=options.reference?validateReference(options.reference):await(referenceJob??=loadReference(options).catch(error=>{referenceJob=null;throw error;}));
   const timeoutMs=Math.min(options.timeoutMs??35000,deadline-Date.now());
   if(timeoutMs<1)throw Error('font_decode_timeout');
   const result=await render(payload,reference,{...options,timeoutMs});
   if(result?.verified!==true||!result.map||[...payload.chars].some(c=>typeof result.map[c]!=='string'||[...result.map[c]].length!==1))throw Error('font_result_invalid');
   if(cacheable){results.set(key,result);if(results.size>8)results.delete(results.keys().next().value);}
   return result;
  }finally{release();}
 })();
 if(cacheable)jobs.set(key,job);
 try{return await job;}finally{if(cacheable)jobs.delete(key);}
}
module.exports={decodeFont,validatePayload,validateReference,loadReference,render,REFERENCE_URL:URL};
