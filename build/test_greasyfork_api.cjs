'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {getScriptData}=require('../src/ocs-app/lib/src/greasyfork-api.js');
const base='https://api.greasyfork.org/zh-CN/scripts';
const search=base+'.json?q=private_keyword&page=1',info=base+'/245.json',history=base+'/245/versions.json';
const script={id:245,version:'1.0',name:'Example',code_url:'https://update.greasyfork.org/example.user.js'};
function fixture(...outcomes) {
    const calls=[],logs=[];
    const axios={get:async(url,options)=>{
        calls.push({url,options});
        assert(outcomes.length,'unexpected retry');
        const next=outcomes.shift();
        if(next instanceof Error)throw next;
        return {data:next};
    }};
    return {calls,logs,run:(url=search,options={timeout:15000})=>getScriptData(axios,url,options,m=>logs.push(m))};
}
const reset=()=>Object.assign(Error('Client network socket disconnected before secure TLS connection was established'),{code:'ECONNRESET'});

test('Greasy Fork search reconnects after a reset without repeating unrelated requests or leaking query text',async()=>{
    const f=fixture(reset(),[script]);
    assert.deepEqual(await f.run(),[script]);
    assert.equal(f.calls.length,2);
    assert.equal(f.calls[1].url,search);
    assert.equal(f.calls[1].options.httpsAgent.options.keepAlive,false);
    for(const {options} of f.calls){
        assert.equal(options.proxy,false);
        assert.equal(options.maxRedirects,0);
        assert.notEqual(options.httpsAgent?.options.rejectUnauthorized,false);
        assert.ok(options.timeout>0&&options.timeout<=15000);
    }
    assert.match(f.logs[0],/ECONNRESET pre-TLS .*retry/);
    assert.doesNotMatch(f.logs.join(),/private_keyword/);
});
test('persistent handshake failure stops at three attempts and identifies the last stage',async()=>{
    const f=fixture(reset(),reset(),reset());
    await assert.rejects(f.run(info),/ECONNRESET pre-TLS.*3 次/);
    assert.equal(f.calls.length,3);
    assert.notEqual(f.calls[1].options.httpsAgent,f.calls[2].options.httpsAgent);
    assert.equal(f.logs.length,3);
    assert.match(f.logs.at(-1),/stopped/);
});
test('TLS authentication failures and HTTP responses including 403 and 429 never retry',async()=>{
    for(const err of [{code:'UNABLE_TO_VERIFY_LEAF_SIGNATURE'},{code:'CERT_HAS_EXPIRED'},
        {code:'ERR_TLS_CERT_ALTNAME_INVALID'},...([403,429,503].map(status=>({code:'ECONNRESET',response:{status}})))]){
        const f=fixture(Object.assign(Error('connection'),err));
        await assert.rejects(f.run(),new RegExp(err.response?.status||err.code));
        assert.equal(f.calls.length,1);
    }
});
test('valid empty result differs from an invalid payload, wrong ID or HTML error',async()=>{
    for(const [url,data] of [[search,[]],[search,[script]],[info,script],[history,[{version:'2.1'}]]]){
        assert.deepEqual(await fixture(data).run(url),data);
    }
    for(const [url,data] of [[search,{}],[search,[{}]],[search,'<html>'],[info,{...script,id:123}],[history,{}],[history,[null]]]){
        const f=fixture(data);
        await assert.rejects(f.run(url),/BAD_RESPONSE/);
        assert.equal(f.calls.length,1);
    }
});
test('one official canonical version redirect is followed under the same deadline',async()=>{
    const calls=[],location=base+'/245-ocs-%E7%BD%91/versions.json';
    const axios={get:async(url,options)=>{
        calls.push({url,options});
        if(url===history){
            assert.equal(options.validateStatus(301),true);
            return {status:301,headers:{location}};
        }
        return {status:200,data:[{version:'1'}]};
    }};
    assert.deepEqual(await getScriptData(axios,history),[{version:'1'}]);
    assert.deepEqual(calls.map(c=>c.url),[history,location]);
    assert.equal(calls[1].options.signal,calls[0].options.signal);
    assert.equal(calls[1].options.maxRedirects,0);
});
test('reject cross-origin, insecure, different-script and different-endpoint redirects',async()=>{
    for(const location of ['https://example.org/zh-CN/scripts/245-x/versions.json',
        'http://api.greasyfork.org/zh-CN/scripts/245-x/versions.json',
        '/zh-CN/scripts/245-x.json','/zh-CN/scripts/999-x/versions.json',undefined]){
        let requests=0;
        const axios={get:async()=>{requests++;return {status:301,headers:{location}}}};
        await assert.rejects(getScriptData(axios,history),/INVALID_REDIRECT/);
        assert.equal(requests,1);
    }
});
test('shorter caller deadline also covers connection establishment and retry sleeps',async()=>{
    const f=fixture(reset());
    await assert.rejects(f.run(search,{timeout:100}),/1 次/);
    assert.equal(f.calls.length,1);
    let requests=0;
    const axios={get:(_,config)=>new Promise((_,reject)=>{
        requests++;config.signal.addEventListener('abort',()=>reject(Error('cancelled')),{once:true});
    })};
    await assert.rejects(getScriptData(axios,search,{timeout:70}),/超时/);
    assert.equal(requests,1);
});
test('version history reuses only its original URL after a temporary DNS failure',async()=>{
    const f=fixture(Object.assign(Error('DNS'),{code:'EAI_AGAIN'}),[{version:'1'}]);
    assert.deepEqual(await f.run(history),[{version:'1'}]);
    assert.deepEqual(f.calls.map(c=>c.url),[history,history]);
});
test('other hosts, non-HTTPS, script downloads and configured calls keep original semantics',async()=>{
    for(const url of [search.replace('api.greasyfork.org','api.greasyfork.org.example'),search.replace('https:','http:'),
            'https://scriptcat.org/','https://api.greasyfork.org/zh-CN/scripts/245.user.js',search]){
        const f=fixture(reset());
        const config=url===search?{headers:{Accept:'application/json'}}:{timeout:15000};
        await assert.rejects(f.run(url,config),/Client network socket/);
        assert.equal(f.calls[0].options,config);
        assert.equal(f.calls.length,1);
        assert.equal(f.logs.length,0);
    }
});

test('mixed metadata keeps valid records and the position of invalid rows for renderer notices', async () => {
    const good = {version:'2.1'};
    assert.deepEqual(await fixture([{},script,null]).run(search), [null,script,null]);
    assert.deepEqual(await fixture([good,{},good]).run(history), [good,null,good]);
    await assert.rejects(fixture([null,good]).run(history), /BAD_RESPONSE/);
    await assert.rejects(fixture([{},null]).run(search), /BAD_RESPONSE/);
});
