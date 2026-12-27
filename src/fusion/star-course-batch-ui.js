(()=>{
 'use strict';
 let current=null;
 const el=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e;};
 const errorText=error=>{
  const message=String(error?.message||'').replace(/^Error invoking remote method ['"][^'"]+['"]:\s*/i,'').replace(/^Error:\s*/i,'');
  return /[\u3400-\u9fff]/.test(message)?message:'操作未完成，请检查账号状态后重试。';
 };
 const outcome={started:'已开始刷课。',running:'原任务正在运行。',queued:'原任务继续运行，本轮结束后自动接续新增课程。',stopping:'任务正在停止。',paused:'任务已暂停。',idle:'当前未运行。',unknown:'未能确认运行状态。',finished:'新增课程已无待执行任务。',none:'本次未启动新任务。'};
 const workspace=()=>window.FusionWorkspace;
 function open(){
  if(current){current.panel.focus();return;}
  const previous=document.activeElement,ws=workspace(),bridge=ws.state.bridge;
  const accounts=window.XingchanOCSFusion.model.listBrowsers(window.store);
  const selected=new Set(),picked=new Set();
  let session=null,step='accounts',busy=false,closing=false,common=[];
  const overlay=el('div','fusion-dialog-overlay'),panel=el('section','fusion-dialog fusion-course-batch');
  panel.tabIndex=-1;panel.setAttribute('role','dialog');panel.setAttribute('aria-modal','true');panel.setAttribute('aria-label','星蝉批量添加课程');
  const heading=el('h2','','星蝉批量添加课程'),body=el('div','fusion-dialog-body');
  const note=el('p','fusion-dialog-detail','选择学习通账号后扫描共有课程。此步骤只读取课程名称，确认添加后才核对进度并开始刷课。');
  const tools=el('div','fusion-batch-tools'),selectAll=el('button','fusion-more-button','全选'),count=el('span'),list=el('div','fusion-batch-list');
  const status=el('p','fusion-batch-status');status.setAttribute('role','status');status.setAttribute('aria-live','polite');
  const footer=el('footer','fusion-dialog-footer'),cancel=el('button','fusion-dialog-button fusion-batch-cancel','取消'),back=el('button','fusion-dialog-button','上一步'),next=el('button','fusion-dialog-button','扫描共有课程');
  back.hidden=true;
  const checkboxes=[],eligible=[];
  function update(){
   count.textContent=step==='accounts'?`已选 ${selected.size} / ${eligible.length} 个账号`:`已选 ${picked.size} / ${common.length} 门课程`;
   next.disabled=busy||closing||(step==='accounts'?!selected.size:step==='courses'?!picked.size:false);
   back.disabled=busy||closing;selectAll.disabled=busy||closing;
   for(const {input,allowed}of checkboxes)input.disabled=busy||closing||!allowed;
  }
  function focusContent(){(checkboxes.find(c=>c.input.isConnected&&!c.input.disabled)?.input||next).focus();}
  function choice(text,value,set,allowed=true,detail=''){
   const label=el('label','fusion-batch-choice'),input=el('input');input.type='checkbox';input.checked=set.has(value);input.setAttribute('aria-label',text);input.disabled=!allowed;
   const textBox=el('span');textBox.append(el('span','',text));if(detail)textBox.append(el('small','',detail));
   input.onchange=()=>{input.checked?set.add(value):set.delete(value);update();};
   label.append(input,textBox);list.append(label);checkboxes.push({input,allowed,value});
  }
  function showAccounts(){
   step='accounts';common=[];picked.clear();eligible.length=0;checkboxes.length=0;list.replaceChildren();
   note.textContent='选择学习通账号后扫描共有课程。此步骤只读取课程名称，确认添加后才核对进度并开始刷课。';
   for(const account of accounts){
    const native=ws.state.native.f.from(account.uid),browser=native&&native.status!=='closed'&&!ws.isStarActive(account.uid);
    const allowed=ws.canStartStar(account.uid)&&!browser;
    if(allowed)eligible.push(account.uid);else selected.delete(account.uid);
    choice(account.name,account.uid,selected,allowed,browser?'浏览器正在运行，请先停止浏览器':!allowed?'请先补全学习通登录配置':'');
   }
   if(!accounts.length)list.append(el('p','','暂无账号，请先添加学习通账号。'));
   tools.hidden=false;back.hidden=true;next.hidden=false;next.textContent='扫描共有课程';cancel.textContent='取消';status.textContent='';update();
  }
  function showCourses(){
   step='courses';checkboxes.length=0;list.replaceChildren();picked.clear();
   note.textContent=`已找到 ${selected.size} 个账号共有的 ${common.length} 门课程。确认后逐账号剔除已完成课程，将剩余课程按“任务点”加入队列，并按各账号原设置开始刷课。运行中的任务不会中断，本轮结束后自动接续新增课程。已暂停或正在停止的任务保持原状。同一账号的同名课程会分别核对。`;
   for(const name of common)choice(name,name,picked);
   if(!common.length)list.append(el('p','','这些账号没有名称相同的课程，可返回调整账号选择。'));
   back.hidden=false;next.textContent='添加并开始刷课';status.textContent='';update();
  }
  async function close(){
   if(closing)return;closing=true;cancel.disabled=true;update();status.textContent='正在结束批量操作…';
   try{if(session)await bridge.closeStarCourseBatch({id:session.id});}
   catch(error){closing=false;cancel.disabled=false;status.textContent=errorText(error);update();return;}
   overlay.remove();current=null;if(previous?.isConnected)previous.focus();
  }
  cancel.onclick=close;
  back.onclick=async()=>{busy=true;update();try{if(session)await bridge.closeStarCourseBatch({id:session.id});session=null;showAccounts();}catch(error){status.textContent=errorText(error);}finally{busy=false;update();focusContent();}};
  selectAll.onclick=()=>{
   const set=step==='accounts'?selected:picked,values=step==='accounts'?eligible:common,all=values.every(v=>set.has(v));
   for(const value of values)all?set.delete(value):set.add(value);
   for(const {input,value}of checkboxes)input.checked=set.has(value);update();
  };
  next.onclick=async()=>{
   if(busy||closing)return;
   if(step==='results'){await close();return;}
   busy=true;update();
   try{
    if(step==='accounts'){
     await window.FusionAccountForm?.flush();await ws.flushCredentials();if(closing)return;
     if(session)await bridge.closeStarCourseBatch({id:session.id});
     session=await bridge.beginStarCourseBatch({uids:[...selected]});
     if(closing){await bridge.closeStarCourseBatch({id:session.id});return;}
     const failures=[];let index=0;
     for(const uid of selected){
      if(closing)return;
      const account=accounts.find(a=>a.uid===uid);status.textContent=`正在扫描 ${++index}/${selected.size}：${account.name}`;
      try{const result=await bridge.scanStarCourseBatch({id:session.id,uid});if(result.common)common=result.common;}
      catch(error){failures.push(`${account.name}：${errorText(error)}`);}
     }
     if(closing)return;
     if(failures.length){status.textContent='以下账号扫描失败，请重试或调整选择：\n'+failures.join('\n');return;}
     showCourses();
    }else{
     const names=[...picked];step='results';tools.hidden=true;back.hidden=true;list.replaceChildren();cancel.textContent='停止后续账号';
     note.textContent='正在核对各账号的所选课程并加入队列。已完成的课程跳过；进度未确认或添加失败的课程会在结果中列出。';
     let index=0;
     for(const uid of selected){
      if(closing)return;
      const account=accounts.find(a=>a.uid===uid),row=el('p','fusion-batch-result');list.append(row);
      status.textContent=`正在处理 ${++index}/${selected.size}：${account.name}`;
      try{
       const r=await bridge.applyStarCourseBatch({id:session.id,uid,names});
       row.textContent=`${account.name}：新增 ${r.added} 门，跳过已完成 ${r.completed} 门，已在队列 ${r.existing} 门。${outcome[r.runStatus]||(r.started?outcome.started:outcome.none)}`;
       if(r.unknown.length)row.append(el('span','fusion-batch-issue','\n进度未确认，未添加：'+r.unknown.join('、')));
       if(r.failed.length)row.append(el('span','fusion-batch-issue','\n添加失败：'+r.failed.join('、')));
       if(r.uncertain?.length)row.append(el('span','fusion-batch-issue','\n添加结果未确认：'+r.uncertain.join('、')));
       if(r.issue)row.append(el('span','fusion-batch-issue','\n'+r.issue));
       if(r.issue||r.runStatus==='queued'||r.failed.length||r.uncertain?.length){
        const openPanel=el('button','fusion-more-button','打开控制面板');
        openPanel.setAttribute('aria-label',account.name+' · 打开控制面板');
        openPanel.onclick=async()=>{
         openPanel.disabled=true;
         try{await bridge.openHtml({uid});}catch(error){status.textContent=account.name+'：'+errorText(error);}
         finally{openPanel.disabled=false;}
        };
        row.append(el('br'),openPanel);
       }
      }catch(error){row.textContent=account.name+'：'+errorText(error);row.classList.add('fusion-batch-issue');}
     }
     if(closing)return;
     await bridge.closeStarCourseBatch({id:session.id});session=null;
     note.textContent='批量操作结束。未完成的操作可重新打开本窗口重试；已有队列会自动去重。';status.textContent='';cancel.hidden=true;next.textContent='完成';
    }
   }catch(error){if(!closing)status.textContent=errorText(error);}
   finally{busy=false;if(!closing){update();if(!panel.contains(document.activeElement)||document.activeElement.hidden)focusContent();}}
  };
  overlay.addEventListener('keydown',event=>{
   if(event.key==='Escape'){event.preventDefault();event.stopPropagation();void close();}
   else if(event.key==='Tab'){
    const nodes=[...panel.querySelectorAll('button,input,[tabindex="0"]')].filter(e=>!e.disabled&&!e.hidden&&e.getClientRects().length);
    const first=nodes[0],last=nodes.at(-1);
    if(event.shiftKey&&document.activeElement===first){event.preventDefault();last?.focus();}
    else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first?.focus();}
   }
  });
  tools.append(selectAll,count);body.append(note,tools,list,status);footer.append(cancel,back,next);panel.append(heading,body,footer);overlay.append(panel);document.body.append(overlay);
  current={panel};showAccounts();(checkboxes.find(c=>c.allowed)?.input||cancel).focus();
 }
 window.FusionStarCourseBatch={open};
})();
