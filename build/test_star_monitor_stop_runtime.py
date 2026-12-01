"""Real protected scheduler stop/restart events consumed by the desktop monitor.

All task acquisition/execution and session identities are synthetic. Network
connections are forbidden; upstream /api/run is exercised through ASGI in memory.
"""
from pathlib import Path
from types import SimpleNamespace as NS
import asyncio, json, os, socket, subprocess, sys, tempfile, threading

SOURCE=Path(__file__).resolve().parents[1]
RUNTIME=Path(os.environ['XBT_RUNTIME_ROOT'])/'star-runtime'
RECORD=Path(tempfile.mkdtemp(prefix='monitor-stop-runtime-',dir=os.environ['XBT_QA_ROOT']))
os.chdir(RECORD)
sys.path[:0]=[str(SOURCE/'src/fusion'),str(RUNTIME)]
DLLS=[os.add_dll_directory(str(p)) for p in {RUNTIME,*[f.parent for f in RUNTIME.rglob('*.pyd')]}]
def forbidden(*_a,**_k):raise AssertionError('External network forbidden')
original_connect=socket.socket.connect
def local_pipe(sock,address):
    if isinstance(address,tuple) and address[0] in ('127.0.0.1','::1'):
        return original_connect(sock,address)
    return forbidden()
socket.socket.connect=local_pipe
socket.socket.connect_ex=socket.create_connection=forbidden
import core.paths
core.paths.user_data_dir=lambda:RECORD
from core.storage import KeyValueStore
from core.models import Course,TaskPoint
from core.taskpoint import Chapter
from core.scheduler import TaskResult
from engine.app import AppEngine
from engine.models import QueueItem
from server.app import create_app
from server.events import EventHub
from integration_state import IntegrationState

async def read_run(engine):
    application=create_app(web_dir=RUNTIME/'web/dist',hub=EventHub(),engine=engine,
                           token='synthetic-token',on_shutdown_request=lambda:None)
    messages=[];sent=False;finished=asyncio.Event()
    async def receive():
        nonlocal sent
        if not sent:
            sent=True;return {'type':'http.request','body':b'','more_body':False}
        await finished.wait();return {'type':'http.disconnect'}
    async def send(message):
        messages.append(message)
        if message['type']=='http.response.body' and not message.get('more_body'):finished.set()
    scope={'type':'http','asgi':{'version':'3.0'},'http_version':'1.1','scheme':'http','method':'GET',
           'path':'/api/run','raw_path':b'/api/run','query_string':b'','root_path':'',
           'server':('127.0.0.1',12345),'client':('127.0.0.1',12000),
           'headers':[(b'host',b'127.0.0.1:12345'),(b'x-token',b'synthetic-token')]}
    await asyncio.wait_for(application(scope,receive,send),5)
    assert next(m['status'] for m in messages if m['type']=='http.response.start')==200
    return json.loads(b''.join(m.get('body',b'') for m in messages if m['type']=='http.response.body'))

