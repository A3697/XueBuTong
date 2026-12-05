'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
// Chrome's background-mode switch no longer controls extension persistence.
// Apply the profile preference before launch, preserving every other setting.
function disableBackgroundMode(profile){
 for(let current=path.resolve(profile);;current=path.dirname(current)){
  const stat=fs.lstatSync(current);if(stat.isSymbolicLink()||!stat.isDirectory())throw Error('浏览器配置目录无效');
  if(path.dirname(current)===current)break;
 }
 const file=path.join(profile,'Local State');let original,state={};
 try{const stat=fs.lstatSync(file);if(!stat.isFile()||stat.isSymbolicLink())throw Error('浏览器配置文件无效');original=fs.readFileSync(file,'utf8');state=JSON.parse(original);}catch(error){if(error.code!=='ENOENT')throw error;}
 if(!state||typeof state!=='object'||Array.isArray(state)||(state.background_mode!==undefined&&(!state.background_mode||typeof state.background_mode!=='object'||Array.isArray(state.background_mode))))throw Error('浏览器配置格式无效');
 if(state.background_mode?.enabled===false)return false;
 state.background_mode={...state.background_mode,enabled:false};
 if(original!==undefined){try{fs.writeFileSync(file+'.xuebutong-background-backup',original,{encoding:'utf8',flag:'wx'});}catch(error){if(error.code!=='EEXIST')throw error;}}
 const temporary=file+'.tmp-'+crypto.randomBytes(6).toString('hex');
 try{fs.writeFileSync(temporary,JSON.stringify(state),{encoding:'utf8',flag:'wx'});fs.renameSync(temporary,file);}finally{if(fs.existsSync(temporary))fs.unlinkSync(temporary);}
 return true;
}
module.exports={disableBackgroundMode};
