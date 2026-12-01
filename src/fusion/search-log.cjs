'use strict';
// Fixed descriptions only: never copy upstream error text, credentials or URLs.
const states={
 soutijiang_login_required:['WARN','登录失效','请重新扫码登录'],
 soutijiang_answer_restricted:['WARN','权益受限','官方未开放本次答案，请检查账号权益'],
 soutijiang_verification_required:['WARN','需要验证','请在官方界面处理验证或限制'],
 soutijiang_daily_exhausted:['INFO','额度耗尽','官方已明确当日额度耗尽，今日跳过'],
 soutijiang_accounts_unavailable:['INFO','暂时跳过','账号异常待处理，继续其他可用搜题方式'],
 soutijiang_accounts_disabled:['INFO','未启用','没有启用的搜题酱账号'],
 soutijiang_methods_disabled:['INFO','未启用','截图搜题和自动答题均已关闭'],
 soutijiang_session_unavailable:['WARN','连接断开','辅助窗口不可用，请重新登录'],
 soutijiang_timeout:['WARN','请求超时','本次未取得答案，继续后续搜题方式'],
 soutijiang_network_error:['WARN','网络异常','本次请求失败，继续后续搜题方式'],
 soutijiang_request_failed:['WARN','请求失败','本次请求未完成，继续后续搜题方式'],
 soutijiang_response_invalid:['ERROR','响应异常','返回结构不符合预期，未将其视为无答案'],
 soutijiang_response_incomplete:['WARN','响应不完整','连接提前结束，未将其视为无答案'],
 soutijiang_extension_incompatible:['ERROR','扩展不兼容','官方扩展接口已变化，需检查适配'],
 soutijiang_answer_invalid:['WARN','答案无法匹配','未采用无法可靠对应题目的答案'],
 soutijiang_answer_unavailable:['WARN','AI 未给出答案','已接收完整回复，但没有可用答案；继续后续搜题方式'],
 soutijiang_answer_ambiguous:['WARN','答案有冲突','未采用相互冲突的答案'],
};
function describeError(code){return states[code]||['WARN','查询异常','继续检查后续搜题方式'];}
function createSearchLogger({write,sourceName=id=>id,clock=Date.now}){
 const last=new Map();
 return event=>{
  let level,message,status;
  const source=String(sourceName(event.source)||'搜题'),code=/^[a-z0-9_]{1,80}$/i.test(event.code||'')?event.code:'unknown_error';
  if(event.event==='answer'){level='INFO';status='answer';message='[命中] '+source+' 已返回可用答案。';}
  else if(event.event==='miss'){level='INFO';status='miss';message='[无答案] '+source+' 明确未命中，继续下一种搜题方式。';}
  else if(event.event==='method_error'){const details=describeError(code);level=details[0];status=code;message='['+details[1]+'] '+source+'：'+details[2]+'（'+code+'）。';}
  else if(event.event==='request_error'){
   level='WARN';status=code;
   message=code==='search_incomplete_due_to_errors'?'[本题未解答] 存在不可用或异常的搜题方式，本题未取得可靠答案，不执行随机补答；后续任务继续。':code==='all_search_methods_disabled'?'[未配置] 没有启用的搜题方式，本题暂不自动答题。':'[本题未解答] 请求未完成（'+code+'），请查看前面的分类记录。';
  }else return;
  const key=event.event==='request_error'?'request':event.source||'search',previous=last.get(key),now=clock();
  // Hits and misses describe each question; identical failure/skip messages
  // are merged for five minutes. A successful response clears suppression.
  if(event.event==='answer'||event.event==='miss'){last.delete(key);last.delete('request');}
  else if(previous?.status===status&&now-previous.at<300000){previous.count++;return;}
  else{if(previous?.count)message+='（此前相同状态另有 '+previous.count+' 次，已合并）';last.set(key,{status,at:now,count:0});}
  write(level,message);
 };
}
const loggers=new WeakMap();
function forAccount(controller,uid,sourceName){
 let accounts=loggers.get(controller);if(!accounts){accounts=new Map();loggers.set(controller,accounts);}
 if(!accounts.has(uid))accounts.set(uid,createSearchLogger({write:(level,message)=>controller.appendLog?.(uid,level,message),sourceName}));
 return accounts.get(uid);
}
module.exports={createSearchLogger,describeError,forAccount};
