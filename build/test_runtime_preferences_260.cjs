'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),{EventEmitter}=require('node:events');
const Sizes=require('../src/fusion/window-sizes.cjs'),Filter=require('../src/star-panel/course-filter.js'),Completion=require('../src/star-panel/course-completion.js');
function fixture(t){const root=fs.mkdtempSync(path.join(__dirname,'.runtime-prefs-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));fs.mkdirSync(path.join(root,'bridge-data'));fs.writeFileSync(path.join(root,'bridge-data/workspace-preferences.json'),'{"rememberWindowSizes":true}');return root;}
class Window extends EventEmitter{
 constructor(){super();this.bounds={width:1000,height:700};this.max=false;this.full=false;this.min=false;}
 getBounds(){return this.bounds;}getContentBounds(){return {...this.bounds};}isDestroyed(){return false;}isMinimized(){return this.min;}isMaximized(){return this.max;}isFullScreen(){return this.full;}
 setSize(width,height){this.bounds={width,height};}setContentSize(width,height){this.setSize(width,height);}
 maximize(){this.max=true;this.emit('maximize');}setFullScreen(value){this.full=value;this.emit(value?'enter-full-screen':'leave-full-screen');}
}
test('completed-course filter defaults on and preserves unknown courses in each execution mode',()=>{
 const courses=[{course_id:'1',clazz_id:'1',name:'Done'},{course_id:'2',clazz_id:'2',name:'Unknown'},{course_id:'3',clazz_id:'3',name:'Mixed'}];
 assert.equal(Filter.normalize({showEnded:false}).showCompleted,true);
 const state={'1':{task:{known:true,complete:true},homework:{known:true,complete:true}},'2':{},'3':{task:{known:true,complete:true},homework:{known:true,complete:false}}};
 const completed=mode=>course=>Completion.decision(mode,state[course.course_id])==='complete';
 const filter=Filter.normalize({showCompleted:false});
 assert.deepEqual(Filter.visible(courses,filter,'',completed('task')).map(x=>x.name),['Unknown']);
 assert.deepEqual(Filter.visible(courses,filter,'',completed('both')).map(x=>x.name),['Unknown','Mixed']);
 assert.equal(Filter.visible(courses,Filter.normalize({}), '',completed('task')).length,3);
 assert.deepEqual(Filter.normalize(JSON.parse(JSON.stringify(filter))),filter);
});
test('Electron saves normal dimensions across maximize/fullscreen/close and restores both states',t=>{
 const root=fixture(t),win=new Window(),screen={getDisplayMatching:()=>({workArea:{width:1920,height:1080}})};
 Sizes.attachElectron(win,{root,key:'main',screen});win.setContentSize(1210,810);win.emit('resize');win.maximize();win.setFullScreen(true);win.bounds={width:1920,height:1080};win.emit('close');win.emit('closed');
 assert.deepEqual(Sizes.read(root,'main'),{width:1210,height:810,content:true,maximized:true,fullscreen:true});
 const restored=new Window();Sizes.attachElectron(restored,{root,key:'main',screen});assert.equal(restored.max,true);assert.equal(restored.full,true);assert.deepEqual(restored.bounds,{width:1210,height:810});restored.emit('closed');
});
test('minimization cannot overwrite the last normal window state',t=>{
 const root=fixture(t),win=new Window();const handle=Sizes.attachElectron(win,{root,key:'main',screen:{getDisplayMatching:()=>({workArea:{width:1920,height:1080}})}});
 handle.save();const before=Sizes.read(root,'main');win.min=true;win.bounds={width:400,height:300};handle.save();assert.deepEqual(Sizes.read(root,'main'),before);win.emit('closed');
});
test('browser restores size before fullscreen and persists the normal size when closing fullscreen',async t=>{
 const root=fixture(t);Sizes.write(root,'browser-fixture',{width:1200,height:800,fullscreen:true});let bounds={width:900,height:600,windowState:'normal'};const calls=[];
 const session={async send(method,args){if(method==='Target.getTargets')return{targetInfos:[{type:'page',targetId:'fixture'}]};if(method==='Browser.getWindowForTarget')return{windowId:1,bounds};if(method==='Browser.setWindowBounds'){calls.push(args.bounds);bounds={...bounds,...args.bounds};}return{};},async detach(){}};
 const context=new EventEmitter();context.browser=()=>({newBrowserCDPSession:async()=>session});context.pages=()=>[{evaluate:async()=>({width:1920,height:1080})}];
 const handle=await Sizes.attachBrowser(context,{root,uid:'fixture'});await new Promise(r=>setImmediate(r));await handle.dispose();
 assert.deepEqual(calls,[{windowState:'normal'},{width:1200,height:800},{windowState:'fullscreen'}]);assert.deepEqual(Sizes.read(root,'browser-fixture'),{width:1200,height:800,fullscreen:true});
});
