function create(rules){
 'use strict';
 const tests=Object.fromEntries(['action','materials','personalMedia','capture','questionCues','negativeRequirement','directive','bareUpload','destination','hardQuestion'].map(key=>[key,new RegExp(rules[key],'i')]));
 function reason(title,type){
  if(['single','multiple','judgement'].includes(type))return '';
  const text=String(title||'').replace(/<[^>]*>/g,' ').replace(/&(?:nbsp|amp|lt|gt|quot);/gi,' ').normalize('NFKC')
   // An explicit destination continues the same instruction across a comma.
   // Keep its report/material context without joining unrelated sentences.
   .replace(new RegExp(rules.uploadContinuation,'gi'),' ');
  const clauses=text.split(/[。；;?!！？\n，,]+|(?:但是|但)(?=请|务必|必须|需要|须)/);
  const parts=clauses.flatMap(value=>{
   const question=tests.questionCues.exec(value),action=tests.action.exec(value);
   return !tests.hardQuestion.test(value)&&question&&action&&question.index<action.index?value.split(/并(?=上传|上载|提交|上交)/):[value];
  });
  for(const part of parts.map(value=>value.replace(/\s+/g,' ').trim())){
   const action=tests.action.exec(part);if(!action||tests.negativeRequirement.test(part))continue;
   if(!tests.materials.test(part)&&!tests.personalMedia.test(part)&&!tests.capture.test(part))continue;
   const directive=tests.directive.test(part.slice(0,action.index));
   const question=tests.questionCues.exec(part);
   // A knowledge question before the action remains answerable. An explicit
   // upload command is not cancelled by a later request to explain the report.
   if(question&&(!directive||question.index<action.index))continue;
   if(directive||tests.bareUpload.test(part)||tests.capture.test(part)&&tests.destination.test(part))return rules.reason;
  }
  return '';
 }
 return {reason};
}
const rules=require('./manual-materials.json');
module.exports={...create(rules),browserSource:()=>`globalThis.XBTManualMaterials=(${create.toString()})(${JSON.stringify(rules)});\n`};
