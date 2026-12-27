'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const EXTENSION_ID='egfkhocobmgeafdbjbphhfdfbmlobgdc';
const SUPPORTED_VERSION='1.17.6';

// The official PC package is verified offline. These exact background/options
// bundles were exercised in test_soutijiang_official_protocol.cjs (SolveExercise,
// the SSE router, session helpers and login). The browser also depends on the
// Sidebar's private Parcel modules and the Chaoxing content scripts. Never load
// scripts or follow filenames supplied by the installed manifest to probe them.
const modules=[
 {id:'background',label:'自动答题与截图通道',files:{
  'static/background/index.js':'f8e4a30f3d55cf6b103884fe255732e33e1bf32a2f3228d67236dcfd0d06cacc',
 }},
 {id:'options',label:'扫码登录与截图模块',files:{
  'options.html':'1747d017eefce2152e5cff10f516609622fbe85116d2e4d0f67d32e72eb4a814',
  'options.2a742e8f.js':'17bccdd0ba5f7c729bef5224b037e3d38ed8a91486b9865dfdca365c7f3a6de1',
  'options.6978c09e.css':'53462c671cb7210c01ccc790792eec8ac6356a63ad9f0e65e509793ef3b9f482',
  'tabs/index.c9a1637f.css':'54bdf485e6e7b410e934fb72078f1db01f86c98171484d74241a04c6f0882b2b',
  'uName.3d4f3d22.js':'28862918ffcebb6f57f283a5c2ca595658ddfda2394fe352f21bc8135e9e20cb',
  'uName.687ff341.js':'d59396eaba79c012c17eb239ddd38cf980126e39f801a33e505062acb7e7d7be',
 }},
 {id:'browser',label:'浏览器作业与换号',files:{
  'main.7ee886d8.js':'1029d4756feb511d153e47438da1f6ce2e0a22dbfcd443fe955717cc402f7816',
  'SideBar.d70b0916.js':'b9af93c35ea42c74796f2248381f9ef6ed5eb47eea3b40c01f34ca3e9c4885b0',
  'SideBar.45e5288b.css':'9fc60a7b4fda2b1389cb280b2ae8b2947e052f112c688568131e5862b6fce688',
 }},
 {id:'course',label:'课程与题目识别',files:{
  'cx.0d72b60b.js':'b21bb018d467eb139f899b36570f5ebd01a07ace069d1912463975d15ed387ec',
  'brushCx.ac53035b.js':'ba52fea6917bcd2257f4855b2debe83570d4905577eaf9e7b3085ab56bacb57f',
  'cxExam.4968e635.js':'350357b48f0fd8a76413c89d7edcb88ba2d159a649bd5e2be9acf8657e2ba292',
  'lib/TyprMd5.js':'04c4a84aacb9da4df12ba40b9d4ad515bafe6d30e4627438636edb670b755795',
  'welearn_media_policy.82e7065c.js':'9e54d8451b2762a0c520a925adfc47e17ed0a89780fc22ea616cbdabd153ddea',
  'welearn_frame.49ad4d65.js':'f24b9a4e68e6f8f9a0cc4446baf3a6d7365fd49632116d78b772b2efdb31e142',
  'zhsIndex.8b2f903d.js':'b3111d2d3c4a9e594c10dfda39e0edaf23a61e15fc2445a013bb26d046ab2576',
 }},
];
const checks=[
 ['manifest','安装清单'],['identity','扩展身份'],['version','适配版本'],['entries','权限与入口'],
 ...modules.map(m=>[m.id,m.label])
];
const digest=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
function extensionId(key){
 if(typeof key!=='string'||!key||key.length>8192)return '';
 const bytes=Buffer.from(key,'base64');
 if(bytes.toString('base64')!==key)return '';
 return digest(bytes).slice(0,32).replace(/[0-9a-f]/g,n=>String.fromCharCode(97+parseInt(n,16)));
}
function validEntries(m){
 const has=(a,s)=>Array.isArray(a)&&a.includes(s);
 const scripts=m.content_scripts;
 if(m.background?.service_worker!=='static/background/index.js'||m.options_ui?.page!=='options.html'
    ||!['storage','scripting','cookies','tabs'].every(p=>has(m.permissions,p))
    ||!has(m.host_permissions,'<all_urls>')||!Array.isArray(scripts))return false;
 const required=[
  ['cx.0d72b60b.js','https://*.chaoxing.com/*'],['cx.0d72b60b.js','https://*.xuexitong.com/*'],
  ['main.7ee886d8.js','<all_urls>'],['SideBar.d70b0916.js','<all_urls>'],
  ['welearn_media_policy.82e7065c.js'],['welearn_frame.49ad4d65.js'],['zhsIndex.8b2f903d.js']
 ];
 return scripts.some(s=>has(s?.js,'SideBar.d70b0916.js')&&has(s.css,'SideBar.45e5288b.css'))&&
  required.every(([file,site])=>scripts.some(s=>has(s?.js,file)&&(!site||has(s.matches,site))))&&
  scripts.every(s=>Array.isArray(s?.js)&&s.js.every(f=>required.some(([file])=>file===f)));
}

