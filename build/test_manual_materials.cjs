'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const manual=require('../src/fusion/manual-materials.js'),adapter=require('../src/fusion/ocs-enhancement.cjs'),root=path.resolve(__dirname,'..');
const cases=[
 ['请问将实验报告扫描，上传到答案栏需要什么步骤？',false],
 ['请估算实验报告扫描后上传到答案栏需要的时间。',false],
 ["请将签好的实验报告扫描，并上传到答案栏中。",true],
 ["请将签好的实验报告扫描，请上传到答案栏中。",true],
 ["请不要上传实验报告，请回答霍尔效应的原理",false],
 ["请勿上传实验报告，请回答霍尔效应的原理",false],
 ["请阅读老师上传的实验报告，分析实验误差",false],
 ["请根据已经上传的实验报告分析实验误差",false],
 ["请说明老师上传的实验报告包含哪些内容",false],
 ['确认每页实验报告页脚签好姓名和学号、授课教师盖章，然后将写好实验报告扫描上传答案栏',true],
 ['请同学们确认每页实验报告页脚处均已签好姓名和学号，并且授课教师已经盖章。然后将写好的实验报告扫描，上传到答案栏中。',true],
 ['请将签好姓名的实验报告扫描，上传到答案栏中。',true],
 ['请将写好的实验报告扫描\n上传到答案栏中。',true],
 ['如何将实验报告扫描，上传到答案栏？',false],
 ['请说明将实验报告扫描，上传到答案栏的步骤',false],
 ['请描述将实验报告扫描，上传到答案栏的方法',false],
 ['无需上传实验报告，上传到答案栏的仅是计算结果',false],
 ['请上传本人实验报告（PDF）',true],['请扫描签字盖章后的实验报告并上传附件',true],
 ['请上传你本人的照片',true],['请将个人作品上传答案栏',true],['录制自己的演讲视频并上传',true],
 ['请将手写答案拍照上传',true],['请提交本人的实验报告扫描件作为附件',true],
 ['霍尔效应是什么？请上传实验报告。',true],['<p>请上传本人&nbsp;实验报告</p>',true],
 ['请上传本人实验报告并说明如何计算误差',true],['请上传实验报告，并回答为什么存在实验误差',true],
 ['请上传本人实验报告，填写空白项（ ）',true],['无需上传证件，但请上传签字后的实验报告',true],
 ['请计算结果并上传实验报告',true],['上传本人实验报告（PDF）',true],
 ['请简述结果并上传本人实验报告',true],['请将计算机实验报告上传答案栏',true],
 ['简述霍尔效应的原理',false],['如何上传实验报告？',false],['请说明实验报告上传的步骤',false],
 ['为什么实验报告需要签名盖章后上传？',false],['上传实验报告需要哪些步骤？',false],
 ['解释扫描件上传失败的原因',false],['请描述实验报告上传的方法',false],
 ['无需上传实验报告，请回答霍尔效应的原理',false],['禁止上传本人证件',false],
 ['请提交霍尔效应的计算结果',false],['请结合本人经历谈谈对课程的理解',false],
 ['请根据附件中的实验数据计算载流子浓度',false],['请阅读实验报告，回答下列问题',false],
 ['上传实验报告使用的格式是____',false],['实验报告是否必须上传？',false],
 ['请简述上传个人作品的流程',false],['请上传实验报告','single',false],
 ['上传一份实验报告耗时60秒，求传输速度',false],['上传100MB实验报告用了20秒，计算平均速率',false],
 ['简述签名并上传实验报告的流程',false],['为什么要签名并上传实验报告？',false],
 ['请计算上传100MB实验报告所需时间',false],['请写出上传实验报告的操作流程',false],
 ['请上传实验报告','multiple',false],['请上传实验报告','judgement',false]
];
for(const [title,...rest] of cases){const expected=rest.at(-1),type=rest.length===2?rest[0]:'completion';test('manual material rule: '+title+' / '+type,()=>assert.equal(Boolean(manual.reason(title,type)),expected));}
test('browser helper matches Node helper and contains the same shared rules',()=>{
 const sandbox={};vm.runInNewContext(manual.browserSource(),sandbox);
 for(const [title,...rest] of cases){const type=rest.length===2?rest[0]:'completion';assert.equal(sandbox.XBTManualMaterials.reason(title,type),manual.reason(title,type));}
});
for(const version of ['5.4.0','5.4.2','5.6.5','5.6.8'])test('manual guards compose against immutable OCS '+version,()=>{
 const bytes=fs.readFileSync(path.join(__dirname,'fixtures/ocs-'+version+'.upstream.user.js'));
 const original=adapter.hash(bytes),on=adapter.compose(bytes,{root,enhanced:true}),off=adapter.compose(bytes,{root,enhanced:false});
 assert.equal(adapter.hash(bytes),original);assert.equal(on.revision,JSON.parse(fs.readFileSync(path.join(root,'assets/defaults/ocs-adapter.json'),'utf8')).revision);
 assert(on.code.includes('ctx.fusionManualRequired = manualReason'));assert(on.code.includes('!curr.ctx?.fusionManualRequired'));
 assert(!off.code.includes('XBTManualMaterials'));assert(!off.code.includes('fusionManualRequired'));
});
module.exports={cases};
