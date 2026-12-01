'use strict';
const rules=require('./ai-study-prompts.json');
const {normalize}=require('./enrollment-year.js');
function studentDescription(year,today=new Date()){
 year=normalize(year,today.getFullYear());if(year===null)return '大学生';
 const grade=Math.max(1,today.getFullYear()-(today.getMonth()<8?1:0)-year+1);
 return grade<=5?'大'+'一二三四五'[grade-1]+'学生':`入学第${grade}年的大学生`;
}
function buildPrompt(question,enrollmentYear,today){
 const type=rules.types[question.type];if(!type)throw Error('unsupported_ai_question_type');
 const task=question.taskKind==='discussion'&&question.type==='short'?'discussion':'question';
 const course=String(question.courseName||'当前课程').trim().slice(0,500)||'当前课程';
 return [
  `我是一名${studentDescription(enrollmentYear,today)}，这是[${course}]课上的${task==='discussion'?'讨论题':'题目'}。`,
  ...rules[task],`题目类型：${type.label}`,'题干：'+question.title,
  ...(question.type==='completion'?[`填空数量：${question.blankCount||1} 个`]:[]),
  ...(question.options?.length?['选项：',...question.options.map(o=>o.label+'. '+o.text)]:[]),
  '作答要点：',type.format,...rules.output
 ].join('\n');
}
module.exports={buildPrompt,studentDescription};