// One installation per process. A polling UI can call view() many times per
// account. Reuse immutable diagnostics while every file and parent is unchanged.
let last;
function stamp(file){
 try{
  const stat=fs.lstatSync(file,{bigint:true,throwIfNoEntry:false});
  if(!stat)return 'missing';
  if(stat.isSymbolicLink()||(!stat.isFile()&&!stat.isDirectory()))return 'invalid';
  if(stat.isDirectory())return 'dir:'+stat.ino;
  return stat.size+':'+stat.mtimeNs+':'+stat.ctimeNs+':'+stat.ino;
 }catch{return 'invalid';}
}
function inspectExtension(root,{force=false}={}){
 const directory=path.resolve(root);
 if(!force&&last?.directory===directory&&last.files.every(([file,was])=>stamp(file)===was))return last.result;
 const files=new Map();
 function track(file){
  if(!files.has(file))files.set(file,stamp(file));
  return files.get(file);
 }
 function read(relative,max=16*1024*1024){
  let file=directory;
  for(const part of relative.split('/')){
   const parent=track(file);
   if(!parent.startsWith('dir:'))return parent==='missing'?null:false;
   file=path.join(file,part);
  }
  const state=track(file);
  if(state==='missing')return null;
  const size=Number(state.split(':')[0]);
  if(!(size>0&&size<=max))return false;
  try{return fs.readFileSync(file);}catch{return false;}
 }
 let version='';
 const rows=checks.map(([id,label])=>({id,label,ok:null,message:'未检查'}));
 function mark(id,ok,message){
  const row=rows.find(item=>item.id===id);
  Object.assign(row,{ok,message});
  return row;
 }
 function finish(status,message){
  const result=Object.freeze({directory,installed:status!=='missing',version,supportedVersion:SUPPORTED_VERSION,
   compatible:status==='compatible',status,message,checkedAt:new Date().toISOString(),checks:Object.freeze(rows.map(Object.freeze))});
  last={directory,files:[...files],result};
  return result;
 }
 function reject(id,status,message){
  mark(id,false,message);
  return finish(status,message);
 }
 const bytes=read('manifest.json',256*1024);
 if(bytes===null)return reject('manifest','missing','未找到搜题酱安装清单，请在应用中心安装官方扩展');
 let m;
 try{if(bytes)m=JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/,''));}catch{}
 if(typeof m?.version!=='string'||!/^\d{1,5}(?:\.\d{1,5}){1,3}$/.test(m.version))
  return reject('manifest','invalid','搜题酱清单缺失版本号、不可读或已损坏，请重新安装官方扩展');
 version=m.version;
 mark('manifest',true,'安装清单可读');
 if(m.manifest_version!==3||extensionId(m.key)!==EXTENSION_ID)
  return reject('identity','incompatible','搜题酱扩展标识或清单格式不匹配，请核对官方安装来源');
 mark('identity',true,'扩展标识与 Manifest V3 格式匹配');
 if(version!==SUPPORTED_VERSION)
  return reject('version','unsupported','搜题酱 '+version+' 尚未验证，当前已适配 '+SUPPORTED_VERSION);
 mark('version',true,'已适配 '+version);
 const entriesOk=validEntries(m);
 mark('entries',entriesOk,entriesOk?'后台、登录页、内容脚本和必要权限齐全':'搜题酱入口或必要权限与已适配版本不一致');
 for(const {id,files:expected} of modules){
  let issue='';
  for(const [file,hash] of Object.entries(expected)){
   const data=read(file);
   if(!data||digest(data)!==hash){
    issue=file+(data===null?' 缺失':!data?' 不可读或已损坏':' 与已验证版本不一致');
    break;
   }
  }
  mark(id,!issue,issue||'与已验证的官方模块一致');
 }
 const failed=rows.find(item=>item.ok===false);
 return failed?finish('incompatible',failed.label+'检查失败，'+failed.message+'，请重新安装官方扩展')
              :finish('compatible','搜题酱 '+version+' 本地兼容性自检通过');
}
module.exports={inspectExtension,EXTENSION_ID,SUPPORTED_VERSION};
