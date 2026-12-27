"""Batch routes against the shipped engine; synthetic courses, no external network."""
from pathlib import Path
from types import SimpleNamespace as NS
from unittest.mock import patch
import asyncio, html, json, logging, os, socket, sys, tempfile, threading

S=Path(__file__).resolve().parents[1]
R=Path(os.environ['XBT_RUNTIME_ROOT'])/'star-runtime'
Q=Path(tempfile.mkdtemp(prefix='batch-runtime-',dir=os.environ['XBT_QA_ROOT']))
os.chdir(Q)
sys.path[:0]=[str(S/'src/backend-host'),str(S/'src/fusion'),str(R)]
DLLS=[os.add_dll_directory(str(p)) for p in {R,*[p.parent for p in R.rglob('*.pyd')]}]
def blocked(*a,**k):raise AssertionError('External network forbidden')
original_connect=socket.socket.connect
def local_pipe(self,address):
    if isinstance(address,tuple) and address[0] in ('127.0.0.1','::1'):return original_connect(self,address)
    return blocked()
socket.socket.connect=local_pipe
socket.socket.connect_ex=socket.create_connection=blocked
import core.paths
core.paths.user_data_dir=lambda:Q
logging.disable(logging.CRITICAL)
from core.storage import KeyValueStore
from core.models import Course,TaskPoint
from core.taskpoint import Chapter
from core.scheduler import TaskResult
from engine.app import AppEngine
from engine.models import QueueItem
from integration_state import IntegrationState
from course_watch import CourseWatch
from queue_prune import install as install_prune
from batch_courses import prepare,names,activate,install_routes
from course_completion import read_completion
from server.app import create_app
from server.events import EventHub

checks=[]
store=KeyValueStore(Q/'state.json')
store.set('task.progress.keep',{'state':'done','seconds':123})
engine=AppEngine(store=store,emit=lambda e:None,base_dir=Q)
engine.session=NS();engine.user=NS(uid='fixture',name='Synthetic')
probes=[];engine._after_courses_loaded=lambda:probes.append('probe')
prepare(engine,True)
state=IntegrationState(engine,store,instrument_video=False)
install_prune(engine,store,state)
watcher=CourseWatch(engine,store,reader=lambda *a:blocked())
engine._fusion_course_watch=watcher
watcher.configure({'enabled':True,'interval_seconds':60,'courses':[{'course_id':'1','clazz_id':'101'}]})
course=Course(course_id='1',clazz_id='101',name='共同课程')
item=QueueItem(course=course,lazy=True,status='ready')
state._needs_load=[item];engine.queue=[item]
loads=[];engine.request_load=lambda row:loads.append(row)
engine._after_courses_loaded();state._after_login();watcher.tick()
assert probes==[] and loads==[] and state._needs_load==[item]
assert not watcher.valid(watcher.generation)
checks.append('discovery defers background probes, restored chapter loads and configured opening watcher')
engine.course_progress=lambda **kw:blocked()
with patch('core.course.fetch_courses',return_value=[course]) as fetch:
    assert names(engine)=={'courses':[{'name':'共同课程','course_id':'1','clazz_id':'101'}]}
    fetch.assert_called_once_with(engine.session,timeout=20)
checks.append('name scan makes one course-list call and no progress/card/chapter requests')

def catalogue(session,**kwargs):
    session.get('synthetic-catalogue')
    return {}, None
engine.session=NS(get=lambda *a,**kw:NS(status_code=200,text='<input id="_studystate" value="{unfinishCount:0}">'))
with patch('core.taskpoint.fetch_catalog_progress',side_effect=catalogue):
    assert read_completion(engine,'1','101',False,use_list_progress=False)['task']['complete'] is True
engine.session.get=lambda *a,**kw:NS(status_code=200,text='<input id="_studystate" value="{unfinishCount:2}">')
with patch('core.taskpoint.fetch_catalog_progress',side_effect=catalogue):
    assert read_completion(engine,'1','101',False,use_list_progress=False)['task']['complete'] is False
checks.append('selected-course completion bypasses all-course progress and follows explicit platform remaining count')

