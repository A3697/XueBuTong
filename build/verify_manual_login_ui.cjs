'use strict';
// Run the shipped login dispatch on a synthetic institution form. No live account,
// credentials, platform request, or browser profile is used by this test.
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict'), vm = require('node:vm');
const root = path.resolve(process.env.XBT_SOURCE_ROOT || path.join(__dirname, '..'));
const source = path.join(root, 'src/ocs-app/lib/src');
const deps = path.join(process.env.XBT_RUNTIME_ROOT, 'ocs-lab/resources/app/node_modules');
process.env.NODE_PATH = deps;
require('node:module').Module._initPaths();
const {chromium} = require(path.join(deps, 'playwright-core'));
const worker = fs.readFileSync(path.join(source, 'worker/index.js'), 'utf8');
const index_1 = require(path.join(source, 'scripts/index.js'));
const messages = [], errors = [];
const context = {
  index_1, URL, ScriptWorker: {lang: (_, def) => def},
  console: {log: (...args) => messages.push(args.join(' ')), error: (...args) => errors.push(args.join(' '))},
  runStage: require(path.join(source, 'browser-startup.js')).runStage
};
const slice = (start, end) => worker.slice(worker.indexOf(start), worker.indexOf(end, worker.indexOf(start)));
vm.runInNewContext([
  slice('var __awaiter', 'var __importDefault'),
  slice('ScriptWorker.getTransformedErrorMessage =', 'function formatExtensionArguments'),
  slice('function transformScriptConfigToRaw(', 'function waitAndCloseExtensionHomepage(')
].join('\n'), context);
const result = {checks: [], unexpected: [], synthetic: true};
const out = path.join(process.env.XBT_QA_ROOT, 'manual-login.json');
(async () => {
  const instance = await chromium.launch({
    executablePath:path.join(process.env.XBT_RUNTIME_ROOT, 'ocs-lab/resources/bin/chrome/chrome/chrome.exe'),
    headless:true, args:['--disable-background-networking']
  });
  try {
    const browser = await instance.newContext({serviceWorkers:'block'});
    let already = false;
    await browser.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.hostname === 'i.chaoxing.com') {
        if (url.pathname === '/base') return route.fulfill({contentType:'text/html',body:'<p>portal</p>'});
        const target = already?'https://i.chaoxing.com/base':'https://passport2.chaoxing.com/login';
        return route.fulfill({contentType:'text/html',body:'<script>location.replace("' + target + '")</script>'});
      }
      if (url.hostname === 'passport2.chaoxing.com') {
        return route.fulfill({contentType:'text/html',body:already?'<p>portal</p>':
          '<input id="phone"><button id="otherlogin" onclick="inputunitname.hidden=false">School</button><input id="inputunitname" hidden>'});
      }
      result.unexpected.push(url.hostname);
      return route.abort();
    });
    const run = async script => {
      const began = performance.now();
      const warnings = await context.runPlaywrightScripts({browser, playwrightScripts:[script], step:async text => {messages.push(text);}});
      return {page:browser.pages().at(-1), warnings, ms:Math.round(performance.now()-began)};
    };
    const school = {name:'超星-学校机构登录',configs:{unit:'', id:'', password:''}};
    const blank = await run(school);
    result.blankMs = blank.ms;
    result.errors = errors;
    assert.equal(blank.warnings.length, 0);
    assert.equal(errors.length, 0);
    assert.match(messages.join(''),/手动登录/);
    assert.ok(await blank.page.locator('#inputunitname').isVisible());
    assert.equal(await blank.page.locator('#inputunitname').inputValue(),'');
    assert.ok(blank.ms < 8000, 'Empty institution form waited for search results');
    result.checks.push('Missing school opens manual institution login without searching');
    const partial = await run({name:'超星-自动登录',configs:{loginType:'unit',unit:'fixture',id:'example',password:''}});
    assert.equal(await partial.page.locator('#inputunitname').inputValue(),'');
    assert.equal(partial.warnings.length,0);
    result.checks.push('A partially configured account never autofills credentials');
    already = true;
    const existing = await run(school);
    assert.equal(new URL(existing.page.url()).pathname,'/base');
    assert.equal(existing.warnings.length,0);
    result.checks.push('Existing authenticated page preserved');
    messages.length = 0;
    const full = await run({name:'超星-学校机构登录',configs:{unit:'fixture',id:'example',password:'example'}});
    assert.equal(full.warnings.length,0);
    assert.match(messages.join(''),/正在执行自动化脚本/);
    assert.doesNotMatch(messages.join(''),/手动登录/);
    assert.deepEqual(errors,[]);
    result.checks.push('Configured account uses original automatic sign-in flow');
    assert.deepEqual(result.unexpected, []);
    result.passed = true;
  } finally {
    await instance.close();
    fs.writeFileSync(out, JSON.stringify(result, null, 2));
    console.log(JSON.stringify(result));
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
