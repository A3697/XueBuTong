"""Exercise the shipped move API and persistence with offline synthetic tasks."""
from pathlib import Path
from types import SimpleNamespace as NS
import asyncio, json, logging, os, socket, sys, tempfile, threading

S=Path(__file__).resolve().parents[1]
R=Path(os.environ['XBT_RUNTIME_ROOT'])/'star-runtime'
Q=Path(os.environ['XBT_QA_ROOT'])
DATA=Path(tempfile.mkdtemp(prefix='queue-order-',dir=Q))
os.chdir(DATA)
sys.path[:0]=[str(S/'src/fusion'),str(R)]
DLLS=[os.add_dll_directory(str(p)) for p in {R,*[p.parent for p in R.rglob('*.pyd')]}]
def blocked(*a,**k):raise AssertionError('External network forbidden')
original_connect=socket.socket.connect
def local_pipe(self,address):
    if isinstance(address,tuple) and address[0] in ('127.0.0.1','::1'):return original_connect(self,address)
    return blocked()
socket.socket.connect=local_pipe
socket.socket.connect_ex=socket.create_connection=blocked
import core.paths
core.paths.user_data_dir=lambda:DATA
logging.disable(logging.CRITICAL)
from core.storage import KeyValueStore
from core.models import Course,TaskPoint
from core.taskpoint import Chapter
from core.scheduler import TaskResult
from engine.app import AppEngine
from engine.models import QueueItem
from integration_state import IntegrationState
from server.app import create_app
from server.events import EventHub

store=KeyValueStore(DATA/'store.json')
store.set('task.progress.preserve',{'fixture':'unchanged'})
engine=AppEngine(store=store,emit=lambda e:None,base_dir=DATA)
engine.session=NS();engine.user=NS(uid='synthetic',name='Synthetic')
state=IntegrationState(engine,store,instrument_video=False)
for n in range(6):
    item=QueueItem(course=Course(course_id=str(n+1),clazz_id=str(n+101),name=str(n)),chapter_id='0',lazy=True)
    cid=str(n+1)
    item.chapters=[Chapter(chapter_id=cid,name='Synthetic',jobcount=1,unfinishcount=1)]
    item.tasks=[TaskPoint(chapter_id=cid,name='Synthetic',task_type='workid',index=0)]
    item.chapter_points={cid:item.tasks};item.chapter_state={cid:'pending'};item.status='ready'
    engine.queue.append(item)
app=create_app(web_dir=S/'src/star-panel',hub=EventHub(),engine=engine,token='fixture-token')

async def move(index,offset,token='fixture-token'):
    body=json.dumps({'offset':offset}).encode();messages=[];sent=False;finished=asyncio.Event()
    async def receive():
        nonlocal sent
        if not sent:sent=True;return {'type':'http.request','body':body,'more_body':False}
        await finished.wait();return {'type':'http.disconnect'}
    async def send(value):
        messages.append(value)
        if value['type']=='http.response.body' and not value.get('more_body'):finished.set()
    name=f'/api/queue/{index}/move'
    scope={'type':'http','asgi':{'version':'3.0'},'http_version':'1.1','scheme':'http','method':'POST','path':name,'raw_path':name.encode(),'query_string':b'','root_path':'','server':('127.0.0.1',18763),'client':('127.0.0.1',12000),'headers':[(b'host',b'127.0.0.1:18763'),(b'content-type',b'application/json'),(b'x-token',token.encode())]}
    await asyncio.wait_for(app(scope,receive,send),5)
    return next(value['status'] for value in messages if value['type']=='http.response.start')

def names():return [x.course.name for x in engine.queue]
async def idle():
    assert await move(0,3,'wrong')==401
    assert names()==list('012345')
    assert await move(0,3)==200
    assert names()==list('123045')
    assert await move(3,-3)==200
    assert names()==list('012345')
asyncio.run(idle())

started=threading.Event();release=threading.Event();calls=[]
def execute(task,runner):
    calls.append(task.chapter_id)
    if len(calls)==1:started.set();assert release.wait(8)
    task.finished=True;task.extra['completion_verified']=True
    return TaskResult(success=True,finished=True,message='Synthetic completed')
engine.ensure_chapter_points=lambda item,chapter:item.chapter_points[chapter.chapter_id]
engine._run_one=lambda item,index,args:AppEngine._run_lazy(engine,item,index,{'workid':NS(execute=execute)}, {'course_id':item.course.course_id,'clazz_id':item.course.clazz_id},False)
try:
    engine.start_run({'ignore_progress':False})
    assert started.wait(4)
    first=engine.queue[0];worker=engine._run_worker
    assert asyncio.run(move(2,3))==200
    assert engine.queue[0] is first and engine._active_index==0 and engine._run_worker is worker
    assert names()==list('013452')
    release.set();worker.join(8)
    assert not worker.is_alive()
    assert calls==list('124563'),calls
    restored=AppEngine(store=KeyValueStore(DATA/'store.json'),emit=lambda e:None,base_dir=DATA)
    IntegrationState(restored,restored.store,instrument_video=False)
    assert [x.course.name for x in restored.queue]==names()
    assert store.get('task.progress.preserve')=={'fixture':'unchanged'}
    result={'passed':True,'checks':['authenticated shipped API','multi-position forward/backward insertion','running pending-tail move preserves current worker','execution follows new order once each','fresh store/engine restores saved order','existing progress preserved'],'executionOrder':calls,'network':'disabled'}
    (Q/'queue-runtime.json').write_text(json.dumps(result,indent=2)+'\n',encoding='utf-8')
    print(json.dumps(result))
finally:
    release.set();engine.stop_and_wait(timeout=5)
