'use strict';
// Real panel code, simulated HTTP and queue.item events. Never opens a platform session.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const panel = path.resolve(__dirname, '../src/star-panel');
const {XBT_RUNTIME_ROOT: runtime, XBT_QA_ROOT: record} = process.env;
if (!runtime || !record) throw Error('Set XBT_RUNTIME_ROOT and XBT_QA_ROOT');
const {chromium} = require(path.join(runtime, 'ocs-lab/resources/app/node_modules/playwright-core'));
const result = {synthetic: true, checks: [], errors: [], network: []};
const queue = [
  {course_id:'c1', clazz_id:'cl1', name:'合成课程一', label:'合成课程一', mode:'task', status:'running', task_count:1},
  {course_id:'c2', clazz_id:'cl2', name:'合成课程二', label:'合成课程二', mode:'homework', status:'loading', task_count:0, homework_state:'waiting'},
];
const fixture = 'http://127.0.0.1:8123';
let reads = 0, reloads = 0, detail = {tasks:[]};
async function intercept(route) {
  const request = route.request(), url = new URL(request.url());
  if (url.origin !== fixture) {
    result.network.push(url.origin);
    return route.abort();
  }
  const name = url.pathname;
  const send = json => route.fulfill({json});
  if (name === '/api/queue') { reads++; return send({items:queue}); }
  if (name === '/api/queue/1/reload' && request.method() === 'POST') { reloads++; return send({ok:true}); }
  if (name === '/api/queue/1/tasks') return send({homework_state:queue[1].homework_state,...detail});
  if (name.includes('/session')) return send({logged_in:false});
  if (name.startsWith('/api/')) return send({ok:true,items:[],tasks:[],courses:[],chapters:[],categories:[],settings:{}});
  const file = path.resolve(panel, name === '/' ? 'index.html' : name.slice(1));
  if (!file.startsWith(panel + path.sep) || !fs.existsSync(file)) return route.fulfill({status:404});
  if (name !== '/app.js') return route.fulfill({path:file});
  const body = fs.readFileSync(file,'utf8') + '\nglobalThis.__qa={S,refreshQueue,refreshTasks,renderSession,onEvent,queueReload};';
  return route.fulfill({contentType:'text/javascript; charset=utf-8',body});
}

