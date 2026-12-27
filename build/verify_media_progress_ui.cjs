'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const source=path.resolve(__dirname,'..'),runtime=process.env.XBT_RUNTIME_ROOT,qa=process.env.XBT_QA_ROOT;
if(!runtime||!qa)throw Error('Set XBT_RUNTIME_ROOT and XBT_QA_ROOT');
const {chromium}=require(path.join(runtime,'ocs-lab/resources/app/node_modules/playwright-core'));
const report={passed:false,checks:[],pageErrors:[]};
(async()=>{let browser;try{
 browser=await chromium.launch({executablePath:path.join(runtime,'ocs-lab/resources/bin/chrome/chrome/chrome.exe'),headless:true,args:['--no-proxy-server']});
 const page=await browser.newPage({viewport:{width:1050,height:650}});page.on('pageerror',e=>report.pageErrors.push(e.message));await page.route('**/*',r=>r.abort());
 await page.setContent('<main id="host" style="padding:20px"></main>');
 await page.addStyleTag({path:path.join(source,'src/fusion/workspace-ui.css')});
 for(const name of ['scroll-follow.js','task-state.js'])await page.addScriptTag({path:path.join(source,'src/star-panel',name)});
 await page.addScriptTag({path:path.join(source,'src/fusion/star-monitor-ui.js')});
 await page.evaluate(()=>{window.media={};window.serial=0;window.queue={task_counts_complete:true,task_total:164,task_done:164,task_percent:100};window.view=FusionStarMonitor.mount({host:document.querySelector('#host'),uid:'fixture',bridge:{getStarMonitor:async()=>({revision:++serial,queue:[],queueIndex:-1,run:{running:!!media.active},progress:{video:media,queue}})}});});
 async function show(media){await page.evaluate(async value=>{window.media=value;await view.refresh(true);},media);}
 const bar=page.locator('[data-progress-kind="video"]');
 const unfinished={name:'合成视频.mp4',active:false,current_seconds:4380,duration_seconds:5038,percent:86.9,completed:false};
 await show(unfinished);assert.equal(await bar.getAttribute('aria-valuenow'),'86.9');report.checks.push('queue 100 percent does not falsely finish interrupted media');
 for(const flag of ['false','0','true',1]){
  await show({...unfinished,current_seconds:60,duration_seconds:360,percent:100,completed:flag});
  assert.equal(await bar.getAttribute('aria-valuenow'),'16.7');
  assert.doesNotMatch(await bar.getAttribute('aria-valuetext'),/已完成/);
 }
 report.checks.push('malformed completion flags cannot override a valid partial checkpoint');
 await show({...unfinished,completed:true});assert.equal(await bar.getAttribute('aria-valuenow'),'100');assert.equal(await bar.locator('span').evaluate(e=>e.style.width),'100%');
 assert.match(await page.locator('.fusion-progress-row').first().innerText(),/上次视频[\s\S]*已完成[\s\S]*最后上报 1:13:00 \/ 1:23:58/);report.checks.push('confirmed completion fills bar and retains honest last reported time');
 await page.waitForFunction(()=>[...document.querySelectorAll('[data-progress-kind]')].every(bar=>Math.abs(bar.firstElementChild.getBoundingClientRect().width-bar.getBoundingClientRect().width)<1));
 await page.screenshot({path:path.join(qa,'completed-media-monitor.png')});
 await show({...unfinished,completed:true,current_seconds:60,furthest_seconds:540,duration_seconds:628});
 assert.match(await bar.getAttribute('aria-valuetext'),/最后上报 1:00 \/ 10:28.*最远上报 9:00/);
 assert.equal(await bar.getAttribute('aria-valuenow'),'100');
 await show({...unfinished,current_seconds:120,furthest_seconds:180,duration_seconds:628});
 assert.match(await bar.getAttribute('aria-valuetext'),/最后上报 2:00 \/ 10:28.*最远上报 3:00/);
 assert.equal(await bar.getAttribute('aria-valuenow'),'19.1');
 for(const furthest_seconds of [60,120,629,null,'180']){
   await show({...unfinished,current_seconds:120,furthest_seconds,duration_seconds:628});
   assert.doesNotMatch(await bar.getAttribute('aria-valuetext'),/最远上报/);
 }
 report.checks.push('earlier receipts distinguish the last reported position from the furthest confirmed point');
 for(const value of [854,0,840]){
  await show({...unfinished,name:'片尾测试.mp4',current_seconds:value,duration_seconds:854,furthest_seconds:854});
  const label=await bar.getAttribute('aria-valuetext');
  assert.match(label,/^平台未确认完成/);
  assert.doesNotMatch(label,/已完成/);
  assert.equal(await bar.getAttribute('aria-valuenow'),String(Math.round(value*1000/854)/10));
  if(value===854)await page.waitForFunction(()=>{const bar=document.querySelector('[data-progress-kind=video]');return Math.abs(bar.firstElementChild.getBoundingClientRect().width-bar.getBoundingClientRect().width)<1});
  if(value===0){
   const paintedWidth=await bar.locator('span').evaluate(el=>el.getBoundingClientRect().width);
   assert(paintedWidth<1,'Retry at zero still shows the previous filled bar: '+paintedWidth);
   assert.match(label,/最后上报 0:00 .*最远上报 14:14/);
   await page.screenshot({path:path.join(qa,'unconfirmed-tail.png')});
  }
 }
 for(const info of [{current_seconds:840},{current_seconds:854,completed:true},{current_seconds:0,furthest_seconds:'854'},{duration_seconds:0,current_seconds:0}]){
  await show({...unfinished,duration_seconds:854,...info});
  assert.doesNotMatch(await bar.getAttribute('aria-valuetext'),/平台未确认/);
 }
 report.checks.push('terminal position and retries are not a platform completion');

 for(const flag of ['false','0','true',1]){
  await show({...unfinished,current_seconds:60,duration_seconds:360,percent:100,completed:flag});
  assert.equal(await bar.getAttribute('aria-valuenow'),'16.7');
  assert.doesNotMatch(await bar.getAttribute('aria-valuetext'),/已完成/);
 }
 report.checks.push('malformed completion flags cannot override a valid partial checkpoint');
 await show({...unfinished,completed:true});
 const firstFrame=await page.evaluate(async()=>{
  const bar=document.querySelector('[data-progress-kind="video"]');
  window.media={name:'另一段.mp4',active:true,duration_seconds:600,current_seconds:60,percent:10};
  await view.refresh();
  return 100*bar.firstElementChild.getBoundingClientRect().width/bar.getBoundingClientRect().width;
 });
 report.firstFrame=firstFrame;
 assert.ok(Math.abs(firstFrame-10)<0.2,'first frame must not animate backwards from the previous video: '+firstFrame);
 report.checks.push('direct task switch resets the progress track before the first paint');
 await show({name:'下一段.mp4',active:true,duration_seconds:300,percent:null,current_seconds:null});
 assert.equal(await bar.getAttribute('aria-valuenow'),null);
 assert.match(await bar.getAttribute('aria-valuetext'),/总时长 5:00.*等待首次进度上报/);
 assert.doesNotMatch(await bar.getAttribute('aria-valuetext'),/已完成|时长暂未取得|100%/);
 report.checks.push('known duration of the next video is shown without inventing its first position');
 await show({...unfinished,name:'下一段.mp4',active:true,completed:false,percent:20,current_seconds:60,duration_seconds:300});assert.equal(await bar.getAttribute('aria-valuenow'),'20');assert.equal(await bar.getAttribute('aria-label'),'当前视频');report.checks.push('new task clears previous completed state');
 await show({...unfinished,name:'合成音频.mp3',media_kind:'audio',completed:true});assert.equal(await bar.getAttribute('aria-label'),'上次音频');assert.equal(await bar.getAttribute('aria-valuenow'),'100');report.checks.push('audio completion uses correct media label');
 await show({active:false});assert.equal(await bar.getAttribute('aria-valuenow'),null);report.checks.push('unknown media does not claim zero or full progress');
 const totalBar=page.locator('[data-progress-kind="queue"]');
 for(const [done,total,rounded,expected] of [[164,802,20.45,'20.4'],[166,804,20.65,'20.6']]){
  await page.evaluate(([task_done,task_total,task_percent])=>Object.assign(queue,{task_done,task_total,task_percent}),[done,total,rounded]);
  await show({name:'测试视频',active:true,current_seconds:360,duration_seconds:985,percent:36.55});
  assert.equal(await totalBar.getAttribute('aria-valuenow'),expected);
  assert.ok((await totalBar.getAttribute('aria-valuetext')).includes(expected+'%'));
  assert.equal(await bar.getAttribute('aria-valuenow'),'36.5');
 }
 report.checks.push('media and queue percentages round the original counts only once');
 const handoff=await page.evaluate(async()=>{
  const chapter_id='a',name='片尾.mp4',other='下一项.mp4',queue_index=0;
  const tasks=[name,other].map((name,index)=>({name,index,task_type:'video',chapter_id,status:index?'pending':'running'}));
  const video={name,active:false,completed:true,chapter_id,queue_index,task_index:0,current_seconds:540,duration_seconds:569};
  const first={chapter_id,queue_index,index:0,status:'running',name};
  let live=[first],serial=0;
  const snapshot=()=>({revision:++serial,queue:[{course_id:'demo',mode:'task',current_chapter:chapter_id}],queueIndex:0,
   run:{running:true,active_index:0,active_label:'合成课程',task_name:name,task_index:0,task_total:2},
   currentChapter:chapter_id,tree:[{id:chapter_id,tasks,has_points:true}],live,progress:{video,queue:{task_counts_complete:true,task_total:8,task_done:2}}});
  const host=document.querySelector('#host');view.dispose();
  const monitor=FusionStarMonitor.mount({host,uid:'fixture',bridge:{getStarMonitor:async()=>snapshot()}});
  async function draw(){
   await monitor.refresh();
   return {header:host.querySelector('.fusion-task-run-info').textContent,
    marked:[...host.querySelectorAll('tr[data-current-task=true]')].map(t=>t.cells[1].textContent),
    running:host.querySelectorAll('tr[data-status=running],tr[data-current=true]').length,
    status:host.querySelector('.fusion-task-child')?.dataset.status,
    video:host.querySelector('[data-progress-kind=video]').getAttribute('aria-valuenow'),
    queue:host.querySelector('[data-progress-kind=queue]').getAttribute('aria-valuetext')};
  }
  const retry=await draw();
  live=[{...first,awaitingVideoResult:true}];
  const waiting=await draw();
  const original=live[0].status;
  live=[{...first,status:'ok'},{...first,name:other,index:1}];
  const next=await draw();
  return {retry,waiting,next,original};
 });
 assert.deepEqual(handoff.retry.marked,['片尾.mp4']);
 assert.match(handoff.waiting.header,/正在切换任务/);assert.doesNotMatch(handoff.waiting.header,/片尾|下一项/);
 assert.deepEqual(handoff.waiting.marked,[]);assert.equal(handoff.waiting.running,0);
 assert.equal(handoff.waiting.status,'unverified');assert.equal(handoff.original,'running');
 assert.equal(handoff.waiting.video,'100');assert.match(handoff.waiting.queue,/任务 2 \/ 8/);
 assert.deepEqual(handoff.next.marked,['下一项.mp4']);assert.equal(handoff.next.status,'ok');
 report.checks.push('completed media awaiting its result clears only the stale task highlight, preserving retries and early next tasks');
 assert.deepEqual(report.pageErrors,[]);report.passed=true;
}finally{await browser?.close();fs.writeFileSync(path.join(qa,'media-progress-ui.json'),JSON.stringify(report,null,2)+'\n');}console.log(JSON.stringify(report));})().catch(e=>{console.error(e);process.exitCode=1;});
