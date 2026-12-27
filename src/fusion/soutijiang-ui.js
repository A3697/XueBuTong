(()=>{
 'use strict';
 const el=(tag,cls,text)=>{const node=document.createElement(tag);node.className=cls||'';if(text!==undefined)node.textContent=text;return node;};
 const channelName=value=>value==='wechat'?'微信':value==='app'?'搜题酱 App':'未知';
 const inForeground=()=>!document.hidden&&window.__fusionWindowVisible!==false;
 const setText=(node,value)=>{if(node.textContent!==value)node.textContent=value;};
 const accountName=(row,index)=>`${index+1}. ${row.remark||row.name||'未登录账号'}`;
 function quotaLabel(row){
  const channels=[row.screenshotExhausted&&'截图搜题',row.solveExhausted&&'自动答题'].filter(Boolean);
  return channels.length?'今日'+channels.join('和')+'额度已耗尽':'';
 }
 function compatibilityLabel(report){
  if(!report)return '正在检查…';
  const prefix=report.version?report.version+' · ':'',status=report.compatibilityStatus||report.status;
  if(status==='missing'||!report.installed&&!status)return '未安装';
  return prefix+(report.compatible?'自检通过':status==='unsupported'?'版本未验证':'自检未通过');
 }
 async function checkCompatibility(bridge,onResult){
  const report=await bridge.checkSoutijiangCompatibility();
  onResult?.(report);
  const detail=[
   '已安装版本 '+(report.version||'未检出')+'　适配版本 '+report.supportedVersion,
   ...report.checks.map(item=>(item.ok===true?'✓  ':item.ok===false?'✗  ':'—  ')+item.label+
    (item.ok===null?'（未执行）':item.ok===false&&item.message?' · '+item.message:'')),
   '仅读取本机扩展文件，不检查登录或额度，也不会发起搜题。'
  ].join('\n');
  await window.FusionDialogs.show({title:'搜题酱兼容性自检',message:report.message,detail,buttons:['关闭']});
  return report;
 }
 function mount(host,{uid,bridge,enabled}){
  let active=true,visible=false,busy=false,state=null,selectedId='',timer,child;const duplicateNotices=new Set();
  const label=el('label','fusion-provider-switch'),toggle=el('input','fusion-answer-switch');toggle.type='checkbox';toggle.setAttribute('role','switch');toggle.setAttribute('aria-label','接管大学搜题酱');toggle.checked=enabled===true;
  label.append(toggle,el('span','','接管大学搜题酱'));label.title='仅控制作为题库使用，不影响脚本选择。额度耗尽或账号异常时使用下一可用账号。登录失效或需要验证时自动关闭该账号的“用于题库”；重新登录后可手动开启。额度耗尽不会关闭开关。';
  const heading=el('div','fusion-souti-heading'),title=el('strong','','搜题酱账号'),list=el('div','fusion-souti-accounts'),status=el('p','xc-poc-note','正在读取登录状态…'),qr=el('img','fusion-soutijiang-qr'),tools=el('div','fusion-provider-actions');
  status.setAttribute('role','status');list.setAttribute('aria-label','搜题酱账号使用顺序');qr.alt='大学搜题酱官方登录二维码';qr.hidden=true;
  title.title='每个学不通账号独立管理。账号、备注、顺序、独立题库和搜题方式开关及登录操作立即保存；接管总开关点击外层“确定”后保存。每份登录凭据由插件与题库共用。';
  function button(text,run,{danger=false}={}){const b=el('button','xc-poc-button'+(danger?' xc-danger-button':''),text);b.type='button';b.onclick=()=>Promise.resolve().then(run).catch(error=>window.FusionDialogs.alert(error.message));return b;}
  const add=button('添加账号',()=>action(()=>bridge.changeSoutijiangAccounts({uid,action:'add'}),true));heading.append(title,add);
  const install=button('安装官方扩展',()=>action(async()=>{await bridge.installSoutijiang();return bridge.getSoutijiangState({uid});}));
  const channelLabel=el('label','fusion-souti-selector-label'),channel=el('select','xc-poc-input');channel.setAttribute('aria-label','搜题酱登录渠道');
  for(const [value,name]of [['wechat','微信登录'],['app','搜题酱 / Wakeup 登录']]){const option=el('option','',name);option.value=value;channel.append(option);}
  channelLabel.append(el('span','','登录渠道'),channel);channelLabel.title='两种渠道使用搜题酱官方登录页面；各渠道账号权益独立。';
  const login=button('获取登录二维码',()=>action(()=>bridge.loginSoutijiang({uid,slotId:selectedId,channel:channel.value})));
  const open=button('打开官方登录窗口',()=>action(()=>bridge.loginSoutijiang({uid,slotId:selectedId,visible:true,channel:channel.value})));
  const refresh=button('检查登录状态',()=>load(true));
  const logout=button('退出此登录',async()=>{if((await window.FusionDialogs.show({title:'退出大学搜题酱',message:'插件与题库将同步退出当前选中的搜题酱登录，不影响学习平台及其他保存的搜题酱账号。此操作立即生效。',buttons:['取消','退出登录'],defaultId:0,cancelId:0})).response===1)await action(()=>bridge.logoutSoutijiang({uid,slotId:selectedId}));},{danger:true});
  const diagnostics=el('div','fusion-souti-heading'),summary=el('span','xc-poc-note');
  const check=button('兼容性自检',async()=>{
   if(busy||!active)return;
   busy=true;clearTimeout(timer);render();
   try{
    await checkCompatibility(bridge,report=>{
     if(!active)return;
     state={...state,installed:report.installed,version:report.version,compatible:report.compatible,
      compatibilityMessage:report.message,compatibilityStatus:report.status};
     render();
    });
   }finally{busy=false;if(active){render();schedule();}}
  });
  diagnostics.append(summary,check);
  tools.append(install,login,open,refresh,logout);host.append(label,diagnostics,heading,list,status,channelLabel,qr,tools);
  const cards=new Map();
  function updateCards(data){
   for(const row of data.accounts||[]){
    const card=cards.get(row.id);if(!card)continue;
    const login=row.attention?(row.attention.state==='pending'?'异常已跳过，等待处理':'已暂时跳过，请重新登录'):row.blocked?'需要处理验证':row.loggedIn?'已登录':row.configured?'已保存登录':'未登录';
    setText(card.detail,(row.name&&row.remark?row.name+' · ':'')+login+(row.id===data.browserAccountId?' · 插件当前登录':''));
    setText(card.usage,`本机今日成功次数：截图搜题 ${row.screenshotUsed||0} 次 · 自动答题 ${row.solveUsed||0} 次`);
    const label=quotaLabel(row);
    setText(card.quota,label?'官方确认：'+label:'官方已用／剩余额度：未提供');
    card.quota.style.fontWeight=label?'600':'';
   }
  }
  // Summary reads must not change the managed login, interrupt a QR flow,
  // or replace the button or switch that currently has keyboard focus.
  async function refreshCards(){
   if(!active||!visible||busy)return;
   const previous=state;
   try{
    if(!inForeground())return;
    const result=await bridge.getSoutijiangState({uid,summaryOnly:true});
    if(active&&visible&&!busy&&state===previous&&result.uid===uid){
     if(result.compatibilityStatus!==state?.compatibilityStatus||result.version!==state?.version||result.compatibilityMessage!==state?.compatibilityMessage){
      Object.assign(state,{version:result.version,compatible:result.compatible,installed:result.installed,
       compatibilityStatus:result.compatibilityStatus,compatibilityMessage:result.compatibilityMessage});
      render();
     }
     updateCards(result);
    }
   }catch{/* Keep the last confirmed state until the next refresh. */}
   finally{if(!busy&&state===previous)schedule();}
  }
  function schedule(){
   clearTimeout(timer);if(!active||!visible||!state)return;
   timer=state.phase==='awaiting-login'?setTimeout(()=>void load(),3000):setTimeout(refreshCards,5000);
  }
  async function action(run,selectResult=false){if(!active||busy)return;busy=true;render();let failure;
   try{let result=await run();if(!active)return;if(result.uid!==uid)throw Error('搜题酱账号不匹配');if(selectResult||!selectedId||!result.accounts?.some(row=>row.id===selectedId))selectedId=result.selectedId;
    // Mutations can return the first account in usage order. Keep the detail
    // controls bound to the card the user is currently managing.
    if(selectedId&&result.selectedId!==selectedId){result=await bridge.getSoutijiangState({uid,slotId:selectedId,refresh:true});if(!active)return;if(result.uid!==uid||result.selectedId!==selectedId)throw Error('搜题酱账号不匹配');}
    state=result;
    if(result.loggedIn&&result.duplicate){const key=[selectedId,result.duplicate.id].sort().join(':');if(!duplicateNotices.has(key)){duplicateNotices.add(key);void window.FusionDialogs.alert('重复登录：此搜题酱账号已保存在“'+result.duplicate.name+'”中。同一官方账号的额度共享，无需重复添加；可移除多余记录。');}}
   }
   catch(error){failure=error;}finally{busy=false;if(active){render();if(failure)status.textContent=failure.message;schedule();}}
   return !failure;
  }
  async function editRemark(row){
   const body=el('div'),input=el('input','xc-poc-input');input.type='text';input.value=row.remark;input.maxLength=80;input.setAttribute('aria-label','账号备注');body.append(input);
   child=window.FusionDialogs.open({title:'修改搜题酱账号备注',content:body,buttons:['取消','保存'],defaultId:1,cancelId:0,onAction:async index=>{if(index===1&&!(await action(()=>bridge.changeSoutijiangAccounts({uid,action:'rename',id:row.id,remark:input.value}))))throw Error('备注未能保存，请检查后重试。');}});await child.result;child=null;
  }
  function move(row,step){const order=state.accounts.map(item=>item.id),index=order.indexOf(row.id),to=index+step;if(to<0||to>=order.length)return;[order[index],order[to]]=[order[to],order[index]];return action(()=>bridge.changeSoutijiangAccounts({uid,action:'reorder',order}));}
  async function remove(row){if((await window.FusionDialogs.show({title:'移除搜题酱账号',message:'从此学不通账号中移除此登录记录。其他搜题酱账号与学习平台登录不受影响。此操作立即生效。',buttons:['取消','移除'],defaultId:0,cancelId:0})).response===1)await action(()=>bridge.changeSoutijiangAccounts({uid,action:'remove',id:row.id}),true);}
  function render(){
   if(!active)return;const data=state||{},ready=data.installed&&data.compatible,rows=data.accounts||[];
   list.replaceChildren();cards.clear();for(const [index,row]of rows.entries()){
    const card=el('article','fusion-souti-account'+(row.id===selectedId?' is-selected':'')),main=el('div','fusion-souti-account-main'),name=el('strong','',accountName(row,index));
    const detail=el('span','fusion-souti-detail'),usage=el('span','fusion-souti-usage'),quota=el('span','fusion-souti-detail');
    usage.title=data.usageNote||'统计本机题库调用，不代表官方扣减次数。';
    cards.set(row.id,{detail,usage,quota});
    if(row.methodRestrictions?.screenshot||row.methodRestrictions?.solve)main.append(el('span','fusion-souti-detail',[(row.methodRestrictions.screenshot?'截图搜题权益受限':''),(row.methodRestrictions.solve?'自动答题权益受限':'')].filter(Boolean).join(' · ')));
    const loginChannel=el('span','fusion-souti-detail','登录渠道：'+channelName(row.loginChannel));
    if(!['wechat','app'].includes(row.loginChannel))loginChannel.title='此登录未记录可确认的渠道；通过上方渠道获取二维码并登录成功后会自动记录。';
    main.append(name,detail,loginChannel,usage,quota);
    const methodControls=el('div','fusion-souti-method-controls');
    methodControls.title='仅控制此搜题酱登录作为题库调用的方式，即时保存，下一次搜题生效。优先截图搜题；关闭或额度、权益受限时使用已开启的自动答题。两项都关闭时跳过此账号。官方插件自己的设置不受影响。';
    for(const [key,title]of [['screenshot','截图搜题'],['solve','自动答题']]){
     const label=el('label','fusion-provider-switch'),input=el('input','fusion-answer-switch');input.type='checkbox';input.setAttribute('role','switch');input.setAttribute('aria-label',title+' '+(row.remark||row.name||'账号'));input.checked=row.methods?.[key]!==false;input.disabled=busy;
     input.onchange=()=>void action(()=>bridge.changeSoutijiangAccounts({uid,action:'set-methods',id:row.id,methods:{screenshot:row.methods?.screenshot!==false,solve:row.methods?.solve!==false,[key]:input.checked}}));
     label.append(input,el('span','',title));methodControls.append(label);
    }
    main.append(methodControls);const controls=el('div','fusion-souti-row-actions');
    const bankLabel=el('label','fusion-provider-switch fusion-souti-account-toggle'),bankToggle=el('input','fusion-answer-switch');bankToggle.type='checkbox';bankToggle.setAttribute('role','switch');bankToggle.setAttribute('aria-label','用于题库 '+(row.remark||row.name||'账号'));bankToggle.checked=row.enabled!==false;bankToggle.disabled=busy;bankLabel.title='仅控制此登录参与题库搜题，即时保存。关闭后仍可在账号设置中选为插件登录，不会退出或删除账号。';bankLabel.append(bankToggle,el('span','','用于题库'));bankToggle.onchange=()=>void action(()=>bridge.changeSoutijiangAccounts({uid,action:'set-enabled',id:row.id,enabled:bankToggle.checked}));controls.append(bankLabel);
    const manage=button(row.id===selectedId?'当前查看':'管理',()=>{selectedId=row.id;void load();});manage.disabled=busy||row.id===selectedId;
    const rename=button('备注',()=>editRemark(row)),up=button('↑',()=>move(row,-1)),down=button('↓',()=>move(row,1)),del=button('移除',()=>remove(row),{danger:true});
    up.setAttribute('aria-label','上移 '+(row.remark||row.name||'账号'));down.setAttribute('aria-label','下移 '+(row.remark||row.name||'账号'));up.disabled=busy||index===0;down.disabled=busy||index===rows.length-1;rename.disabled=del.disabled=busy;controls.append(manage,rename,up,down,del);card.append(main,controls);list.append(card);
   }
   updateCards(data);
   if(state&&!rows.length)list.append(el('p','xc-poc-note',selectedId?'尚未登录搜题酱，完成扫码后账号会显示在此处。':'尚未登录搜题酱，点击“添加账号”后扫码登录。'));
   check.disabled=busy;summary.textContent='官方扩展 · '+compatibilityLabel(state);summary.title=data.compatibilityMessage||'';
   status.textContent=!state?'正在读取登录状态…':!ready?(data.compatibilityMessage||(!data.installed?'请先安装大学搜题酱官方扩展。':'当前扩展版本尚未验证，暂不接管。')):data.message||(data.loggedIn?'当前查看：'+(data.name||'已登录账号'):'选择账号后恢复登录或获取二维码。');
   const image=typeof data.qrDataUrl==='string'&&/^data:image\/png;base64,/.test(data.qrDataUrl)?data.qrDataUrl:'';qr.hidden=!image||data.loggedIn;if(image)qr.src=image;else qr.removeAttribute('src');
   const needsLogin=rows.find(row=>row.id===selectedId)?.attention||data.blocked||Object.values(data.methodRestrictions||{}).some(Boolean);
   channelLabel.hidden=data.loggedIn===true&&!needsLogin;channelLabel.style.display=channelLabel.hidden?'none':'';channel.disabled=busy;
   add.disabled=busy||rows.length>=20;install.hidden=!!data.installed;install.disabled=busy;login.hidden=open.hidden=data.loggedIn===true&&!needsLogin;login.disabled=open.disabled=busy||!ready||!selectedId;refresh.disabled=busy||!ready||!selectedId;logout.hidden=!data.loggedIn;logout.disabled=busy;
  }
  async function load(connect=false){await action(()=>bridge.getSoutijiangState({uid,slotId:selectedId||undefined,refresh:true,connect}));}
  render();return {get enabled(){return toggle.checked;},setVisible(value){visible=value;clearTimeout(timer);if(visible)void load();},dispose(){active=false;clearTimeout(timer);child?.close();}};
 }
 function mountSelector(host,{uid,bridge,onChange=()=>{},isActive=()=>true}={}){
  let alive=true,busy=false,state=null,loading=null,revision=0;
  const select=el('select','xc-poc-input'),status=el('span','fusion-souti-selector-status'),label=el('label','fusion-souti-selector-label');
  select.setAttribute('aria-label','搜题酱插件登录账号');select.disabled=true;status.setAttribute('role','status');
  label.append(el('span','','搜题酱插件登录账号'),select);host.append(label,status);
  host.title='与题库配置共用账号列表及每份登录凭据。手动选择设置插件当前登录；额度耗尽或账号异常后，按列表顺序切换到下一可用登录。异常账号在重新登录成功前不再使用，提醒不阻塞后台任务。题库只使用开启“用于题库”的账号，不影响插件轮换。保存后数秒内同步至已启动浏览器。';
  const active=()=>alive&&isActive();
  function render(){
   if(!active())return;const rows=state?.accounts||[],signature=JSON.stringify(rows.map(row=>row.id));
   if(select.dataset.accounts!==signature){
    select.replaceChildren();const automatic=el('option','',rows.length?'自动选择（沿用题库顺序）':'请先在题库配置中添加并登录账号');automatic.value='';select.append(automatic);
    for(const row of rows){const option=el('option');option.value=row.id;select.append(option);}select.dataset.accounts=signature;
   }
   let current='';
   for(const [index,row]of rows.entries()){
    const option=select.options[index+1],name=accountName(row,index),quota=quotaLabel(row),suffix=quota?' · '+quota:'';
    setText(option,name+(row.name&&row.remark?' · '+row.name:'')+' · 登录渠道：'+channelName(row.loginChannel)+(row.configured?'':'（未登录）')+suffix);
    option.disabled=!row.configured;
    if(row.id===state.browserAccountId&&row.configured)current='插件当前登录：'+name+suffix;
   }
   const value=state?.browserAccountExplicit?state.browserAccountId:'';if(select.value!==value)select.value=value;
   select.disabled=busy||state?.compatible===false||!rows.some(row=>row.configured);
   setText(status,!state?'正在读取登录账号…':state.compatible===false?(state.compatibilityMessage||'请在应用中心运行兼容性自检。'):!rows.length?'请在题库配置中添加搜题酱账号。':!rows.some(row=>row.configured)?'请先在题库配置中扫码登录。':current);
  }
  async function refresh(){if(!active()||busy)return;if(loading)return loading;const currentRevision=revision;loading=(async()=>{try{const result=await bridge.getSoutijiangState({uid,summaryOnly:true});if(!active()||currentRevision!==revision)return;if(result.uid!==uid)throw Error('搜题酱账号不匹配');state=result;render();}catch(error){if(active()&&currentRevision===revision)status.textContent=error.message;}finally{loading=null;}})();return loading;}
  select.onchange=async()=>{if(!active()||busy)return;busy=true;revision++;const id=select.value;let failure;render();status.textContent='正在切换插件登录…';try{const result=await bridge.changeSoutijiangAccounts({uid,action:'select',id});if(!active())return;if(result.uid!==uid||(id?result.browserAccountId!==id:result.browserAccountExplicit))throw Error('搜题酱账号切换未完成');state=result;await onChange(result);}catch(error){failure=error;if(active())void window.FusionDialogs.alert(error.message);}finally{busy=false;if(active()){render();if(failure)status.textContent=failure.message;}}};
  select.onfocus=()=>void refresh();render();void refresh();
  const timer=setInterval(()=>{if(inForeground())void refresh();},5000);
  return {refresh,dispose(){alive=false;clearInterval(timer);host.replaceChildren();}};
 }
 window.FusionSoutijiangUI={mount,mountSelector,checkCompatibility,compatibilityLabel};
})();