cases=[]
for enhanced in [False,True]:
    data=RECORD/('enhanced' if enhanced else 'native');data.mkdir()
    store=KeyValueStore(data/'state.json');store.set('config.max_retry',0)
    events=[];started=threading.Event()
    engine=AppEngine(store=store,emit=events.append,base_dir=data)
    engine.session=NS();engine.user=NS(uid='synthetic',name='Synthetic')
    task=TaskPoint(chapter_id='c',name='Synthetic task',task_type='workid',index=0)
    chapter=Chapter(chapter_id='c',name='Synthetic chapter',jobcount=1,unfinishcount=1)
    item=QueueItem(course=Course(course_id='1',clazz_id='2',name='Synthetic course'),chapter_id='0',lazy=True,
                   status='ready',chapters=[chapter],chapter_points={'c':[task]},chapter_state={'c':'pending'},tasks=[task])
    engine.queue.append(item)
    if enhanced:state=IntegrationState(engine,store,instrument_video=False)
    engine.ensure_chapter_points=lambda _item,_chapter:[task]
    def execute(point,runner):
        started.set()
        if not runner.sleep(30):return TaskResult(success=False,finished=False,cancelled=True,message='Synthetic cancelled')
        raise AssertionError('Stop did not interrupt executor')
    executor=NS(execute=execute)
    engine._run_one=lambda row,index,args:engine._run_lazy(row,index,{'workid':executor},
        {'course_id':'1','clazz_id':'2'},False)
    try:
        engine.start_run({'auto_submit':False,'ignore_progress':False})
        assert started.wait(5),'Scheduler did not start synthetic task'
        engine.stop();assert engine.stop_and_wait(timeout=5),'Original scheduler did not stop'
        stopped=asyncio.run(read_run(engine));assert not stopped['running'],stopped
        stop_events=[e for e in events if e['type'] in ('run.state','run.done')]
        assert any(e['type']=='run.done' for e in stop_events),stop_events
        assert any(e['type']=='run.state' and e['payload'].get('stopping') for e in stop_events),stop_events
        assert not task.finished,'Stop must not mark unfinished task complete'
        offset=len(events)
        executor.execute=lambda point,runner:TaskResult(success=True,finished=True,message='Synthetic completed')
        engine.start_run({'auto_submit':False,'ignore_progress':False})
        worker=engine._run_worker
        if worker:worker.join(5);assert not worker.is_alive()
        complete=asyncio.run(read_run(engine));assert not complete['running'],complete
        restart_events=[e for e in events[offset:] if e['type'] in ('run.state','run.done')]
        assert any(e['type']=='run.state' and e['payload'].get('running') for e in restart_events)
        assert any(e['type']=='run.done' for e in restart_events)
        cases.append({'mode':'enhanced' if enhanced else 'native','stopEvents':stop_events,
                      'stoppedHttpRun':stopped,'restartEvents':restart_events,'completedHttpRun':complete})
    finally:
        engine.stop_and_wait(timeout=5)

(RECORD/'runtime-events.json').write_text(json.dumps(cases,ensure_ascii=False,indent=2),encoding='utf8')
script=RECORD/'replay.cjs'
script.write_text("""
const fs=require('node:fs'),assert=require('node:assert/strict'),vm=require('node:vm'),{createRequire}=require('node:module');
const file=process.argv[2],{StarMonitor}=require(file),cases=JSON.parse(fs.readFileSync(process.argv[3],'utf8'));
let Old;
if(process.argv[4]){const module={exports:{}};vm.runInNewContext('(function(require,module){'+fs.readFileSync(process.argv[4],'utf8')+'})')(createRequire(file),module);Old=module.exports.StarMonitor;}
for(const row of cases){
 const runtime={},monitor=new StarMonitor({});for(const event of row.stopEvents)monitor.observe(runtime,event);
 assert.equal(monitor.state(runtime).run.stopping,false);assert.equal(monitor.state(runtime).run.running,false);
 if(Old){const oldRuntime={},old=new Old({});for(const event of row.stopEvents)old.observe(oldRuntime,event);assert.equal(old.state(oldRuntime).run.stopping,true,'Original monitor must reproduce defect on real events');}
 monitor.observe(runtime,{type:'snapshot',payload:{queue:[],run:row.stoppedHttpRun}});
 assert.equal(monitor.state(runtime).run.stopping,false);assert.equal(monitor.state(runtime).run.running,false);
 for(const event of row.restartEvents)monitor.observe(runtime,event);
 assert.equal(monitor.state(runtime).run.stopping,false);assert.equal(monitor.state(runtime).run.running,false);
}
console.log(JSON.stringify({passed:true,cases:cases.map(r=>({mode:r.mode,originalDefectReproduced:!!Old,upstreamRetainedStoppingFlag:r.stoppedHttpRun.stopping,stopCompleted:true,restarted:true,naturalCompletion:true}))}));
""",encoding='utf8')
args=[r'C:\Program Files\nodejs\node.exe',str(script),str(SOURCE/'src/fusion/star-monitor.cjs'),str(RECORD/'runtime-events.json')]
# A new regression run's before-source may already contain the fix. Historical
# defect reproduction is opt-in and must identify the deliberately old source.
old=os.environ.get('XBT_STOP_BASELINE_SOURCE')
if old:
    old=Path(old).resolve()
    assert old.is_file(),'XBT_STOP_BASELINE_SOURCE must identify an existing old star-monitor.cjs'
    args.append(str(old))
completed=subprocess.run(args,capture_output=True,text=True,encoding='utf8',timeout=10)
assert completed.returncode==0,completed.stderr
result=json.loads(completed.stdout)
result.update(externalNetworkUsed=False,realAccountsUsed=False,backend='shipped protected engine, scheduler and /api/run route',record=str(RECORD))
(RECORD/'result.json').write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf8')
print(json.dumps(result,ensure_ascii=False))
