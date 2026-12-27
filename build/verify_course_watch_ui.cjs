'use strict';
const fs = require('node:fs'), path = require('node:path'), http = require('node:http'), assert = require('node:assert/strict');
const source = path.resolve(__dirname, '..'), record = process.env.XBT_QA_ROOT, runtime = process.env.XBT_RUNTIME_ROOT;
if (!record || !runtime) throw Error('Set XBT_QA_ROOT and XBT_RUNTIME_ROOT');
const { chromium } = require(path.join(runtime, 'ocs-lab/resources/app/node_modules/playwright-core'));
const appSource=fs.readFileSync(path.join(source,'src/star-panel/app.js'),'utf8').replace(/\r\n/g,'\n');
const watchStart=appSource.indexOf('let courseWatchRevision='),eventStart=appSource.indexOf('function onEvent(type, data) {');
const eventEnd=appSource.indexOf('\n}\n',eventStart)+3;
assert(watchStart>=0&&eventStart>watchStart&&eventEnd>eventStart);
const watchHandlers=appSource.slice(watchStart,eventStart)+appSource.slice(eventStart,eventEnd);
const runHandlers=['setStatus','renderStatus','renderRunState','acceptRunState','clearProgressChecks','courseIdentity','queueIdentity','chapterLabel','reloadLocked','headerTask','renderRun'].map(name=>{
  const declaration=appSource.indexOf('function '+name+'(');
  const start=declaration>=0?declaration:appSource.indexOf('const '+name+'=');
  const newline=declaration>=0?'\n}\n':'\n';
  const end=appSource.indexOf(newline,start);
  assert(start>=0&&end>start,'Missing run-state dependency: '+name);
  return appSource.slice(start,end+newline.length);
}).join('\n');
const courses = [{ course_id:'11', clazz_id:'12', name:'合成课程甲' },
  { course_id:'21', clazz_id:'22', name:'合成黑名单课程' },
  { course_id:'31', clazz_id:'32', name:'名字很长的合成课程：用于检查窄窗口中的课程标题、开关和按钮是否完整显示' },
  ...Array.from({length:15},(_,i)=>({course_id:String(100+i),clazz_id:'999',name:'课程 '+(i+1)}))];
