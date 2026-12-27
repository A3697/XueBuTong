'use strict';
const crypto=require('node:crypto');
function canonical(value){if(Array.isArray(value))return value.map(canonical);if(value&&typeof value==='object')return Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])]));return value;}
const fingerprint=value=>crypto.createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
// Compare effective values, not revisions or encrypted bytes. No secret leaves main.
function loginSnapshot(controller,uid){
 const p=controller.base(uid);
 return {identity:fingerprint([p.loginKind||'none',p.username,controller.plainSecret(uid,'password'),p.schoolId,p.loginUnit||''])};
}
function snapshot(controller,uid){
 const s=controller.getSettings({uid});
 return {
  browser:fingerprint([s.browserScript,s.ocsEnhancementsEnabled]),
  identity:fingerprint([s.loginKind,s.username,s.password,s.schoolId,s.loginUnit]),
  starMode:s.starEnhancementsEnabled,
  star:fingerprint([s.enrollmentYear,s.clientEnvironment,s.ai.baseUrl,s.ai.model,s.ai.type,controller.aiConfigurations(uid),controller.bankConfig(uid).json,controller.plainSecret(uid,'xingchanBankKey'),s.searchMethods,s.soutijiangEnabled,s.soutijiangMethods]),
  answers:fingerprint(s.answerSettings)
 };
}
function affected(before,after,{answerSettingsApplied=false,enhanced=true}={}){
 const modes=[];
 if(before.browser!==after.browser)modes.push('browser');
 if(before.identity!==after.identity||before.starMode!==after.starMode||enhanced&&(before.star!==after.star||before.answers!==after.answers&&!answerSettingsApplied))modes.push('xingchan');
 return modes;
}
module.exports={snapshot,loginSnapshot,affected};
