'use strict';
const path=require('node:path');
const {spawn}=require('node:child_process');

async function attachWindowGuard(context,{executablePath,toolRoot=path.resolve(__dirname,'../../../../../tools'),isCancelled=()=>false}){
 if(process.platform!=='win32')throw Error('浏览器后台窗口管理仅支持 Windows。');
 const browser=context.browser();
 let contextClosed=false;
 const closing=()=>contextClosed=true;
 const cancelled=()=>contextClosed||isCancelled()||browser?.isConnected?.()===false;
 context.once('close',closing);
 try{
  if(cancelled())throw Error('浏览器启动已取消。');
  const session=await browser.newBrowserCDPSession();
  let pid;
  try{const data=await session.send('SystemInfo.getProcessInfo');pid=data.processInfo.find(item=>item.type==='browser')?.id;}finally{await session.detach();}
  if(!Number.isSafeInteger(pid)||pid<1)throw Error('无法确认浏览器进程，未启用后台窗口管理。');
  const deadline=Date.now()+8000;
  for(let attempt=1;;attempt++){
   if(cancelled())throw Error('浏览器启动已取消。');
   const remaining=deadline-Date.now();
   if(remaining<=0)throw Error('浏览器后台窗口管理启动超时。');
   try{return await startGuard(context,{pid,executablePath,toolRoot,cancelled,attempt,remaining});}
   catch(error){
    // Native exit 6 means the initial frame/group check failed. Its cleanup must finish before retrying.
    if(attempt!==1||error.guardExitCode!==6||!error.retryable||cancelled()||deadline-Date.now()<=150)throw error;
    console.warn('[浏览器启动] 窗口保护首次校验失败（退出码 6），将在同一浏览器重试一次。');
    await new Promise(resolve=>setTimeout(resolve,150));
   }
  }
 }finally{context.off('close',closing);}
}

async function startGuard(context,{pid,executablePath,toolRoot,cancelled,attempt,remaining}){
 const child=spawn(path.join(toolRoot,'browser-window-guard.exe'),[String(pid),path.resolve(executablePath)],{windowsHide:true,stdio:['pipe','pipe','pipe']});
 child.stderr.resume();
 let ready=false,closed=false,disposed=false,buffer='',refreshTimer,showSequence=0;const showRequests=new Map();
 const rejectShows=()=>{for(const item of showRequests.values()){clearTimeout(item.timer);item.reject(Error('浏览器窗口已关闭'));}showRequests.clear();};
 let resolveReady,rejectReady;
 const whenReady=new Promise((resolve,reject)=>{resolveReady=resolve;rejectReady=reject;});
 const timer=setTimeout(()=>rejectReady(Error('浏览器后台窗口管理启动超时。')),remaining);
 const failure=(code,signal)=>{
  const error=Error('无法保护浏览器后台任务（第 '+attempt+' 次，退出码 '+(code??signal??'未知')+'），请检查内置浏览器及窗口管理组件。');
  error.guardExitCode=code;
  error.retryable=code===6&&!ready&&!disposed;
  return error;
 };
 function handleMessage(data){
  if(data?.showRequest){
   const item=showRequests.get(data.showRequest);
   if(item){clearTimeout(item.timer);showRequests.delete(data.showRequest);data.shown?item.resolve():item.reject(Error('浏览器窗口暂时无法恢复，请重试'));}
  }
  if(!data?.ready)return;
  if(data.version!==4||!Number.isSafeInteger(data.windows)||data.windows<1||data.groupedWindows!==data.windows){
   rejectReady(Error('浏览器窗口管理组件版本不匹配，请修复安装。'));return;
  }
  ready=true;
  if(!closed&&!disposed)resolveReady();
 }
 child.stdout.on('data',chunk=>{
  buffer+=chunk.toString('utf8');let end;
  while((end=buffer.indexOf('\n'))>=0){
   const line=buffer.slice(0,end);buffer=buffer.slice(end+1);
   try{handleMessage(JSON.parse(line));}catch{}
  }
 });
 child.once('error',error=>{if(!child.pid)closed=true;rejectReady(Error('无法启动浏览器窗口管理组件（'+(error.code||'未知')+'）。'));});
 // "exit" can precede the final stdout chunk. Drain it before deciding whether startup can be retried.
 child.once('exit',()=>{closed=true;rejectShows();clearInterval(refreshTimer);});
 child.once('close',(code,signal)=>{
  closed=true;rejectShows();clearTimeout(timer);clearInterval(refreshTimer);
  context.off('close',onClose);
  rejectReady(failure(code,signal));
 });
 child.stdin.on('error',()=>{});
 const command=value=>{if(!closed&&!disposed&&!child.stdin.destroyed)child.stdin.write(value+'\n');};
 const guard={pid,show(){if(closed||disposed)return Promise.reject(Error('浏览器窗口管理已关闭'));const id=++showSequence;return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{showRequests.delete(id);reject(Error('恢复浏览器窗口超时，请重试'));},5000);showRequests.set(id,{resolve,reject,timer});command('show\t'+id);});},hide(){command('hide');},setIdentity(name){command('name\t'+(typeof name==='string'?name.replace(/[\u0000-\u001f\u007f]/g,'').trim().slice(0,120):''));},async dispose(){
  context.off('close',onClose);
  clearInterval(refreshTimer);if(disposed||closed)return;disposed=true;rejectShows();
  await new Promise(resolve=>{const timeout=setTimeout(resolve,4000);child.once('exit',()=>{clearTimeout(timeout);resolve();});child.stdin.end('stop\n');});
 }};
 function onClose(){
  rejectReady(Error('浏览器启动已取消。'));
  guard.dispose().catch(()=>{});
 }
 context.once('close',onClose);
 try{
  await whenReady;
  if(cancelled()||disposed)throw Error('浏览器启动已取消。');
  if(closed)throw failure(child.exitCode,child.signalCode);
  refreshTimer=setInterval(()=>command('refresh'),1000);refreshTimer.unref?.();
  return guard;
 }catch(error){await guard.dispose();throw error;}
 finally{clearTimeout(timer);}
}
module.exports={attachWindowGuard};

