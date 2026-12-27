'use strict';
const fs=require('node:fs'),path=require('node:path');

function recordExit(runtime,code,signal){
 const file=path.join(runtime.home,'startup-state.json');
 if(!fs.existsSync(file))return;
 const state=JSON.parse(fs.readFileSync(file,'utf8'));
 if(state.pid!==runtime.child.pid||state.session!==runtime.session||state.uid!==runtime.uid)return;
 if(['stopped','failed'].includes(state.state))return;
 // Only the child may confirm a clean engine shutdown. An unfinished state
 // after exit is a failure, never a successful stop or a still-listening server.
 Object.assign(state,{state:'failed',error:runtime.forcedStop?'forced_shutdown_timeout':'process_exited_before_final_state',exit_code:code,exit_signal:signal||null,exit_observed_at:new Date().toISOString()});
 const temporary=file+'.parent-writing';
 fs.writeFileSync(temporary,JSON.stringify(state,null,2));fs.renameSync(temporary,file);
}

// Enhanced hosts keep the account lock and the pending snapshot after a
// bounded save fails. Never force-kill a host waiting for a user's decision.
function managedStop(runtime,graceMs,onPending){
 const child=runtime.child;
 return new Promise((resolve,reject)=>{
  let timer,settled=false,choosing=false,buffer='',retries=0;
  const retain=()=>finish(Object.assign(Error('未保存的数据仍由原实例保留。请解除文件占用或腾出空间后再次停止或退出。'),{code:'XBT_SAVE_PENDING'}));
  function finish(error){
   if(settled)return;
   settled=true;clearTimeout(timer);
   child.off('exit',exited);child.stdout.off('data',read);
   child.stdin.off('error',broken);
   error?reject(error):resolve();
  }
  const exited=()=>finish();
  const broken=()=>{if(!settled&&!choosing){clearTimeout(timer);timer=setTimeout(retain,1500);}};
  function send(command){
   clearTimeout(timer);
   timer=setTimeout(retain,graceMs);
   try{child.stdin.write(command+'\n');}catch{broken();}
  }
  async function decide(){
   if(settled||choosing)return;
   choosing=true;clearTimeout(timer);
   let decision;
   try{decision=onPending?await onPending():retries++===0?'retry':'cancel';}catch{}
   if(settled)return;
   choosing=false;
   if(decision==='discard'){runtime.discardConfirmed=true;send('discard');}
   else if(decision==='retry')send('retry');
   else retain();
  }
  function read(chunk){
   buffer+=chunk.toString('utf8');
   let i;
   while((i=buffer.indexOf('\n'))!==-1){
    const line=buffer.slice(0,i).trim();buffer=buffer.slice(i+1);
    if(line==='XBT_SAVE_PENDING')void decide();
   }
   if(buffer.length>128)buffer='';
  }
  child.once('exit',exited);child.stdout.on('data',read);child.stdin.on('error',broken);
  const command=runtime.closeRequested?'retry':'stop-confirm';
  runtime.closeRequested=true;
  send(command);
 });
}

function stopChild(runtime,{graceMs=30000,killMs=5000,onPending}={}){
 if(runtime.exited||runtime.child.exitCode!==null&&runtime.child.exitCode!==undefined)return Promise.resolve();
 if(runtime.enhanced&&runtime.port&&runtime.child.stdout&&runtime.child.stdin?.write)return managedStop(runtime,graceMs,onPending);
 return new Promise((resolve,reject)=>{
  const child=runtime.child;let timer,settled=false;
  function finish(error){if(settled)return;settled=true;clearTimeout(timer);child.off('exit',onExit);child.off('error',onError);error?reject(error):resolve();}
  const onExit=()=>finish(),onError=()=>{if(!child.pid)finish();};
  function force(){runtime.forcedStop=true;try{child.kill();}catch{}if(!settled)timer=setTimeout(()=>finish(Error('星蝉进程尚未退出，请稍后重试停止。')),killMs);}
  child.once('exit',onExit);child.once('error',onError);
  // Uvicorn gets 15 seconds and engine cleanup 10 seconds. Do not terminate
  // the host after only 8 seconds or resolve before its exit event.
  timer=setTimeout(force,graceMs);
  try{child.stdin.end('stop\n');}catch{clearTimeout(timer);force();}
 });
}
// Require a final acknowledgement from the exact child we asked to stop.
function shutdownError(runtime){
 if(!runtime.enhanced||!runtime.port)return null;
 let record;
 try{record=JSON.parse(fs.readFileSync(path.join(runtime.home,'startup-state.json'),'utf8'));}catch{}
 const same=record&&record.pid===runtime.child.pid&&record.session===runtime.session&&record.uid===runtime.uid;
 if(same&&record.state==='stopped'&&record.engine_stopped===true&&record.state_saved===true&&!runtime.forcedStop)return null;
 const message=same&&record.engine_stopped===true&&record.state_saved===false?
  '执行器已停止，但无法确认队列、学习进度或监控设置已保存。重开时可能回到旧状态，请解除文件占用并核对监控开关和断点。':
  '后端已退出，但无法确认执行器已正常停止并保存状态。请在重启前核对文件占用和账号日志。';
 return Object.assign(Error(message),{code:'XBT_SHUTDOWN_UNCONFIRMED'});
}
module.exports={recordExit,stopChild,shutdownError};