app=create_app(web_dir=S/'src/star-panel',hub=EventHub(),engine=engine,token='qa-token')
install_routes(app,engine=engine,token='qa-token',host='127.0.0.1',port=18765,state=state)
async def test_routes():
    async def call(url,method='GET',token='qa-token',origin=None,data=None,host='127.0.0.1:18765'):
        messages=[];sent=False;finished=asyncio.Event()
        async def receive():
            nonlocal sent
            if not sent:sent=True;return {'type':'http.request','body':json.dumps(data).encode() if data is not None else b'','more_body':False}
            await finished.wait();return {'type':'http.disconnect'}
        async def send(value):
            messages.append(value)
            if value['type']=='http.response.body' and not value.get('more_body'):finished.set()
        path,_,query=url.partition('?')
        headers=[(b'host',host.encode()),(b'x-token',token.encode())]
        if data is not None:headers.append((b'content-type',b'application/json'))
        if origin:headers.append((b'origin',origin.encode()))
        scope={'type':'http','asgi':{'version':'3.0'},'http_version':'1.1','scheme':'http','method':method,'path':path,'raw_path':path.encode(),'query_string':query.encode(),'root_path':'','server':('127.0.0.1',18765),'client':('127.0.0.1',12000),'headers':headers}
        await asyncio.wait_for(app(scope,receive,send),5)
        status=next(v['status'] for v in messages if v['type']=='http.response.start')
        body=json.loads(b''.join(v.get('body',b'') for v in messages if v['type']=='http.response.body'))
        return status,body
    assert (await call('/api/batch-courses/names',token='wrong'))[0] in (401,403)
    assert (await call('/api/batch-courses/names',origin='https://invalid.test'))[0]==403
    with patch('core.course.fetch_courses',return_value=[course]):
        status,result=await call('/api/batch-courses/names')
        assert status==200,result
        assert result['courses'][0]['name']=='共同课程'
    with patch('core.taskpoint.fetch_catalog_progress',side_effect=catalogue):
        status,result=await call('/api/batch-courses/completion?course_id=1&clazz_id=101')
        assert status==200,result
        assert result['task']['complete'] is False
    continuation='/api/batch-courses/continue'
    second={'course_id':'2','clazz_id':'102'}
    body={'items':[second]}
    for headers in ({'token':'wrong'}, {'origin':'https://invalid.test'}, {'host':'other.test:18765'}):
        assert (await call(continuation,'POST',data=body,**headers))[0] in (401,403)
    for invalid in (None, [], {}, {'items':[]}, {'items':[second]*2001}, {**body,'ignore_progress':True},
                    {'items':[dict(second,auto_submit=True)]}, {'items':[dict(second,course_id='bad')]}):
        assert (await call(continuation,'POST',data=invalid))[0]==400
    assert (await call(continuation,'POST',data=body))==(200,{'state':'cancelled'})
    checks.append('continuation validates token, origin, host and target IDs and never accepts run options')
    status,result=await call('/api/batch-courses/activate','POST')
    assert status==200,result
    assert loads==[item] and not state._needs_load
    await call('/api/batch-courses/activate','POST')
    assert loads==[item]
    # Execute the real queue/start routes and scheduler with a synthetic task.
    engine.queue=[]
    def fill(row):
        row.chapters=[Chapter(chapter_id='11',name='Synthetic chapter',jobcount=1,unfinishcount=1)]
        row.tasks=[TaskPoint(chapter_id='11',name='Synthetic task',task_type='workid',index=0)]
        row.chapter_points={'11':row.tasks};row.chapter_state={'11':'pending'};row.status='ready'
    engine.request_load=fill
    engine.course_face_check=lambda value:False
    engine.course_face_known=lambda value:True
    engine.ensure_chapter_points=lambda row,chapter:row.chapter_points[chapter.chapter_id]
    executions=[];runs=[]
    playing,finish=threading.Event(),threading.Event()
    engine.courses.extend(Course(course_id=str(i),clazz_id=str(i+100),name='Synthetic '+str(i)) for i in range(2,6))
    def execute(task,runner):
        executions.append(task.name)
        if len(executions)==1:
            playing.set()
            assert finish.wait(10)
        task.finished=True;task.extra['completion_verified']=True
        return TaskResult(success=True,finished=True,message='Synthetic completed')
    def run_one(row,index,args):
        runs.append((row.course.course_id,dict(args)))
        if not row.lazy:
            row.status='done'
            for task in row.tasks:task.finished=True
            return
        return AppEngine._run_lazy(engine,row,index,{'workid':NS(execute=execute)},
            {'course_id':row.course.course_id,'clazz_id':row.course.clazz_id},bool(args.get('ignore_progress')))
    engine._run_one=run_one
    install_prune(engine,store,state)
    status,result=await call('/api/queue','POST',data={'course_id':'1','clazz_id':'101','mode':'task'})
    assert status==200,result
    assert len(engine.queue)==1
    status,result=await call('/api/run/start','POST',data={'ignore_progress':True,'auto_submit':False,'beisu':2})
    assert status==200,result
    worker=engine._run_worker
    try:
        assert await asyncio.to_thread(playing.wait,3)
        for i in range(2,6):
            status,result=await call('/api/queue','POST',data={'course_id':str(i),'clazz_id':str(i+100),'mode':'task'})
            assert status==200,result
        assert (await call(continuation,'POST',data=body))==(200,{'state':'busy'})
        assert worker.is_alive() and engine._run_worker is worker
    finally:
        finish.set()
    await asyncio.to_thread(worker.join,5)
    assert not worker.is_alive()
    assert executions==['Synthetic task'],executions
    assert engine.queue[0].status=='done',engine.item_payload(engine.queue[0])
    assert engine.queue[1].status=='ready'
    engine.queue[1].status='loading'
    assert (await call(continuation,'POST',data=body))==(200,{'state':'loading'})
    engine.queue[1].status='ready'
    engine.queue[2]._fusion_pending_removal=True
    engine.queue[3].course_ended=True
    extras={'items':[{'course_id':str(i),'clazz_id':str(i+100)} for i in (1,3,4)]}
    assert (await call(continuation,'POST',data=extras))==(200,{'state':'empty'})
    assert (await call(continuation,'POST',data=body))==(200,{'state':'started'})
    await asyncio.to_thread(engine._run_worker.join,5)
    assert not engine._run_worker.is_alive()
    assert [c for c,args in runs]==['1','2'],runs
    assert len(executions)==2 and engine.queue[1].status=='done'
    assert runs[0][1]['ignore_progress'] is True and runs[1][1]['ignore_progress'] is False,runs
    assert runs[1][1]['auto_submit'] is False and runs[1][1]['beisu']==2,runs
    assert (await call(continuation,'POST',data=body))==(200,{'state':'empty'})
    flat=engine.queue[4];flat.lazy=False;flat.chapters=[];flat.chapter_state={};flat.chapter_points={}
    flat_body={'items':[{'course_id':'5','clazz_id':'105'}]}
    assert engine.item_payload(flat)['todo_chapters']==0 and len(flat.tasks)==1
    engine._stop_requested=True
    assert (await call(continuation,'POST',data=flat_body))==(200,{'state':'cancelled'})
    engine._stop_requested=False
    assert (await call(continuation,'POST',data=flat_body))==(200,{'state':'started'})
    await asyncio.to_thread(engine._run_worker.join,5)
    assert not engine._run_worker.is_alive() and [c for c,_ in runs]==['1','2','5']
    flat.status='ready'
    assert (await call(continuation,'POST',data=flat_body))==(200,{'state':'empty'})
    checks.append('flat task queue dispatches pending task points independently of zero chapter counters')
    checks.append('original worker stays live and finishes once, then only selected new tasks run with saved options and progress')
    checks.append('pending removal, ended, completed, loading and user-stopped courses never start a second worker')
asyncio.run(test_routes())
checks.append('authenticated ASGI routes work with original app and reject foreign origins; activation is idempotent')
checks.append('real queue-add/start routes and shipped scheduler complete the synthetic course')
engine._after_courses_loaded();assert probes==['probe']
assert store.get('task.progress.keep')=={'state':'done','seconds':123}
watcher.close();engine.stop_and_wait(timeout=2)
result={'passed':True,'checks':checks,'network':'blocked','record':str(Q)}
(Q/'result.json').write_text(json.dumps(result,ensure_ascii=False,indent=2),'utf-8')
print(json.dumps(result,ensure_ascii=True))
