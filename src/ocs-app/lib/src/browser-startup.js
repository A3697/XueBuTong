'use strict';

async function runStage(label, work, timeoutMs = 15000) {
 const started = Date.now(); let timer;
 console.log('[浏览器启动] ' + label);
 try {
  return await Promise.race([
   Promise.resolve().then(work),
   new Promise((_, reject) => { timer = setTimeout(() => {
    const error = Error('浏览器启动在“' + label + '”阶段超时，请重试；账号数据已保留。');
    error.code = 'BROWSER_STAGE_TIMEOUT'; reject(error);
   }, timeoutMs); })
  ]);
 } finally {
  clearTimeout(timer);
  console.log('[浏览器启动] ' + label + '，耗时 ' + (Date.now() - started) + ' 毫秒');
 }
}

async function loadNavigation(page, url) {
 try {
  // A slow favicon/image must not hold up extension setup or account login.
  await page.goto(url || 'about:blank', {waitUntil:'domcontentloaded', timeout:5000});
 } catch (error) {
  if (page.isClosed()) throw error;
  console.warn('导航页暂未加载，正在继续初始化浏览器。');
  await page.goto('about:blank', {waitUntil:'domcontentloaded', timeout:2000});
  await page.setContent('<!doctype html><meta charset="utf-8"><title>学不通 · 正在启动</title><body style="font:16px system-ui;padding:32px">正在初始化浏览器…</body>', {timeout:2000});
 }
}

// Chromium builds the extensions toolbar in a shadow root *after* DOMContentLoaded.
// Retry only the read-only phase. A click can succeed even when its reply is lost.
async function openExtensionDeveloperMode(browser, edge = false) {
 const page = await browser.newPage();
 const deadline = Date.now() + 13000; // leave time to close the tab within runStage's 15s
 let phase = '扩展页未就绪';
 const remaining = (limit = deadline) => {
  const ms = limit - Date.now();
  if (ms <= 0) throw Object.assign(Error(phase), {name:'TimeoutError'});
  return ms;
 };
 try {
  const selector = edge ? '#developer-mode' : '#devMode[aria-pressed="true"], #devMode[aria-pressed="false"]';
  const toggle = page.locator(selector);
  for (let attempt = 0; attempt < 2; attempt++) {
   const readyBy = Math.min(Date.now() + (attempt ? 5500 : 4000), deadline - 3000);
   try {
    await page.goto('chrome://extensions/', {waitUntil:'domcontentloaded',timeout:remaining(readyBy)});
    if (edge && !await toggle.isVisible()) {
     const menus = await page.$$('[aria-label="扩展 菜单"]');
     if (menus[1]) await menus[1].click({timeout:remaining(readyBy)});
    }
    await toggle.waitFor({state:'visible',timeout:remaining(readyBy)});
    break;
   } catch (error) {
    if (attempt || page.isClosed() || error.name !== 'TimeoutError') throw error;
    console.log('[浏览器启动] 扩展页加载较慢，正在重新加载一次。');
   }
  }
  phase = '未能确认开发者模式';
  const read = () => toggle.evaluate((el, isEdge) => ({
   checked: isEdge ? el.checked : el.getAttribute('aria-pressed') === 'true',
   disabled: !!el.disabled || el.getAttribute('aria-disabled') === 'true'
  }), edge, {timeout:remaining()});
  const state = await read();
  if (state.checked !== true) {
   if (state.disabled || state.checked !== false) throw Error(phase);
   await toggle.click({timeout:remaining()});
   while ((await read()).checked !== true) await page.waitForTimeout(Math.min(100, remaining()));
   if (!edge) {
    phase = '扩展重新加载失败';
    for (const button of await page.$$('[id="dev-reload-button"]')) await button.click({timeout:remaining()});
   }
  }
  console.log('开发者模式已打开');
 } catch (error) {
  if (page.isClosed()) throw error;
  throw Object.assign(Error(phase + '，请重试。若仍失败，请检查浏览器是否允许使用扩展开发者模式。'), {code:'BROWSER_EXTENSION_MODE'});
 } finally {
  await page.close().catch(() => {});
 }
}

module.exports = {runStage, loadNavigation, openExtensionDeveloperMode};
