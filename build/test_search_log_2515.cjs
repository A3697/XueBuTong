'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{createSearchLogger,forAccount}=require('../src/fusion/search-log.cjs');
test('search states have distinct human-readable categories and appropriate severity',()=>{
 const out=[],log=createSearchLogger({write:(...x)=>out.push(x),sourceName:()=> '测试题库'});
 for(const [code,level,word]of [['soutijiang_login_required','WARN','登录失效'],['soutijiang_answer_restricted','WARN','权益受限'],['soutijiang_verification_required','WARN','需要验证'],['soutijiang_daily_exhausted','INFO','额度耗尽'],['soutijiang_accounts_unavailable','INFO','暂时跳过'],['soutijiang_network_error','WARN','网络异常'],['soutijiang_response_invalid','ERROR','响应异常'],['soutijiang_timeout','WARN','请求超时']]){
  log({event:'method_error',source:'soutijiang',code});const row=out.at(-1);assert.equal(row[0],level);assert(row[1].includes('['+word+']'));
 }
 log({event:'answer',source:'soutijiang'});assert.match(out.at(-1)[1],/\[命中\]/);
 log({event:'miss',source:'soutijiang'});assert.match(out.at(-1)[1],/\[无答案\].*明确未命中/);
 log({event:'request_error',code:'search_incomplete_due_to_errors'});assert.match(out.at(-1)[1],/本题未解答.*不执行随机补答/);assert(!out.at(-1)[1].includes('搜题停止'));
});
test('repeated errors are merged; changes and recovery log immediately without hiding accounts',()=>{
 let now=0;const out=[],log=createSearchLogger({write:(...x)=>out.push(x),clock:()=>now,sourceName:()=> '搜题酱'}),event={event:'method_error',source:'soutijiang',code:'soutijiang_accounts_unavailable'};
 for(let i=0;i<30;i++)log(event);assert.equal(out.length,1);now=300000;log(event);assert.equal(out.length,2);assert.match(out[1][1],/29 次/);
 log({event:'answer',source:'soutijiang'});log(event);assert.equal(out.length,4);
 log({...event,code:'soutijiang_login_required'});assert.equal(out.length,5);
 const controller={appendLog:(...x)=>out.push(x)};forAccount(controller,'A')({...event});forAccount(controller,'B')({...event});assert.equal(out.length,7);
});
test('logs exclude raw upstream error text and invalid codes',()=>{
 const out=[],log=createSearchLogger({write:(_,m)=>out.push(m),sourceName:()=> '题库'});
 log({event:'method_error',code:'https://secret.invalid/?key=private',message:'sk-private password cookie'});
 assert(out[0].includes('unknown_error'));assert(!/secret|private|password|cookie/.test(out[0]));
});
