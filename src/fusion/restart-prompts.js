(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;root.FusionRestartPrompts=api;})(typeof globalThis==='object'?globalThis:this,function(){
 'use strict';
 function stable(value){return JSON.stringify(value,(_key,v)=>v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);}
 function nativeSnapshot(store){
  const accounts={};
  function visit(item){if(!item)return;if(item.type==='browser'){accounts[item.uid]=stable([item.cachePath,(item.playwrightScripts||[]).map(script=>({...script,configs:Object.fromEntries(Object.entries(script.configs||{}).filter(([key])=>key!=='browserName'))}))]);}else for(const child of Object.values(item.children||{}))visit(child);}
  visit(store?.render?.browser?.root);
  return {accounts,global:stable([store?.render?.setting?.launchOptions?.executablePath,store?.render?.setting?.browser?.enableDialog,store?.render?.setting?.browser?.forceUpdateScript,store?.paths?.extensionsFolder,store?.paths?.userDataDirsFolder,(store?.render?.scripts||[]).filter(s=>!s.fusionOcsManaged).map(s=>[s.id,s.url,s.enable,s.isLocalScript,s.info?.code_url])])};
 }
 function create({targets,flush,restart,open,onError=()=>{},defer=()=>false,delay=400}){
  let pending=[],timer=null,showing=false,disposed=false;
  const key=item=>item.mode+':'+item.uid;
  function schedule(){if(disposed||showing||timer!==null||!pending.some(change=>!defer(change)))return;timer=setTimeout(()=>{timer=null;void drain();},delay);}
  async function drain(){
   if(disposed||showing||!pending.length)return;
   const changes=pending.filter(change=>!defer(change));pending=pending.filter(defer);
   if(!changes.length)return;showing=true;
   try{
    const list=[...new Map((await targets(changes)).map(item=>[key(item),{...item}])).values()],completed=new Set();
    // The drawer may reopen while the runtime status request is in flight.
    if(changes.some(defer)){pending.push(...changes);return;}
    if(!list.length)return;
    await open({title:'配置已保存，需要重启生效',message:'以下运行实例需要重启：'+list.map(x=>x.name+'的'+(x.mode==='browser'?'浏览器':'星蝉')).join('、'),detail:'暂不重启会保留已保存的配置，下次启动时应用。立即重启会中断这些实例并重新登录，任务按各账号的启动设置处理。',buttons:['暂不重启','立即重启'],defaultId:0,cancelId:0,onAction:async index=>{
     if(index!==1)return;
     await flush();
     const failed=[];
     for(const item of list){
      if(completed.has(key(item)))continue;
      // A stopped/replaced instance must never be started by an old dialog.
      const current=(await targets([{uid:item.uid,modes:[item.mode]}])).find(x=>key(x)===key(item));
      if(!current||current.instance!==item.instance)continue;
      try{await restart(item);completed.add(key(item));}catch{failed.push(item.name+'的'+(item.mode==='browser'?'浏览器':'星蝉'));}
     }
     if(failed.length)throw Error(failed.join('、')+'未能重启。配置已保存，请查看账号日志后重试。');
    }});
   }catch(error){onError(error);}finally{showing=false;schedule();}
  }
  return {request(change){if(disposed)return;pending.push(change);clearTimeout(timer);timer=null;schedule();},resume:schedule,dispose(){disposed=true;clearTimeout(timer);pending=[];}};
 }
 let coordinator=null,lastNative=null;
 function accountSettingsOpen(){
  if(window.XingchanOCSFusion?.model.selectedBrowser(window.store))return true;
  // Also wait for the visible drawer/modal to finish its closing transition.
  return [...document.querySelectorAll('#browser-panel .arco-drawer, .arco-modal .profile')].some(node=>node.getClientRects().length&&getComputedStyle(node).visibility!=='hidden');
 }
 function initialize(){
  if(coordinator)return;
  const workspace=window.FusionWorkspace;
  lastNative=nativeSnapshot(window.store);
  coordinator=create({
   defer:change=>change.accountSettings&&accountSettingsOpen(),
   targets:async changes=>{
    const native=workspace.state.native,rows=window.XingchanOCSFusion.model.listBrowsers(window.store),wanted=new Map();
    for(const change of changes)for(const row of rows)if(change.allBrowsers||row.uid===change.uid){const modes=wanted.get(row.uid)||new Set();for(const mode of change.allBrowsers?['browser']:change.modes||[])modes.add(mode);wanted.set(row.uid,modes);}
    const stars=[...wanted].filter(([,m])=>m.has('xingchan')).map(([uid])=>uid),states=stars.length?(await window.xingchanBridge.listStatus({uids:stars})).items:[],result=[];
    for(const row of rows){const modes=wanted.get(row.uid);if(!modes)continue;const process=native.f.from(row.uid),star=states.find(s=>s.uid===row.uid);
     if(modes.has('browser')&&process&&['launched','launching'].includes(process.status)&&!workspace.isStarActive(row.uid))result.push({uid:row.uid,mode:'browser',name:row.name||'未命名账号',instance:process});
     if(modes.has('xingchan')&&star?.mode==='live'&&['starting','logging-in','ready','running','paused'].includes(star.state))result.push({uid:row.uid,mode:'xingchan',name:row.name||'未命名账号',instance:star.pid});
    }return result;
   },
   flush:async()=>{await window.FusionAccountForm?.flush();await workspace.flushCredentials();await window.__fusionSaveStore();},
   restart:item=>item.mode==='browser'?workspace.state.native.B.from(item.uid).relaunch():workspace.restart(item.uid),
   open:options=>window.FusionDialogs.show(options),onError:error=>workspace.notify(error.message,{role:'alert'})
  });
  const observer=new MutationObserver(()=>coordinator.resume());
  observer.observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:['class','style','hidden']});
 }
 // Account save notifications may arrive after closing starts, so retain their
 // origin rather than inferring it from whichever drawer is currently selected.
 function request(change){coordinator?.request({accountSettings:!!change.uid,...change});}
 function nativeSaved(store){
  if(!coordinator)return;const next=nativeSnapshot(store),previous=lastNative;lastNative=next;if(!previous)return;
  if(previous.global!==next.global)request({allBrowsers:true});
  else for(const [uid,value]of Object.entries(next.accounts))if(previous.accounts[uid]!==undefined&&previous.accounts[uid]!==value)request({uid,modes:['browser']});
 }
 async function browsersMatching(match){
  try{
   const workspace=window.FusionWorkspace;
   for(const process of workspace?.state.native?.x||[]){
    if(!['launched','launching'].includes(process.status)||workspace.isStarActive(process.uid))continue;
    const settings=await window.xingchanBridge.getSettings({uid:process.uid});
    if(match(settings))request({uid:process.uid,modes:['browser'],accountSettings:false});
   }
  }catch(error){window.FusionWorkspace?.notify('配置已保存，重启提示读取失败，请手动重启相关账号。',{role:'alert'});}
 }
 function ocsChanged(before,after){
  return browsersMatching(settings=>{
   if(settings.browserScript==='soutijiang'||!after.installed||after.autoInstall===false)return false;
   const selected=state=>settings.ocsEnhancementsEnabled!==false||state.preferences.selected!=='latest'?state.compatible?.sha256:state.latest?.sha256;
   return before.autoInstall===false||!before.installed||selected(before)!==selected(after);
  });
 }
 function extensionInstalled(id){return browsersMatching(settings=>id!=='daxuesoutijiang'||settings.browserScript==='soutijiang');}
 return {create,nativeSnapshot,initialize,request,nativeSaved,ocsChanged,extensionInstalled};
});
