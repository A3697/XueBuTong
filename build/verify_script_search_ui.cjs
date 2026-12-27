'use strict';
// Exercise the shipped Vue page, Arco widgets and search controls with a fake IPC provider.
const path=require('node:path'), fs=require('node:fs'), assert=require('node:assert/strict');
const assets=path.resolve(__dirname,'../src/ocs-app/public/assets');
const runtime=process.env.XBT_RUNTIME_ROOT, out=process.env.XBT_QA_ROOT;
const {chromium}=require(path.join(runtime,'ocs-lab/resources/app/node_modules/playwright-core'));
function fixture(reactive,cat) {
  window.calls=[];
  window.opened=[];
  window.open=url=>window.opened.push(url);
  window.fail=true;
  window.versionMode='error';
  window.detailMode='partial';
  const code=id=>id===21?'https://update.greasyfork.org/scripts/21/test.user.js':'https://scriptcat.org/scripts/code/'+id+'/test.user.js';
  const installed=id=>({
    id, url:code(id), enable:true,
    info:{id,name:'local-'+id,authors:[],version:'1',daily_installs:0,total_installs:0,code_url:code(id)+(id===22?'?version=1':'?version=2000000')}
  });
  const store=reactive({render:{scripts:[installed(21),installed(22)]}});
  window.installed=store.render.scripts;
  window.original=JSON.stringify(window.installed[0]);
  const provider=(name,type)=>({
    name,type,
    async search(keyword,...args){
      window.calls.push([type,keyword]);
      if(type==='scriptcat'&&['mixed','invalid'].includes(keyword))return cat.search(keyword,...args);
      if(type==='greasyfork'&&window.fail)throw Error('油叉请求失败（ECONNRESET pre-TLS，共 3 次） private-diagnostic');
      if(type==='greasyfork'&&['429','403'].includes(keyword))throw Error('油叉请求失败（HTTP '+keyword+'，共 1 次） private-diagnostic');
      if(keyword==='old'&&type==='greasyfork') await new Promise(resolve=>window.finishOld=resolve);
      if(keyword==='none')return [];
      return [{id:11,name:type+'-'+keyword,authors:[],version:'1',daily_installs:0,total_installs:0,code_url:code(type==='scriptcat'?11:21).replace('/21/','/11/')}];
    },
    async infoGetter({id}) {
      if(id===21)window.forkRefresh=(window.forkRefresh||0)+1;
      if(window.detailMode==='offline')throw Error('HTTP '+(id===21?'429':'403')+' private-diagnostic');
      return {name:'remote-'+id,version:'2',code_url:id===21&&window.detailMode==='partial'?'invalid':code(id)};
    },
    transformToCommonByInfo(script,info){return Object.assign(script,info);},
    async versionProvider(){
      if(window.versionMode==='error')throw Error('油叉接口返回的脚本信息格式异常（BAD_RESPONSE，共 1 次） private-diagnostic');
      if(window.versionMode==='empty')return [];
      if(window.versionMode==='long')return Array.from({length:10},(_,i)=>({version:'test-'+i,create_time:i===0?true:1797308408000,
        code_url:'https://greasyfork.org/scripts/21-test/code/test.user.js?version='+(2100000-i)}));
      return [{version:'2',code_url:'https://greasyfork.org/scripts/21-test/code/test.user.js?version=2034359',create_time:1797308408000},
        {version:'1.5',code_url:'https://greasyfork.org/scripts/21-test/code/test.user.js?version=2018872',create_time:1796196136000}];
    }
  });
  return {store,engines:[provider('脚本猫','scriptcat'),provider('油叉','greasyfork')]};
}
// Exercise the actual ScriptCat mapper and link opener against both recorded response shapes.
function catalogGet(method,url) {
  const target=new URL(url);
  if(method!=='get'||target.origin!=='https://scriptcat.org'||target.pathname!=='/api/v2/scripts')throw Error('unexpected request');
  const entry=(id,name)=>({id,name,username:'Test',user_id:1,today_install:1,total_install:1,script:{meta_json:{},version:'5.10.7'}});
  const invalid=entry(undefined,'无效脚本');
  const legacy=entry(undefined,'旧格式脚本');
  legacy.script.script_id='22';
  return {data:{list:target.searchParams.get('keyword')==='invalid' ? [invalid] : [
    {...entry(367,'OCS 网课助手'),score:2760,score_num:59,updatetime:Math.floor(Date.now()/1000)-7200},
    {...entry(21,'跨来源同号脚本'),createtime:true,updatetime:true},legacy,invalid,{...entry(369,'无版本脚本'),script:{}}
  ]}};
}
const renderer=fs.readFileSync(path.join(assets,'index.c87a5b08.js'),'utf8').replace(/\r\n/g,'\n');
const start=renderer.indexOf('  scriptSearchEngines: [')+'  scriptSearchEngines: '.length;
const engines=renderer.slice(start,renderer.indexOf('\n  ]\n});',start)+4);
const fakeIPC = [
  renderer.split('\n').find(line=>line.endsWith('from "./@vue.10d2ded6.js";')),
  'import {a as Message} from "./@arco-design.3c56df6b.js";',
  'const remote={methods:{call:'+catalogGet.toString()+'}};',
  'const data=('+fixture.toString()+')(reactive,('+engines+').find(e=>e.type==="scriptcat"));',
  renderer.slice(renderer.indexOf('function validCatalogLinks('),renderer.indexOf('const processes = reactive([]);')),
  'export { validCatalogLinks, catalogCodeURL };',
  renderer.slice(renderer.indexOf('function openScriptSource('),renderer.indexOf('const resourceLoader =')),
  'const _export_sfc=(v,props)=>Object.assign(v,Object.fromEntries(props));',
  renderer.slice(renderer.indexOf('const _hoisted_1$6 ='),renderer.indexOf('\n',renderer.indexOf('const CommonSelector ='))),
  'export const o=openScriptSource,s=data.store,I=()=>null,_=_export_sfc,r={},l={},p=()=>{},C=CommonSelector,q=()=>{};',
  'export const m={scriptSearchEngines:data.engines};'
].join('\n');
const host='https://fixture.invalid';
const html='<!doctype html><meta charset=utf-8><link rel="stylesheet" href="/@arco-design.b69bd8c7.css">'+
  '<link rel="stylesheet" href="/index.c69e9ca4.css"><link rel="stylesheet" href="/index.b536dc35.css"><div id=app></div>'+
  '<script type=module>import {_ as createApp} from "./@vue.10d2ded6.js";import {A,b} from "./@arco-design.3c56df6b.js";'+
  'import page from "./index.a5f6afe1.js";createApp(page).use(A).use(b).mount("#app");</script>';
