'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {StarMonitor}=require('../src/fusion/star-monitor.cjs');
const idle={running:false,paused:false,stopping:false,active_index:-1};
function fixture(enhanced=false){
 const requests=[],runtime={uid:'synthetic',port:1,loggedIn:true,enhanced,socket:{readyState:1}},controller={runtimes:new Map([['synthetic',runtime]]),
  request:async(_r,method,url)=>{requests.push({method,url});if(url==='/api/queue')return {items:[]};if(url==='/api/run')return {...idle};if(url==='/api/integration/monitor-progress')return {revision:1};return {};}};
 const monitor=new StarMonitor(controller);return {monitor,runtime,controller,requests,state:monitor.state(runtime)};
}
for(const enhanced of [false,true])test((enhanced?'enhanced':'native')+' terminal event clears running and stopping without marking unfinished tasks complete',async()=>{
 const f=fixture(enhanced),queue=[{course_id:'1',clazz_id:'2',mode:'task',status:'cancelled'}];
 f.monitor.observe(f.runtime,{type:'snapshot',payload:{queue,run:{running:true,paused:true,stopping:true}}});
 const cancelled={queue_index:0,chapter_id:'1',index:0,status:'cancelled'};
 f.monitor.observe(f.runtime,{type:'task.event',payload:cancelled});
 const revision=f.state.revision;
 f.monitor.observe(f.runtime,{type:'run.done',payload:{done:0,total:1}});
 assert.equal(f.state.run.running,false);assert.equal(f.state.run.paused,false);assert.equal(f.state.run.stopping,false);
 assert.equal(f.state.revision,revision+1);assert.deepEqual(f.state.queue,queue);assert.deepEqual([...f.state.live.values()],[cancelled]);
});
test('a new run after terminal event immediately restores running state',()=>{
 const f=fixture();f.monitor.observe(f.runtime,{type:'run.done'});
 f.monitor.observe(f.runtime,{type:'run.state',payload:{running:true,paused:false,stopping:false,active_index:0}});
 assert.equal(f.state.run.running,true);assert.equal(f.state.run.active_index,0);
});
for(const type of ['snapshot','run.state'])test(type+' clears the retained upstream stop-request flag only after running becomes false',()=>{
 const f=fixture(),raw={...idle,stopping:true,paused:true};
 f.monitor.observe(f.runtime,{type,payload:type==='snapshot'?{queue:[],run:raw}:raw});
 assert.deepEqual(f.state.run,idle);assert.equal(raw.stopping,true,'Do not modify upstream event payload');
 f.monitor.observe(f.runtime,{type:'run.state',payload:{running:true,stopping:true,paused:false}});
 assert.equal(f.state.run.stopping,true,'An active worker must remain disabled while stopping');
});
test('manual refresh reconciles local run state with a healthy WebSocket',async()=>{
 const f=fixture();f.monitor.observe(f.runtime,{type:'snapshot',payload:{queue:[],run:{running:true,stopping:true}}});f.state.lastLocalRead=Date.now();
 const result=await f.monitor.snapshot({uid:'synthetic',force:true});
 assert.deepEqual(result.run,idle);assert.deepEqual(f.requests.map(r=>r.url),['/api/queue','/api/run']);
});
test('missed terminal event self-heals on a throttled local read without scanning course details',async()=>{
 const f=fixture();f.monitor.observe(f.runtime,{type:'snapshot',payload:{queue:[],run:{running:true,stopping:true}}});f.state.lastLocalRead=Date.now()-5001;
 const result=await f.monitor.snapshot({uid:'synthetic'});assert.deepEqual(result.run,idle);
 const revision=f.state.revision;await f.monitor.snapshot({uid:'synthetic'});await f.monitor.snapshot({uid:'synthetic'});
 assert.equal(f.requests.length,2);assert.equal(f.state.revision,revision);
 f.state.lastLocalRead=Date.now()-5001;await f.monitor.snapshot({uid:'synthetic'});
 assert.equal(f.requests.length,4);assert.equal(f.state.revision,revision,'unchanged local data does not invalidate UI cache');
});
test('local reconciliation also recovers a disconnected monitor',async()=>{
 const f=fixture();f.runtime.socket.readyState=3;f.state.run={running:true,stopping:true};
 assert.deepEqual((await f.monitor.snapshot({uid:'synthetic'})).run,idle);
});
test('concurrent refreshes share the same local read',async()=>{
 const f=fixture();let release;
 const request=f.controller.request;f.controller.request=async(...args)=>{if(args[2]==='/api/run')await new Promise(resolve=>release=resolve);return request(...args);};
 const first=f.monitor.snapshot({uid:'synthetic'}),second=f.monitor.snapshot({uid:'synthetic',force:true});
 release();await Promise.all([first,second]);assert.equal(f.requests.length,2);
});
test('a late HTTP read cannot overwrite a newer stop-completed event',async()=>{
 const f=fixture();let release;
 f.controller.request=async(_r,_m,url)=>url==='/api/queue'?{items:[]}:new Promise(resolve=>release=()=>resolve({running:true,stopping:true}));
 const refresh=f.monitor.snapshot({uid:'synthetic'});f.monitor.observe(f.runtime,{type:'run.done'});release();
 const result=await refresh;assert.equal(result.run.running,false);assert.equal(result.run.stopping,false);
});
test('a late HTTP read cannot overwrite a newer restart event',async()=>{
 const f=fixture();let release;
 f.controller.request=async(_r,_m,url)=>url==='/api/queue'?{items:[]}:new Promise(resolve=>release=()=>resolve(idle));
 const refresh=f.monitor.snapshot({uid:'synthetic'});f.monitor.observe(f.runtime,{type:'run.state',payload:{running:true,stopping:false}});release();
 assert.equal((await refresh).run.running,true);
});
test('local read failures do not fabricate a stopped result and allow later recovery',async()=>{
 const f=fixture();f.state.run={running:true,stopping:true};const request=f.controller.request;
 f.controller.request=async()=>{throw Error('local backend unavailable');};
 await assert.rejects(f.monitor.snapshot({uid:'synthetic',force:true}),/unavailable/);assert.equal(f.state.run.stopping,true);assert.equal(f.state.pending,null);
 f.controller.request=request;assert.deepEqual((await f.monitor.snapshot({uid:'synthetic',force:true})).run,idle);
});
test('monitor actions can start again after panel stop without restarting the account',async()=>{
 const f=fixture();f.controller.getNativeRunOptions=async()=>({beisu:1,auto_submit:false});
 f.monitor.observe(f.runtime,{type:'run.state',payload:{running:true,stopping:true}});f.monitor.observe(f.runtime,{type:'run.done'});
 await f.monitor.action({uid:'synthetic',action:'start'});
 assert(f.requests.some(r=>r.method==='POST'&&r.url==='/api/run/start'));assert.equal(f.runtime.loggedIn,true);
});
test('polling and post-command reads normalize a stopped worker with a retained stop request',async()=>{
 const f=fixture(),request=f.controller.request;
 f.controller.request=(r,m,u)=>u==='/api/run'?Promise.resolve({...idle,stopping:true}):request(r,m,u);
 assert.deepEqual((await f.monitor.snapshot({uid:'synthetic'})).run,idle);
 assert.deepEqual((await f.monitor.action({uid:'synthetic',action:'stop'})).run,idle);
});
test('post-command GET cannot overwrite a newer panel run.done',async()=>{
 const f=fixture();let release,reading;
 const readStarted=new Promise(resolve=>reading=resolve);
 f.controller.request=async(_r,method,url)=>{
  if(method==='POST')return {accepted:true};
  if(url==='/api/run'){reading();return new Promise(resolve=>release=()=>resolve({running:true,stopping:true}));}
  throw Error('Unexpected request');
 };
 const action=f.monitor.action({uid:'synthetic',action:'stop'});await readStarted;
 f.monitor.observe(f.runtime,{type:'run.done'});release();
 const result=await action;assert.equal(result.run.running,false);assert.equal(result.run.stopping,false);
});