(async () => {
  let browser;
  try {
    browser = await chromium.launch({executablePath:path.join(runtime,'ocs-lab/resources/bin/chrome/chrome/chrome.exe'),headless:true});
    const page = await browser.newPage({viewport:{width:1450,height:950}});
    page.setDefaultTimeout(6000);
    page.on('pageerror', error => result.errors.push(error.message));
    await page.route('**/*',intercept);
    await page.addInitScript(() => {
      window.WebSocket = class {close(){}};
      const timeout = AbortSignal.timeout.bind(AbortSignal);
      AbortSignal.timeout = ms => timeout(window.__short && ms === 30000 ? 150 : ms);
    });
    await page.goto(fixture + '/#t=fixture');
    await page.waitForFunction(() => !!window.__qa);
    await page.evaluate(async () => {
      __qa.S.sessionKnown = true;
      __qa.S.session = {logged_in:true, name:'合成用户'};
      __qa.renderSession();
      __qa.S.run = {active_index:0, running:true};
      await __qa.refreshQueue();
      await __qa.refreshTasks();
    });
    const row = page.locator('#queueList .row[data-i="1"]');
    const text = () => page.locator('#taskBody').innerText();
    const check = name => result.checks.push(name);
    async function unavailable(state, pattern) {
      await page.waitForFunction(value => __qa.S.homeworkLoad.state === value, state);
      assert.equal(await page.locator('.homework-unavailable').getAttribute('data-load-state'), state);
      assert.match(await text(), pattern);
      assert.doesNotMatch(await text(), /已完成\s*0\/0|没有待执行的作业/);
    }
    async function update(state, status, data = {tasks:[]}, error = '') {
      detail = data;
      const item = {homework_state:state, status, error, task_count:data.tasks?.length || 0};
      Object.assign(queue[1], item);
      await page.evaluate(item => __qa.onEvent('queue.item',{index:1,item}), item);
    }
    await row.locator('.body').click();
    await unavailable('waiting', /排队中[\s\S]*当前队列运行结束后自动读取/);
    assert.match(await row.innerText(), /当前队列结束后读取作业[\s\S]*排队中/);
    check('waiting is distinguished from empty and active loading in queue and task views');
    await row.hover();
    await row.locator('.act-reload').click();
    await page.waitForFunction(() => !__qa.S.status.busy && __qa.S.status.text.includes('队列运行结束'));
    const afterReload = reads;
    await page.waitForTimeout(1000);
    assert.equal(reads, afterReload);
    assert.equal(reloads, 1);
    await unavailable('waiting', /排队中/);
    check('reload while queued stops polling and clears busy after one POST');
    await page.mouse.move(0,0);
    await page.screenshot({path:path.join(record,'homework-waiting.png')});
    await page.locator('#onlyFailed').check();
    await unavailable('waiting', /排队中/);
    await page.locator('#onlyFailed').uncheck();
    check('only-failed filter does not hide the pending read');
    await page.evaluate(() => __qa.onEvent('run.state',{running:true,stopping:true,active_index:0}));
    assert.equal(await row.locator('.act-reload').isDisabled(),true);
    await page.evaluate(() => __qa.queueReload(1));
    assert.equal(reloads,1);
    await page.evaluate(() => __qa.onEvent('run.done',{}));
    await update('stopped','stopped');
    await unavailable('stopped', /已停止.*重新加载/);
    assert.doesNotMatch(await row.innerText()+await text(),/加载失败|检查账号|确认账号/);
    assert.equal(await row.locator('.act-reload').isEnabled(),true);
    await page.evaluate(() => __qa.onEvent('run.state',{running:false,stopping:true,active_index:-1}));
    assert.equal(await row.locator('.act-reload').isEnabled(),true);
    check('stop blocks premature reload, then shows a neutral cancellation and enables retry after worker exit');
    await update('loading','loading');
    await unavailable('loading', /正在加载/);
    await update('failed','failed',{tasks:[]},'网络异常，请重试。');
    await unavailable('failed', /网络异常/);
    check('partial queue events transition to reading and then the actual failure');
    const ready = {tasks:[{index:0, task_type:'homework', name:'合成作业', status:'pending'}]};
    await update('ready','ready',ready);
    await page.waitForFunction(() => __qa.S.homeworkLoad.state === 'ready');
    assert.match(await text(), /已完成 0\/1[\s\S]*合成作业/);
    check('real rows replace the failure without user intervention');
    await page.evaluate(() => __qa.onEvent('task.event',{queue_index:1,chapter_id:'homework',index:0,status:'ok'}));
    assert.match(await text(), /已完成 1\/1/);
    await update('loading','loading');
    await unavailable('loading', /正在加载/);
    await update('ready','ready',{tasks:[{name:'替换作业',index:0,task_type:'homework',status:'pending'}]});
    await page.waitForFunction(() => __qa.S.homeworkLoad.state === 'ready');
    assert.match(await text(), /已完成 0\/1[\s\S]*替换作业/);
    check('reloading does not attach a prior homework completion to a new task at the same index');
    await update('ready','ready');
    await unavailable('failed', /作业明细暂未取得/);
    check('ready without the expected details cannot report an empty course');
    await update('empty','ready');
    await page.waitForFunction(() => __qa.S.homeworkLoad.state === 'empty');
    assert.match(await text(), /已完成 0\/0[\s\S]*没有待执行的作业/);
    check('confirmed empty shows no pending work');
    await update('empty','ready',{});
    await unavailable('failed', /未成功加载/);
    check('a malformed response remains unconfirmed even after an empty result');
    await update('loading','loading');
    await unavailable('loading', /正在加载/);
    await page.evaluate(async () => {window.__short = true; await __qa.queueReload(1); window.__short = false;});
    await unavailable('failed', /暂未取得加载结果/);
    assert.equal(await page.evaluate(() => __qa.S.status.busy), false);
    check('a stuck reload releases busy at the deadline');
    Object.assign(queue[1],{homework_state:'ready', status:'ready', task_count:1});
    detail = ready;
    await page.evaluate(() => __qa.queueReload(1));
    assert.equal(reloads,3);
    assert.match(await text(), /已完成 0\/1[\s\S]*合成作业/);
    check('retry after timeout can reload details successfully');

    // A new read can be enqueued while a previous response for this same course is in flight.
    await page.evaluate(() => {
      let resume;
      const blocked = new Promise(resolve => {resume = resolve;});
      const realFetch = window.fetch;
      window.fetch = async (...args) => {
        window.fetch = realFetch;
        await blocked;
        return Response.json({homework_state:'ready',tasks:[{name:'旧作业',task_type:'homework'}]});
      };
      const done = __qa.refreshTasks();
      window.__resume = () => {resume(); return done;};
    });
    await update('waiting','loading');
    await unavailable('waiting', /排队中/);
    await page.evaluate(() => {
      const seen = [];
      const target = document.querySelector('#taskBody');
      const observer = new MutationObserver(() => seen.push(target.textContent));
      observer.observe(target,{childList:true,subtree:true});
      return __resume().then(() => {observer.disconnect(); window.__stale = seen.some(line => line.includes('旧作业'));});
    });
    assert.equal(await page.evaluate(() => window.__stale),false);
    await unavailable('waiting', /排队中/);
    check('a same-course waiting event immediately hides previous rows and rejects late details');
    assert.deepEqual(result.errors, []);
    assert.deepEqual(result.network, []);
    result.passed = true;
  } catch (error) {
    result.error = error.stack;
    process.exitCode = 1;
  } finally {
    await browser?.close();
    fs.writeFileSync(path.join(record, 'homework-wait-ui.json'),JSON.stringify(result,null,2));
    console.log(JSON.stringify(result));
  }
})();