let saved = {config:{enabled:false,interval_seconds:300,courses:[]},state:{status:'disabled',suspended:false}};
let writes = [], reads = 0, failNext = false, delay = 0, readDelay = 0, responseDelay = 0;
const result = {checks:[],errors:[],screenshots:[]};
const server = http.createServer(async(req,res)=>{
  const u = new URL(req.url,'http://localhost');
  if (u.pathname.startsWith('/api/')) {
    res.setHeader('Content-Type','application/json; charset=utf-8');
    if(req.method==='GET'){
      reads++;const snapshot=JSON.stringify(saved);if(readDelay)await new Promise(resolve=>setTimeout(resolve,readDelay));
      res.end(snapshot);return;
    }
    if (req.method !== 'GET') {
      let raw=''; for await (const part of req) raw+=part;
      writes.push({method:req.method,body:raw?JSON.parse(raw):null});
      if(delay)await new Promise(resolve=>setTimeout(resolve,delay));
      if(failNext){failNext=false;res.writeHead(500).end(JSON.stringify({error:'合成保存失败'}));return;}
      if(req.method==='PUT')saved={config:JSON.parse(raw),state:{status:'waiting',suspended:false}};
      else saved.state={status:'waiting',suspended:false};
    }
    const response=JSON.stringify(saved);if(responseDelay)await new Promise(resolve=>setTimeout(resolve,responseDelay));res.end(response);return;
  }
  if (u.pathname === '/') {
    res.setHeader('Content-Type','text/html; charset=utf-8');
    res.end(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><link rel="stylesheet" href="/styles.css"></head><body><button id="open">监控课程</button><button id="btnCourseWatch">监控</button><div id="queueList"><button class="act-reload">重新加载</button></div><div id="runFixture"><button id="btnRunStart">开始刷课</button><button id="btnRunPause">暂停</button><button id="btnRunStop">停止</button><span id="statusCat"></span><span id="statusText"></span><span id="runState"></span><span id="runInfo"></span><svg><circle id="ringBar"></circle></svg></div><script src="/course-watch.js"></script><script>
window.changes=[];window.fixture=${JSON.stringify(courses)};
const $=id=>document.getElementById(id);
const S={run:{},queue:[fixture[0]],stopRequested:false,status:{}};
const progressChecks=new Map();
let progressTimer=null,queuePaints=0;
function renderQueue(){queuePaints++;}
${runHandlers}
window.applyRun=(value,pending=false)=>{S.stopRequested=pending;acceptRunState(value);renderRun();return {run:S.run,stopRequested:S.stopRequested,input:value};};
const api=async(method,url,body)=>{const response=await fetch(url,{method,headers:{"Content-Type":"application/json"},body:body?JSON.stringify(body):undefined});const value=await response.json();if(!response.ok)throw Error(value.error);return value;};
${watchHandlers}
window.emitWatch=value=>onEvent('integration.course-watch',value);window.refreshWatch=refreshCourseWatch;
document.querySelector('#open').onclick=()=>FusionCourseWatch.open({courses:fixture,blacklist:['21:22'],onChange:v=>{changes.push(v);renderCourseWatch(v);},api});
</script></body></html>`);return;
  }
  if(!['/styles.css','/course-watch.js'].includes(u.pathname)){res.writeHead(404).end();return;}
  res.setHeader('Content-Type',u.pathname.endsWith('.js')?'text/javascript; charset=utf-8':'text/css');
  res.end(fs.readFileSync(path.join(source,'src/star-panel',u.pathname.slice(1))));
});
(async()=>{let browser;try{
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  browser=await chromium.launch({executablePath:path.join(runtime,'ocs-lab/resources/bin/chrome/chrome/chrome.exe'),headless:true,args:['--no-proxy-server']});
  const page=await browser.newPage({viewport:{width:1200,height:900}});
  page.on('pageerror',e=>result.errors.push(e.message));
  await page.route('**/*',route=>new URL(route.request().url()).hostname==='127.0.0.1'?route.continue():route.abort());
  await page.goto('http://127.0.0.1:'+server.address().port);
  const open=async()=>{await page.locator('#open').click();await page.locator('dialog[open]').waitFor();};
  const enabled=()=>page.getByRole('switch',{name:'启用课程开放监控'}), interval=()=>page.getByRole('spinbutton',{name:'扫描间隔（分钟）'});
  const save=()=>page.getByRole('button',{name:'保存',exact:true}), cancel=()=>page.getByRole('button',{name:'取消',exact:true});
  await page.evaluate(()=>{document.querySelector('#open').click();document.querySelector('#open').click();});await page.locator('dialog[open]').waitFor();
  assert.equal(await page.getByRole('dialog',{name:'监控课程开放'}).count(),1);assert.equal(reads,1);result.checks.push('repeated open uses one named modal and one read');
  assert(!(await enabled().isChecked()));assert.equal(await interval().inputValue(),'5');
  await enabled().check();await save().click();await page.getByRole('alert').filter({hasText:'请至少选择'}).waitFor();assert.equal(writes.length,0);
  await page.getByRole('switch',{name:'监控 合成课程甲',exact:true}).check();
  for(const value of ['0','1441','1.5']){await interval().fill(value);await save().click();assert.match(await page.getByRole('alert').textContent(),/整数分钟/);assert.equal(writes.length,0);}
  await interval().fill('7');await save().click();await page.locator('dialog').waitFor({state:'detached'});
  assert.deepEqual(saved.config,{enabled:true,interval_seconds:420,courses:[{course_id:'11',clazz_id:'12'}]});result.checks.push('default off, selection required, interval bounds, save payload');
  await open();await enabled().uncheck();await interval().fill('9');await cancel().click();assert.equal(writes.length,1);assert.equal(saved.config.interval_seconds,420);
  await open();assert(await enabled().isChecked());await page.keyboard.press('Escape');await page.locator('dialog').waitFor({state:'detached'});assert.equal(writes.length,1);result.checks.push('Cancel and Escape discard draft changes');
  saved.config.courses.push({course_id:'21',clazz_id:'22'},{course_id:'88',clazz_id:'89'});saved.state={status:'suspended',suspended:true};
  await open();assert(await page.getByRole('switch',{name:'监控 合成黑名单课程',exact:true}).isDisabled());
  assert(await page.getByRole('switch',{name:'监控 课程 88',exact:true}).isChecked());
  await page.getByRole('searchbox',{name:'筛选监控课程'}).fill('很长');assert.equal(await page.locator('.course-filter-row').count(),1);
  await page.getByRole('switch',{name:/监控 名字很长/}).check();await page.getByRole('searchbox').fill('');
  assert(await page.getByRole('switch',{name:/监控 名字很长/}).isChecked());
  await page.getByRole('button',{name:'恢复监控',exact:true}).click();await page.waitForFunction(()=>document.querySelector('.course-watch-footer button').hidden);
  assert.equal(writes.at(-1).method,'POST');assert.equal(saved.config.courses.length,3);result.checks.push('blacklist switch locked, unavailable saved selection retained, search preserves draft, resume uses saved configuration');
  failNext=true;await save().click();await page.getByRole('alert').filter({hasText:'保存未完成'}).waitFor();assert(!(await save().isDisabled()));
  delay=350;const before=writes.length;await save().click();assert(await save().isDisabled());await page.keyboard.press('Escape');assert(await page.locator('dialog').isVisible());
  await page.locator('dialog').waitFor({state:'detached'});assert.equal(writes.length,before+1);assert.equal(saved.config.courses.length,4);delay=0;result.checks.push('failure keeps draft, retry disables controls and Escape until completed');
  const emit=value=>page.evaluate(value=>window.emitWatch(value),value);
  const waitRead=async count=>{const deadline=Date.now()+3000;while(reads<count&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,10));assert(reads>=count,'fixture GET started');};
  await open();await enabled().uncheck();await interval().fill('11');await page.getByRole('switch',{name:'监控 合成课程甲',exact:true}).uncheck();
  await page.getByRole('searchbox').fill('很长');await interval().focus();
  const draft=()=>page.evaluate(()=>({enabled:document.querySelector('[aria-label="启用课程开放监控"]').checked,interval:document.querySelector('input[type="number"]').value,search:document.querySelector('input[type="search"]').value,picks:[...document.querySelectorAll('.course-filter-list input')].map(input=>[input.getAttribute('aria-label'),input.checked]),focus:document.activeElement.getAttribute('aria-label')}));
  const unsaved=await draft(),writeCount=writes.length,readCount=reads;
  for(const [status,label,suspended] of [['waiting_login','等待登录',false],['scanning','检查中',false],['error','检查未完成',false],['suspended','已暂停',true],['waiting','监控中',false]]){
    const value={config:{enabled:true,interval_seconds:120,courses:[{course_id:'11',clazz_id:'12'}]},state:{status,suspended,message:status==='error'?'合成验证仍待处理':''}};
    await emit(value);assert.match(await page.getByRole('status').textContent(),new RegExp(label));if(status==='error')assert.match(await page.getByRole('status').textContent(),/合成验证仍待处理/);
    assert.equal(await page.getByRole('button',{name:'恢复监控',exact:true}).count(),suspended?1:0);assert.equal(await page.locator('#btnCourseWatch').getAttribute('title'),await page.getByRole('status').textContent());assert.deepEqual(await draft(),unsaved);
  }
  await emit({config:{enabled:false,courses:[],interval_seconds:60},state:{status:'disabled',suspended:false}});assert.match(await page.getByRole('status').textContent(),/未启用/);assert.deepEqual(await draft(),unsaved);assert.equal(writes.length,writeCount);assert.equal(reads,readCount);
  await page.getByRole('searchbox').fill('');assert(!(await page.getByRole('switch',{name:'监控 合成课程甲',exact:true}).isChecked()));
  result.checks.push('Production course-watch event updates open status, errors and resume visibility without changing enable/interval/course/search drafts, focus, or issuing requests');
  await interval().fill('0');await save().click();await emit({config:saved.config,state:{status:'scanning',suspended:false}});assert.match(await page.getByRole('alert').textContent(),/整数分钟/);assert.match(await page.getByRole('status').textContent(),/检查中/);
  await interval().fill('11');failNext=true;await save().click();await page.getByRole('alert').filter({hasText:'保存未完成'}).waitFor();await emit({config:saved.config,state:{status:'suspended',suspended:true}});assert.match(await page.getByRole('alert').textContent(),/保存未完成/);assert.equal(await interval().inputValue(),'11');assert.match(await page.getByRole('status').textContent(),/已暂停/);
  result.checks.push('Live runtime status remains separate from validation/save errors and failed drafts');
  await page.evaluate(()=>window.closedWatch=document.querySelector('dialog'));const closedStatus=await page.getByRole('status').textContent();await cancel().click();await page.locator('dialog').waitFor({state:'detached'});
  await emit({config:saved.config,state:{status:'scanning',suspended:false,message:'关闭后更新'}});assert.equal(await page.evaluate(()=>window.closedWatch.querySelector('[role="status"]').textContent),closedStatus);assert.equal(await page.locator('dialog').count(),0);
  await open();assert.equal(await interval().inputValue(),String(saved.config.interval_seconds/60));assert.equal(await page.getByRole('alert').count(),0);result.checks.push('Close detaches the updater; later events do not mutate removed dialogs and reopen loads saved settings');
  readDelay=250;saved.state={status:'waiting',suspended:false};let priorReads=reads;
  // close fires asynchronously. Reopen in the same browser turn, before
  // the previous dialog is detached, to ensure a fresh read really starts.
  await cancel().evaluate(button=>{button.click();document.querySelector('#open').click();});
  await waitRead(priorReads+1);result.checks.push('immediate reopen after cancel refreshes the monitor');
  const newer={config:saved.config,state:{status:'suspended',suspended:true,message:'较新的暂停事件'}};await emit(newer);await page.locator('dialog[open]').waitFor();assert.match(await page.getByRole('status').textContent(),/较新的暂停事件/);
  priorReads=reads;await page.evaluate(()=>{window.pendingWatchRefresh=window.refreshWatch();});await waitRead(priorReads+1);await emit({...newer,state:{status:'error',suspended:false,message:'较新的错误事件'}});await page.evaluate(()=>window.pendingWatchRefresh);
  assert.match(await page.getByRole('status').textContent(),/较新的错误事件/);assert.match(await page.locator('#btnCourseWatch').getAttribute('title'),/较新的错误事件/);readDelay=0;await cancel().click();
  result.checks.push('Late opening GET and app refresh GET cannot overwrite a newer production event');
  saved.state={status:'suspended',suspended:true};await open();await interval().fill('13');responseDelay=250;const beforeResume=writes.length;
  await page.getByRole('button',{name:'恢复监控',exact:true}).click();const resumeDeadline=Date.now()+3000;while(writes.length===beforeResume&&Date.now()<resumeDeadline)await new Promise(resolve=>setTimeout(resolve,10));assert.equal(writes.length,beforeResume+1);
  await emit({config:saved.config,state:{status:'suspended',suspended:true,message:'恢复请求后的新暂停'}});assert(await interval().isDisabled());await page.waitForFunction(()=>!document.querySelector('input[type="number"]').disabled);assert.match(await page.getByRole('status').textContent(),/恢复请求后的新暂停/);assert.equal(await interval().inputValue(),'13');assert(await page.getByRole('button',{name:'恢复监控',exact:true}).isEnabled());responseDelay=0;await cancel().click();
  result.checks.push('A late resume response cannot overwrite newer paused status or unlock pending controls early, and the draft remains intact');
  const stopping=await page.evaluate(()=>{
    progressChecks.set(queueIdentity(S.queue[0]),{retry:true});
    progressTimer=setTimeout(()=>{throw Error('unexpected deferred read');},60000);
    window.applyRun({running:true,active_index:0,paused:false,stopping:true});
    return [progressChecks.size,progressTimer,queuePaints];
  });
  assert.deepEqual(stopping,[0,null,1]);
  assert.match(await page.locator('#runState').textContent(),/正在停止/);assert(!(await page.locator('#btnRunStart').isVisible()));assert(await page.locator('#btnRunStop').isDisabled());assert(await page.locator('.act-reload').isDisabled());
  const normalized=await page.evaluate(()=>window.applyRun({running:false,paused:true,stopping:true},true));assert.deepEqual(normalized.run,{running:false,paused:false,stopping:false});assert.equal(normalized.stopRequested,false);assert.deepEqual(normalized.input,{running:false,paused:true,stopping:true});assert.equal(await page.locator('#runState').textContent(),'空闲');assert.equal(await page.locator('#runInfo').textContent(),'未在执行');assert(await page.locator('#btnRunStart').isVisible());assert(!(await page.locator('#btnRunStop').isVisible()));assert(await page.locator('.act-reload').isEnabled());
  await page.evaluate(()=>window.applyRun({running:true,paused:true,stopping:false}));assert.equal(await page.locator('#runState').textContent(),'已暂停');assert.equal(await page.locator('#btnRunPause').textContent(),'继续');
  await page.evaluate(()=>window.applyRun({stopping:true}));assert.match(await page.locator('#runState').textContent(),/正在停止/);
  await page.evaluate(()=>window.applyRun({running:false,stopping:true}));assert.equal(await page.locator('#runState').textContent(),'空闲');
  result.checks.push('Actual panel run-state rendering normalizes known idle stop/pause flags, clears stop intent, restores Start, retains active/unknown stopping and does not mutate input');
  for(const theme of ['light','dark'])for(const width of [360,1280]){
    await page.setViewportSize({width,height:720});await page.evaluate(theme=>document.documentElement.dataset.theme=theme,theme);await open();
    const geometry=await page.locator('dialog').evaluate(dialog=>{const r=dialog.getBoundingClientRect();const controls=[...dialog.querySelectorAll('footer button')].filter(e=>!e.hidden).map(e=>{const b=e.getBoundingClientRect();return{x:b.x,right:b.right,bottom:b.bottom};});return{x:r.x,right:r.right,bottom:r.bottom,scrollWidth:dialog.scrollWidth,clientWidth:dialog.clientWidth,controls,viewport:innerWidth,height:innerHeight};});
    assert(geometry.x>=0&&geometry.right<=width+.5&&geometry.bottom<=720+.5,JSON.stringify(geometry));assert(geometry.scrollWidth<=geometry.clientWidth+1,JSON.stringify(geometry));
    for(const b of geometry.controls)assert(b.x>=geometry.x&&b.right<=geometry.right&&b.bottom<=geometry.bottom,JSON.stringify(geometry));
    assert.notEqual(await save().evaluate(e=>getComputedStyle(e).backgroundColor),await cancel().evaluate(e=>getComputedStyle(e).backgroundColor));
    assert.equal(await page.getByRole('switch',{name:'监控 合成黑名单课程',exact:true}).evaluate(e=>getComputedStyle(e).backgroundColor),'rgb(100, 116, 139)');
    const filename='course-watch-'+theme+'-'+width+'.png';await page.screenshot({path:path.join(record,filename)});result.screenshots.push(filename);await cancel().click();
  }
  result.checks.push('360px and desktop layouts fit viewport in light/dark themes');assert.deepEqual(result.errors,[]);result.passed=true;
}catch(error){result.error=error.stack;process.exitCode=1;}finally{await browser?.close();await new Promise(resolve=>server.close(resolve));fs.writeFileSync(path.join(record,'course-watch-ui.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));}})();