const report={checks:[],errors:[],unexpected:[]};
(async()=>{
  const browser=await chromium.launch({executablePath:path.join(runtime,'ocs-lab/resources/bin/chrome/chrome/chrome.exe'),headless:true,args:['--disable-background-networking']});
  try{
    const page=await browser.newPage({viewport:{width:940,height:600}});
    page.setDefaultTimeout(5500);
    page.on('pageerror',err=>report.errors.push(err.message));
    await page.route('**/*',route=>{
      const url=new URL(route.request().url()),file=url.pathname.slice(1);
      if(url.origin!==host||file!==path.basename(file)){report.unexpected.push(url.host);return route.abort();}
      if(!file)return route.fulfill({contentType:'text/html',body:html});
      if(file==='index.c87a5b08.js')return route.fulfill({contentType:'text/javascript',body:fakeIPC});
      if(!/^[a-zA-Z0-9@_.-]+\.(?:js|css)$/.test(file))return route.abort();
      let body=fs.readFileSync(path.join(assets,file),'utf8');
      if(file==='index.a5f6afe1.js')body=body.replace(/^.*?import "\.\/[^"]+";$/gm,'');
      return route.fulfill({contentType:file.endsWith('.css')?'text/css':'text/javascript',body});
    });
    await page.goto(host);
    const tab=value=>page.getByText(value,{exact:true}).first();
    const refresh=async()=>{
      await page.getByRole('button',{name:/快捷操作/}).hover();
      await tab('更新全部脚本信息').click();
      await page.mouse.move(1,1);
    };
    await page.getByText(/已更新 1 个脚本，1 个更新失败.*格式异常/).waitFor();
    assert.ok(await page.evaluate(()=>JSON.stringify(installed[0])===original));
    assert.equal(await page.evaluate(()=>installed[1].info.name),'remote-22');
    assert.equal(await page.evaluate(()=>new URL(installed[1].info.code_url).searchParams.get('version')),'1');
    assert.equal(await page.locator('.arco-message-success').count(),0);
    report.checks.push('Partial refresh retains all previous fields on invalid input and preserves the other source’s pinned version');
    await page.evaluate(()=>window.detailMode='offline');
    await refresh();
    await page.getByText(/已更新 0 个脚本，2 个更新失败/).waitFor();
    const notice=await page.getByText(/已更新 0 个脚本，2 个更新失败/).innerText();
    assert.match(notice,/油叉 来源已限流.*429/);
    assert.match(notice,/脚本猫 来源拒绝访问.*403/);
    assert.doesNotMatch(notice,/private-diagnostic/);
    assert.equal(await page.locator('.arco-message-success').count(),0);
    assert.ok(await page.evaluate(()=>JSON.stringify(installed[0])===original));
    report.checks.push('A completely failed refresh never reports success or erases stored fields');
    await page.evaluate(()=>window.detailMode='online');
    await refresh();
    await page.getByText(/已更新 2 个脚本的信息/).waitFor();
    await tab('remote-21').waitFor();
    await tab('已固定').waitFor();
    assert.doesNotMatch(await page.locator('body').innerText(),/v\s*2000000/);
    report.checks.push('Manual refresh updates both sources after recovery');
    const versions=page.locator('.user-script').filter({hasText:'remote-21'}).getByRole('button',{name:/版本/});
    await versions.click();
    await page.getByText(/版本列表加载失败.*格式异常/).waitFor();
    assert.doesNotMatch(await page.locator('body').innerText(),/private-diagnostic/);
    assert.equal(await versions.isEnabled(),true);
    await page.evaluate(()=>window.versionMode='empty');
    await versions.click();
    await tab('该脚本暂无可切换的版本。').waitFor();
    await page.evaluate(()=>window.versionMode='long');
    await versions.click();
    const firstVersion=page.getByRole('option').filter({hasText:'test-0'});
    assert.doesNotMatch(await firstVersion.innerText(),/创建于|1970|Invalid Date/);
    assert.match(await page.getByRole('option').filter({hasText:'test-1'}).innerText(),/创建于/);
    report.checks.push('A malformed version timestamp only hides that date, leaving other version dates visible');
    await page.locator('.arco-modal:visible .arco-pagination-item').filter({hasText:/^2$/}).click();
    await page.getByRole('option').filter({hasText:'test-9'}).click();
    const previousURL=await page.evaluate(()=>installed[0].info.code_url);
    await page.locator('.arco-modal:visible .arco-pagination-item').filter({hasText:/^1$/}).click();
    await page.getByRole('option').filter({hasText:'test-0'}).waitFor();
    await page.getByRole('button',{name:/确\s*定/}).click();
    await page.evaluate(()=>new Promise(r=>requestAnimationFrame(r)));
    assert.equal(await page.evaluate(()=>installed[0].info.code_url),previousURL);
    assert.equal(await tab('版本切换').isVisible(),true);
    report.checks.push('Confirming an empty page selection never applies a hidden choice from a different page');
    await page.locator('.arco-modal:visible .arco-pagination-item').filter({hasText:/^2$/}).click();
    await page.getByRole('option').filter({hasText:'test-9'}).click();
    await page.keyboard.press('Escape');
    await tab('版本切换').waitFor({state:'hidden'});
    await versions.click();
    await page.getByRole('option').filter({hasText:'test-0'}).waitFor();
    assert.equal(await page.getByRole('option',{selected:true}).count(),0);
    const originalLink=await page.evaluate(()=>installed[0].info.code_url);
    await page.getByRole('button',{name:/确\s*定/}).click();
    await tab('请先选择要切换的版本。').waitFor();
    assert.equal(await page.evaluate(()=>installed[0].info.code_url),originalLink);
    await page.locator('.arco-modal:visible .arco-pagination-item').filter({hasText:/^2$/}).click();
    await page.keyboard.press('Escape');
    await tab('版本切换').waitFor({state:'hidden'});
    report.checks.push('A new history dialog resets both the page and any canceled choice, and a blank confirmation changes nothing');
    await page.evaluate(()=>window.versionMode='ok');
    await versions.click();
    await tab('版本切换').waitFor();
    await page.keyboard.press('Escape');
    await tab('版本切换').waitFor({state:'hidden'});
    report.checks.push('Version failures display a safe notice, empty results stay distinct and retry opens the selector');
    await versions.click();
    const oldVersion=page.getByRole('option').filter({hasText:'1.5'});
    const confirm=page.getByRole('button',{name:/确\s*定/});
    await oldVersion.click();
    await confirm.click();
    await tab('版本切换').waitFor({state:'hidden'});
    const pinned='https://greasyfork.org/scripts/21-test/code/test.user.js?version=2018872';
    assert.equal(await page.evaluate(()=>installed[0].info.code_url),pinned);
    const previous=await page.evaluate(()=>window.forkRefresh);
    await refresh();
    await page.waitForFunction(n=>window.forkRefresh>n,previous);
    assert.equal(await page.evaluate(()=>installed[0].info.pinned_version),'1.5');
    assert.equal(await page.evaluate(()=>installed[0].info.code_url),pinned);
    const row=page.locator('.user-script').filter({hasText:'remote-21'});
    assert.match(await row.innerText(),/v\s*1\.5/);
    assert.doesNotMatch(await row.innerText(),/2018872/);
    await versions.click();
    await oldVersion.getByText(/当前版本/).waitFor();
    assert.equal(await page.evaluate(()=>installed[0].info.code_url),pinned);
    await oldVersion.click();
    await confirm.click();
    await page.getByText(/选择的版本与当前版本相同/).waitFor();
    await page.getByRole('option').filter({hasText:'最新版本'}).click();
    await confirm.click();
    await tab('版本切换').waitFor({state:'hidden'});
    assert.equal(await page.evaluate(()=>installed[0].info.code_url),'https://update.greasyfork.org/scripts/21/test.user.js');
    report.checks.push('GreasyFork keeps the original history URL and display label across refresh and re-opening until the user restores automatic updates');
    await page.evaluate(()=>installed.push({
      enable:true,url:'https://scriptcat.org/scripts/code/undefined/old.user.js',
      info:{name:'失效的旧条目',authors:[],version:'1',url:'https://scriptcat.org/script-show-page/undefined'}
    }));
    const legacy=page.locator('.user-script').filter({hasText:'local-legacy'});
    await page.evaluate(()=>installed.push({
      id:23,enable:true,url:'https://update.greasyfork.org/scripts/23/test.user.js',
      info:{name:'local-legacy',authors:[null,{name:'示例作者'}],version:'1',ratings:5080,create_time:1e20,
        update_time:new Date(new Date().getFullYear()-3,0,1).getTime()}
    }));
    await legacy.getByText('示例作者').waitFor();
    assert.match(await legacy.innerText(),/3年\s*前更新/);
    assert.match(await legacy.innerText(),/评价未知/);
    assert.doesNotMatch(await legacy.innerText(),/满分|5080|Invalid Date/);
    await page.evaluate(()=>installed.at(-1).info.review_counts={good:170,ok:155,bad:41});
    await legacy.getByText('366 条评价').hover();
    await page.locator('.arco-tooltip-content:visible').filter({hasText:'好评 170，中评 155，差评 41'}).waitFor();
    await page.mouse.move(1,1);
    await page.evaluate(()=>Object.assign(installed.at(-1).info,{create_time:1,update_time:1000}));
    assert.doesNotMatch(await legacy.innerText(),/创建|更新|1970|Invalid Date/);
    await page.evaluate(()=>Object.assign(installed.at(-1).info,{create_time:new Date("0").getTime(),update_time:true}));
    assert.doesNotMatch(await legacy.innerText(),/创建|更新|2000|Invalid Date/);
    await page.evaluate(()=>Object.assign(installed.at(-1).info,{create_time:Date.parse("2024-02-29T00:00:00Z")}));
    assert.match(await legacy.innerText(),/2024.*创建/);
    report.checks.push('Damaged legacy timestamps stay hidden until a valid field is refreshed');
    await page.evaluate(()=>installed.pop());
    report.checks.push('Malformed stored authors preserve coauthors, old weighted ratings stay hidden, and the vote tooltip updates in place');

    await tab('失效的旧条目').click();
    await tab('脚本来源链接无效，请重新搜索后打开。').waitFor();
    assert.deepEqual(await page.evaluate(()=>opened),[]);
    await page.evaluate(()=>installed.pop());
    report.checks.push('A legacy row without install counts still renders and cannot open an undefined link');
    await tab('脚本搜索').click();
    const box=page.getByPlaceholder('输入脚本名进行搜索');
    const query=async keyword=>{await box.fill(keyword);await box.press('Enter');};
    await query('OCS');
    await tab('scriptcat-OCS').waitFor();
    await tab('油叉').click();
    await page.getByText(/未能建立安全连接/).waitFor();
    assert.doesNotMatch(await page.locator('body').innerText(),/private-diagnostic/);
    await page.screenshot({path:path.join(out,'script-search-offline.png'),timeout:15000});
    report.checks.push('TLS error gives localized connectivity guidance without raw diagnostics');
    await page.getByRole('button',{name:/切换到.*脚本猫/}).click();
    await tab('scriptcat-OCS').waitFor();
    assert.equal(await page.evaluate(()=>calls.length),2);
    report.checks.push('Switching uses the other source without another request');
    await tab('油叉').click();
    await page.evaluate(()=>window.fail=false);
    await page.getByRole('button',{name:/重\s*试/}).click();
    await tab('greasyfork-OCS').waitFor();
    assert.deepEqual(await page.evaluate(()=>calls.slice(2)),[['greasyfork','OCS']]);
    report.checks.push('Retry contacts only the failed source and keeps the keyword');
    await box.press('Enter');
    await page.waitForFunction(()=>calls.length>=5);
    assert.deepEqual(await page.evaluate(()=>calls.slice(3)),[['scriptcat','OCS'],['greasyfork','OCS']]);
    report.checks.push('Enter refreshes an unchanged keyword once per source');
    await query('429');
    await page.getByText(/限流.*429.*稍后重试.*切换搜索来源/).waitFor();
    await query('403');
    await page.getByText(/来源拒绝访问.*403.*切换搜索来源/).waitFor();
    assert.doesNotMatch(await page.locator('body').innerText(),/private-diagnostic/);
    report.checks.push('HTTP 429 and 403 distinguish rate limits from refused requests and offer switching');
    await query('old');
    await page.waitForFunction(()=>typeof window.finishOld==='function');
    await query('new');
    await tab('greasyfork-new').waitFor();
    await page.evaluate(()=>window.finishOld());
    await page.evaluate(()=>new Promise(requestAnimationFrame));
    assert.equal(await tab('greasyfork-new').isVisible(),true);
    report.checks.push('A stale response cannot replace a more recent result');
    await query('none');
    await page.locator('.arco-empty-description:visible').filter({hasText:/^暂无数据$/}).first().waitFor();
    assert.equal(await page.getByRole('button',{name:/重\s*试/}).count(),0);
    report.checks.push('No matches and network failure have separate states');
    await tab('脚本猫').click();
    await query('mixed');
    await page.getByText(/已忽略 2 条编号、名称或版本信息异常/).waitFor();
    assert.equal(await tab('无效脚本').count(),0);
    assert.equal(await tab('无版本脚本').count(),0);
    const updated=page.locator('.user-script').filter({hasText:'OCS 网课助手'});
    assert.match(await updated.innerText(),/2小时\s*前更新/);
    assert.match(await updated.innerText(),/⭐4\.68/);
    assert.doesNotMatch(await updated.innerText(),/创建|NaN|Invalid Date/);
    report.checks.push('ScriptCat displays an independent update timestamp and skips entries missing a version');
    assert.doesNotMatch(await page.locator('.user-script').filter({hasText:'跨来源同号脚本'}).innerText(),/创建|更新|1970|Invalid Date/);
    report.checks.push('Boolean timestamps from ScriptCat do not invent dates or discard the script');
    await tab('OCS 网课助手').click();
    assert.deepEqual(await page.evaluate(()=>opened),['https://scriptcat.org/script-show-page/367']);
    const addButton=name=>page.locator('.user-script').filter({hasText:name}).getByRole('button',{name:/添加/});
    assert.equal(await addButton('旧格式脚本').isDisabled(),true);
    assert.equal(await addButton('跨来源同号脚本').isEnabled(),true);
    await addButton('OCS 网课助手').click();
    assert.equal(await addButton('OCS 网课助手').isDisabled(),true);
    const defaults=await page.evaluate(()=>{
      const installedRow=installed.at(-1), snapshot=JSON.stringify(installedRow);
      installedRow.enable=false;
      installedRow.info.code_url+='?version=5.10.6';
      installed.pop();
      return snapshot;
    });
    await addButton('OCS 网课助手').click();
    assert.equal(await page.evaluate(()=>JSON.stringify(installed.at(-1))),defaults);
    report.checks.push('A cached search result keeps automatic installation and its original download URL');
    assert.equal(await addButton('跨来源同号脚本').isEnabled(),true);
    await page.locator('.arco-message').first().waitFor({state:'hidden'});
    await tab('跨来源同号脚本').hover();
    await page.screenshot({path:path.join(out,'scriptcat-selection.png'),animations:'disabled',timeout:15000});
    await addButton('跨来源同号脚本').click();
    assert.deepEqual(await page.evaluate(()=>installed.map(s=>s.id)),[21,22,367,21]);
    report.checks.push('The shipped ScriptCat mapper opens /367, handles old IDs and disables only the matching source and ID');
    await query('invalid');
    await page.getByText(/脚本编号缺失、无效或不一致/).waitFor();
    assert.equal(await tab('无效脚本').count(),0);
    assert.deepEqual(await page.evaluate(()=>installed.map(s=>s.id)),[21,22,367,21]);
    report.checks.push('Mixed results keep valid scripts and warn about skipped IDs, and wholly invalid results show an explicit error');
    assert.deepEqual(report.unexpected,[]);assert.deepEqual(report.errors,[]);
    report.passed=true;
  }finally{
    await browser.close();
    fs.writeFileSync(path.join(out,'script-search.json'),JSON.stringify(report,null,2));
    console.log(JSON.stringify(report));
  }
})().catch(err=>{console.error(err);process.exitCode=1;});
