'use strict';
function parts(value){
 const match=typeof value==='string'&&/^(\d{1,6})\.(\d{1,6})\.(\d{1,6})(?:\(([1-9]\d{0,4})\))?$/.exec(value);
 if(!match||Number(match[4]||0)>65535)throw Error('更新版本格式无效');
 return match.slice(1).map(n=>Number(n||0));
}
function display(metadata){
 const version=metadata.version;parts(version);
 const revision=metadata.updateRevision??0;
 if(!/^\d+\.\d+\.\d+$/.test(version)||!Number.isInteger(revision)||revision<0||revision>65535)throw Error('版本内更新编号无效');
 return version+(revision?'('+revision+')':'');
}
function newer(a,b){const x=parts(a),y=parts(b);for(let i=0;i<4;i++)if(x[i]!==y[i])return x[i]>y[i];return false;}
module.exports={parts,display,newer};
