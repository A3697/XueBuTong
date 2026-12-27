'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'../src/star-panel/app.js'),'utf8');
const section=(start,end)=>source.slice(source.indexOf(start),source.indexOf(end,source.indexOf(start)));
function fixture({running=false,active=-1}={}){
  const handlers={},frames=new Map(),notices=[],posts=[];let sequence=0,scroll=0;
  const classes=()=>({values:new Set(),add(...v){v.forEach(x=>this.values.add(x));},remove(...v){v.forEach(x=>this.values.delete(x));}});
  const S={queue:Array.from({length:8},(_,i)=>({key:String(i),status:'ready'})),run:{running,active_index:active},taskIndex:2,taskPinned:true};
  const rows=S.queue.map((_,i)=>({dataset:{i:String(i)},classList:classes(),getBoundingClientRect:()=>({top:i*60-scroll,height:60}),closest(selector){return selector==='.row'?this:null;}}));
  const box={classList:classes(),addEventListener:(name,fn)=>handlers[name]=fn,hasPointerCapture:()=>false,setPointerCapture(){},releasePointerCapture(){},getBoundingClientRect:()=>({left:0,right:200,top:0,bottom:300}),querySelectorAll:selector=>selector==='.row'?rows:rows.filter(row=>row.classList.values.size),get scrollTop(){return scroll;},set scrollTop(value){scroll=Math.min(180,Math.max(0,value));}};
  let server=S.queue.slice(),fail=false,beforeRead;
  const context=vm.createContext({S,$:()=>box,document:{addEventListener:(name,fn)=>handlers[name]=fn},queueItems:v=>Array.isArray(v)?v:null,queueIdentity:v=>v?.key||'',renderQueue(){},toast:(...v)=>notices.push(v),requestAnimationFrame:fn=>{frames.set(++sequence,fn);return sequence;},cancelAnimationFrame:id=>frames.delete(id),refreshTasks:async()=>{},acceptRunState:v=>S.run=v,
    api:async(method,url,body)=>{if(url==='/api/run')return S.run;posts.push({method,url,body});if(fail)throw Error('Synthetic failure');const from=Number(url.split('/')[3]);server.splice(from+body.offset,0,...server.splice(from,1));},
    refreshQueue:async()=>{beforeRead?.();context.acceptQueue(server.slice());return true;},
  });
  vm.runInContext(section('let queueEpoch=0,queueRequest=0;', 'function taskStatus(')+section('async function queueMove(','const queueReloads =')+'\nbindQueueDrag();globalThis.dragState=()=>queueDrag;',context);
  const event=(row,x,y,extra={})=>({target:row,clientX:x,clientY:y,pointerId:7,button:0,preventDefault(){this.prevented=true;},...extra});
  const fire=(type,row=rows[0],x=20,y=20,extra={})=>{const e=event(row,x,y,extra);handlers[type](e);return e;};
  return {S,box,rows,posts,notices,context,frames,fire,setFailure:()=>fail=true,setBeforeRead:fn=>beforeRead=fn,getServer:()=>server.map(x=>x.key),setServer:value=>server=value,flushFrames:()=>{const batch=[...frames.values()];frames.clear();batch.forEach(fn=>fn());}};
}
const settled=()=>new Promise(resolve=>setImmediate(resolve));
test('queue moves preserve chapter history by identity, removal clears it',async()=>{
  const f=fixture(), pos=f.context.chapterPosition('2','83');
  pos.retired.add(0);
  f.S.taskPosition=pos;
  await f.context.queueMove(2,2);
  assert.equal(f.S.taskIndex,4);
  assert.equal(f.context.chapterPosition('2','83'),pos);
  assert.equal(f.S.taskPosition,pos);
  f.context.acceptQueue(f.S.queue.filter(item=>item.key!=='2'));
  assert.equal(f.S.taskPosition,null);
  assert.equal(f.S.chapterHistory.size,0);
  f.context.acceptQueue([...f.S.queue,{key:'2',status:'ready'}]);
  assert.equal(f.context.chapterPosition('2','83').retired.size,0);
});
test('drag across multiple cards, preserve selected identity, persist one move',async()=>{
  const f=fixture();f.fire('pointerdown');f.fire('pointermove',f.rows[3],20,235);f.fire('pointerup',f.rows[3],20,235);await settled();
  assert.deepEqual(f.getServer(),['1','2','3','0','4','5','6','7']);assert.equal(f.S.queue[f.S.taskIndex].key,'2');assert.equal(f.posts.length,1);assert.equal(f.posts[0].body.offset,3);
});
test('upward insertion at first row',async()=>{const f=fixture();f.fire('pointerdown',f.rows[3],20,200);f.fire('pointermove',f.rows[0],20,2);f.fire('pointerup');await settled();assert.equal(f.getServer()[0],'3');assert.equal(f.posts[0].body.offset,-3);});
test('click, below-threshold movement, same position and outside drop send no move',async()=>{
  for(const [x,y] of [[21,21],[20,38],[250,100]]){const f=fixture();f.fire('pointerdown');f.fire('pointermove',f.rows[0],x,y);f.fire('pointerup');await settled();assert.equal(f.posts.length,0);}
});
test('button presses and non-primary pointers do not initiate dragging',()=>{const f=fixture();f.fire('pointerdown',{closest:s=>s==='.row'?f.rows[0]:{}},20,20);assert.equal(f.context.dragState(),null);f.fire('pointerdown',f.rows[0],20,20,{button:2});assert.equal(f.context.dragState(),null);});
test('Escape and pointer cancel clear insertion indicators without saving',async()=>{for(const type of ['keydown','pointercancel']){const f=fixture();f.fire('pointerdown');f.fire('pointermove',f.rows[3],20,230);f.fire(type,f.rows[0],20,20,{key:'Escape'});assert.equal(f.context.dragState(),null);assert.equal(f.frames.size,0);assert.equal(f.posts.length,0);}});
test('progress refresh retains drag; queue structural change cancels stale indices',()=>{const f=fixture();f.fire('pointerdown');f.context.acceptQueue(f.S.queue.map(x=>({...x,status:'done'})));assert.ok(f.context.dragState());f.context.acceptQueue(f.S.queue.slice().reverse());assert.equal(f.context.dragState(),null);});
test('running prefix protected, pending tail can be moved',async()=>{const f=fixture({running:true,active:1});assert.equal(f.context.canMoveQueue(0,3),false);assert.equal(f.context.canMoveQueue(2,1),false);await f.context.queueMove(2,2);assert.deepEqual(f.getServer(),['0','1','3','4','2','5','6','7']);});
test('unknown active index blocks dragging during startup',()=>{const f=fixture({running:true});assert.equal(f.context.canMoveQueue(2,4),false);});
test('server order changes before commit cause rejection, not a wrong-item move',async()=>{const f=fixture();f.setBeforeRead(()=>f.setServer(f.S.queue.slice().reverse()));await f.context.queueMove(0,2);assert.equal(f.posts.length,0);assert.equal(f.notices.length,1);});
test('advance to a formerly pending source cancels the move',async()=>{const f=fixture({running:true,active:0});f.setBeforeRead(()=>f.S.run.active_index=2);await f.context.queueMove(2,2);assert.equal(f.posts.length,0);});
test('failed save retains authoritative order and allows retry',async()=>{const f=fixture();f.setFailure();await f.context.queueMove(0,2);assert.deepEqual(f.getServer(),['0','1','2','3','4','5','6','7']);assert.equal(f.notices[0][1],'排序未完成');});
test('overlapping sort requests are serialized by refusing a second operation',async()=>{const f=fixture();await Promise.all([f.context.queueMove(0,2),f.context.queueMove(3,-2)]);assert.equal(f.posts.length,1);});
test('holding at an edge scrolls without extra pointer events and stops on cancellation',()=>{const f=fixture();f.fire('pointerdown');f.fire('pointermove',f.rows[4],20,295);assert.ok(f.box.scrollTop>0);for(let i=0;i<6;i++)f.flushFrames();assert.ok(f.box.scrollTop>20);f.fire('pointercancel');assert.equal(f.frames.size,0);});
test('hidden removal rows cannot be source or destination',()=>{const f=fixture();f.S.queue[2].pending_removal=true;assert.equal(f.context.canMoveQueue(2,3),false);assert.equal(f.context.canMoveQueue(1,2),false);});
