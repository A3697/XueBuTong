"""Shipped 1.3.1 parsers, scheduler, video executor and HTTP routes; no network."""
import asyncio, html, html.parser, json, logging, os, socket, sys, tempfile, unittest
from pathlib import Path
from types import SimpleNamespace as NS
from unittest.mock import patch

SOURCE=Path(__file__).resolve().parents[1]
RUNTIME=Path(os.environ['XBT_RUNTIME_ROOT'])/'star-runtime'
DATA=Path(tempfile.mkdtemp(prefix='enhancement-runtime-',dir=os.environ['XBT_QA_ROOT']))
sys.dont_write_bytecode=True
sys.path[:0]=[str(SOURCE/'src/fusion'),str(RUNTIME)]
DLLS=[os.add_dll_directory(str(p)) for p in {RUNTIME,*[p.parent for p in RUNTIME.rglob('*.pyd')]}]
os.chdir(DATA)
def blocked(*a,**k):raise AssertionError('Offline runtime tests forbid external network')
original_connect=socket.socket.connect
def local_pipe(self,address):
    if isinstance(address,tuple) and address[0] in ('127.0.0.1','::1'):return original_connect(self,address)
    return blocked()
socket.socket.connect=local_pipe
socket.socket.connect_ex=socket.create_connection=blocked
import core.paths
core.paths.user_data_dir=lambda:DATA
logging.disable(logging.CRITICAL)
import requests
from core.storage import KeyValueStore
from core.models import Course,TaskPoint
from core.taskpoint import Chapter
import core.taskpoint as taskpoint
import core.video as video
from core.scheduler import TaskRunner,TaskResult
from engine.app import AppEngine
from engine.models import QueueItem
from server.app import create_app
from server.events import EventHub
from integration_state import IntegrationState,TaskEvidence,QUEUE_KEY
import video_speed_policy as policy
policy.install(taskpoint)

def video_task(job=True,school=0,frame=1,fid='2644'):
    prop={'objectid':'1'*32,'name':'Synthetic video','doublespeed':0}
    attachment={'type':'video','jobid':'synthetic-video','property':prop}
    if job:attachment['job']=True
    else:attachment['isPassed']=True
    card={'defaults':{'schooldoublespeed':school,'cFid':fid},'attachments':[attachment]}
    markup='<script>try { mArg = '+json.dumps(card)+'; } catch(e) {}</script><iframe module="insertvideo" data="'+html.escape(json.dumps({'objectid':'1'*32,'_jobid':'synthetic-video','doublespeed':frame}),quote=True)+'"></iframe>'
    return taskpoint.parse_task_points(taskpoint.parse_cards_js(markup),'c')[0]

class RuntimeTests(unittest.TestCase):
    def setUp(self):
        self.folder=Path(tempfile.mkdtemp(dir=DATA))
        self.store=KeyValueStore(self.folder/'state.json')
        self.events=[]
        self.engine=AppEngine(store=self.store,emit=self.events.append,base_dir=self.folder)
        self.item=QueueItem(course=Course(course_id='1',clazz_id='2',name='Synthetic course'),chapter_id='0',lazy=True)
        self.item.chapters=[Chapter(chapter_id='c',name='Synthetic chapter',jobcount=2,unfinishcount=2)]
        self.item.chapter_state={'c':'done'}
        self.item.status='ready'
        self.engine.queue.append(self.item)

    def scan_fixture(self, complete=39, remaining=7):
        self.item.chapters=[];self.item.chapter_points={};self.item.chapter_state={}
        state=IntegrationState(self.engine,self.store,instrument_video=False)
        for i in range(complete+remaining):
            cid=str(i)
            self.item.chapters.append(Chapter(chapter_id=cid,name='Chapter '+cid,jobcount=2,unfinishcount=2))
            self.item.chapter_state[cid]='done' if i<complete else 'pending'
            tasks=[TaskPoint(chapter_id=cid,name='Video',task_type='video',finished=i<complete,
                              extra={'objectid':'video-'+cid}),
                   TaskPoint(chapter_id=cid,name='Quiz',task_type='workid',finished=True,
                             extra={'is_job':False,'job_id':'quiz-'+cid,'completion_verified':i<complete})]
            self.item.chapter_points[cid]=tasks
            self.engine.cache_chapter_points(self.item,cid,tasks)
        state.save_queue()
        return state

    def run_scan(self, engine, ignore=False):
        reads=[]
        engine.session=NS();engine.user=NS(uid='fixture',name='Synthetic')
        def acquire(item,chapter):
            reads.append(chapter.chapter_id)
            tasks=[TaskPoint(chapter_id=chapter.chapter_id,name='Video',task_type='video',finished=True),
                   TaskPoint(chapter_id=chapter.chapter_id,name='Quiz',task_type='workid',finished=True,
                             extra={'isPassed':True,'job_id':'quiz-'+chapter.chapter_id})]
            item.chapter_points[chapter.chapter_id]=tasks
            engine.cache_chapter_points(item,chapter.chapter_id,tasks)
            return tasks
        engine.ensure_chapter_points=acquire
        # Keep shipped selection, lazy loop, scheduler, events and persistence.
        executor=NS(execute=lambda task,runner:TaskResult(success=True,finished=True))
        engine._run_one=lambda item,index,args:engine._run_lazy(item,index,{'video':executor,'workid':executor},
            {'course_id':item.course.course_id,'clazz_id':item.course.clazz_id},bool(args.get('ignore_progress')))
        engine.start_run({'ignore_progress':ignore})
        if engine._run_worker:
            engine._run_worker.join(5)
            self.assertFalse(engine._run_worker.is_alive())
        return reads

    def test_startup_scans_only_seven_remaining_chapters_after_restart(self):
        self.scan_fixture()
        self.item.chapter_state['39']='failed'
        self.engine._emit_fn({'type':'queue.item','payload':{'index':0}})
        restored_engine=AppEngine(store=self.store,emit=lambda e:None,base_dir=self.folder)
        restored=IntegrationState(restored_engine,self.store,instrument_video=False)
        self.assertEqual([c.chapter_id for c in restored_engine.queue[0].todo_chapters()],list(map(str,range(39,46))))
        self.assertEqual(self.run_scan(restored_engine),list(map(str,range(39,46))))
        self.assertEqual(restored_engine.queue[0].todo_chapters(),[])
        self.assertFalse(restored.persistence_error)

    def test_ignore_progress_can_start_an_entirely_completed_course(self):
        self.scan_fixture(complete=2,remaining=0)
        self.assertEqual(self.item.todo_chapters(),[])
        self.assertEqual(self.run_scan(self.engine,ignore=True),['0','1'])
        self.assertFalse(self.store.get('config.ignore_progress',False),'Run argument must not rewrite preferences')
        self.assertEqual(self.item.todo_chapters(),[])

    def test_run_argument_overrides_changed_setting_and_context_is_restored(self):
        self.scan_fixture(complete=2,remaining=1)
        self.store.set('config.ignore_progress',True)
        self.assertEqual(len(self.item.todo_chapters()),3)
        self.assertEqual(self.run_scan(self.engine,ignore=False),['2'])
        self.assertEqual(len(self.item.todo_chapters()),3)

    def test_unverified_failed_mixed_missing_and_changed_chapters_are_not_skipped(self):
        state=self.scan_fixture(complete=7,remaining=0)
        self.item.chapter_points['0'][1].extra['completion_verified']=False
        self.item.chapter_state['1']='failed'
        state._task_states[('1','2','0','task')]={'2:0':'partial'}
        self.item.chapter_points['3'][0].finished=False
        self.item.chapters[4].jobcount=3
        self.item.chapters[5].name='Changed chapter'
        self.item.chapter_points['6']=[]
        state.save_queue()
        self.assertEqual([c.chapter_id for c in self.item.todo_chapters()],list(map(str,range(7))))
        # A new chapter has no completion evidence even when the catalog claims done.
        self.item.chapters.append(Chapter(chapter_id='new',name='New',jobcount=1,unfinishcount=1))
        self.item.chapter_state['new']='done'
        self.assertIn('new',[c.chapter_id for c in self.item.todo_chapters()])

    def test_explicit_reload_invalidates_scan_shortcut_without_clearing_progress(self):
        loads=[]
        self.engine.request_load=lambda item,force=False:loads.append(force)
        state=self.scan_fixture(complete=2,remaining=0)
        history={'0':{'state':'done','name':'Video'}}
        self.store.set('task.progress.1.2.0',history)
        self.assertEqual(self.item.todo_chapters(),[])
        self.engine.request_load(self.item,force=True)
        self.assertEqual(loads,[True])
        self.assertEqual(len(self.item.todo_chapters()),2)
        self.assertEqual(self.store.get('task.progress.1.2.0'),history)
        restored_engine=AppEngine(store=self.store,emit=lambda e:None,base_dir=self.folder)
        IntegrationState(restored_engine,self.store,instrument_video=False)
        self.assertEqual(len(restored_engine.queue[0].todo_chapters()),2)

    def test_actual_multicard_scheduler_and_http_projection_survive_restart(self):
        # Each card's original parser can start from index 0.
        tasks=[TaskPoint(chapter_id='c',name='Video',task_type='video',finished=True,index=0),
               TaskPoint(chapter_id='c',name='Quiz',task_type='workid',index=0,
                         extra={'is_job':False,'job_id':'same-quiz'})]
        self.item.chapter_points={'c':tasks}
        state=IntegrationState(self.engine,self.store,instrument_video=False)
        def execute(task,runner):
            task.extra['completion_verified']=True
            return TaskResult(success=True,finished=True,message='Synthetic platform readback')
        runner=self.engine._make_runner(self.item,0,tasks,'1.2.c',{'workid':NS(execute=execute)}, {})
        self.engine._runner=runner
        runner.run()
        self.assertTrue(self.store.get(QUEUE_KEY)['items'][0]['chapter_points']['c'][1]['completion_verified'])
        fresh=TaskPoint(chapter_id='c',name='Quiz',task_type='workid',finished=True,index=0,
                        extra={'is_job':False,'job_id':'same-quiz'})
        self.item.chapter_points['c']=[tasks[0],fresh]
        self.engine.cache_chapter_points(self.item,'c',[tasks[0],fresh])
        state.observe({'type':'task.event','payload':{'queue_index':0,'chapter_id':'c','index':1,'status':'skipped'}})
        self.assertTrue(fresh.extra['completion_verified'])
        self.assertEqual([r['index'] for r in self.store.get(QUEUE_KEY)['items'][0]['chapter_points']['c']],[0,1])
        self.verify_http(self.engine,state)
        restored_engine=AppEngine(store=self.store,emit=lambda e:None,base_dir=self.folder)
        restored=IntegrationState(restored_engine,self.store,instrument_video=False)
        self.verify_http(restored_engine,restored)

    def verify_http(self,engine,state,expected_status='skipped'):
        app=create_app(web_dir=RUNTIME/'web/dist',hub=EventHub(),engine=engine,token='fixture-token',on_shutdown_request=lambda:None)
        async def get(token=None):
            messages=[];sent=False;finished=asyncio.Event()
            async def receive():
                nonlocal sent
                if not sent:
                    sent=True;return {'type':'http.request','body':b'','more_body':False}
                await finished.wait()
                return {'type':'http.disconnect'}
            async def send(message):
                messages.append(message)
                if message['type']=='http.response.body' and not message.get('more_body'):finished.set()
            headers=[(b'host',b'127.0.0.1:12345')]+([(b'x-token',token.encode())] if token else [])
            scope={'type':'http','asgi':{'version':'3.0'},'http_version':'1.1','scheme':'http','method':'GET',
                   'path':'/api/queue/0/chapters','raw_path':b'/api/queue/0/chapters','query_string':b'',
                   'root_path':'','server':('127.0.0.1',12345),'client':('127.0.0.1',12000),'headers':headers}
            await asyncio.wait_for(TaskEvidence(app,state)(scope,receive,send),10)
            status=next(m['status'] for m in messages if m['type']=='http.response.start')
            raw=b''.join(m.get('body',b'') for m in messages if m['type']=='http.response.body')
            return status,json.loads(raw)
        async def check():
            denied,_=await get()
            self.assertNotEqual(denied,200,'Original authentication must remain active')
            status,payload=await get('fixture-token')
            self.assertEqual(status,200,str(payload)[:300])
            row=next(c for c in payload['chapters'] if c['id']=='c')['tasks'][1]
            self.assertTrue(row['completion_verified'],row)
            self.assertEqual(row['index'],1)
            self.assertEqual(row['status'],expected_status)
        asyncio.run(check())

    def test_legacy_completed_optional_quiz_is_read_back_before_original_skip(self):
        from core import work
        for force in (False,True):
            with self.subTest(force=force):
                self.store.set('config.fusion_answer_policy',{'settings':{'work-when-no-job':force}})
                self.store.set('task.progress.1.2.c',{'1':{'state':'done','name':'Quiz'}})
                tasks=[TaskPoint(chapter_id='c',name='Video',task_type='video',finished=True,index=0),
                       TaskPoint(chapter_id='c',name='Quiz',task_type='workid',finished=True,index=0,
                                 extra={'is_job':False,'job_id':'legacy-quiz-'+str(force)})]
                self.item.chapter_points={'c':tasks}
                state=getattr(self.engine,'_integration_state_adapter',None)
                if state is None:
                    state=IntegrationState(self.engine,self.store,instrument_video=False)
                    self.engine._integration_state_adapter=state
                executor=work.WorkExecutor(session=NS(),auto_submit=False,threshold=100)
                with patch.object(executor,'_resolve_ids',return_value=('work','job')), \
                     patch.object(executor,'_load_work_page',return_value=TaskResult(success=True,finished=True)) as read, \
                     patch.object(executor,'execute',side_effect=AssertionError('Legacy completion must not execute')), \
                     patch.object(work,'submit_work',side_effect=AssertionError('Readback must not submit')):
                    runner=self.engine._make_runner(self.item,0,tasks,'1.2.c',{'workid':executor},{})
                    self.engine._runner=runner
                    runner.run()
                    read.assert_called_once()
                self.assertTrue(tasks[1].extra['completion_verified'])
                self.verify_http(self.engine,state,'server_done')
        restored_engine=AppEngine(store=self.store,emit=lambda e:None,base_dir=self.folder)
        restored=IntegrationState(restored_engine,self.store,instrument_video=False)
        self.verify_http(restored_engine,restored,'server_done')

    def test_legacy_readback_does_not_confirm_editable_failed_or_unrelated_records(self):
        from core import work
        import answer_confirmation
        state=IntegrationState(self.engine,self.store,instrument_video=False)
        executor=work.WorkExecutor(session=NS(),auto_submit=False,threshold=100)
        cases=[('editable','done','Quiz',False),('network','done','Quiz',False),
               ('unrelated','done','Different quiz',False),('failed','failed','Quiz',False)]
        for case,old_state,old_name,expected in cases:
            with self.subTest(case=case):
                task=TaskPoint(chapter_id='c',name='Quiz',task_type='workid',finished=True,
                               extra={'is_job':False,'job_id':'different-'+case})
                self.store.set('task.progress.1.2.c',{'0':{'state':old_state,'name':old_name}})
                reader=patch.object(answer_confirmation,'_read',side_effect=TimeoutError) if case=='network' else \
                       patch.object(answer_confirmation,'_read',return_value=(NS(fields=[]),False))
                with reader as read,patch.object(work,'submit_work',side_effect=AssertionError('No writes')):
                    state._verify_legacy_completion(self.item,[task],NS(wait_if_paused=lambda:True),{'workid':executor})
                    self.assertFalse(task.extra.get('completion_verified',False))
                    self.assertEqual(read.call_count,1 if case in ('editable','network') else 0)

    def test_real_parser_and_video_executor_receive_two_one_and_saved_manual_speed(self):
        self.store.set('config.beisu',3.5)
        prefs=self.folder/'preferences.json'
        calls=[]
        class Session:
            headers,cookies={},{}
            def send(self,*a,**k):raise AssertionError('No HTTP expected')
            get=post=request=send
        state=IntegrationState(self.engine,self.store,preferences_path=prefs,video_module=video,
                               requests_module=NS(sessions=NS(Session=Session)))
        executor=video.VideoExecutor(session=Session(),sleeper=lambda seconds:None,
                                    report_interval=0,retry_times=0,retry_interval=0)
        def info(*a,**k):return video.VideoInfo(status='success',object_id='1'*32,duration=120,dtoken='fixture')
        def urls(*a,**k):calls.append(k['beisu']);return []
        with patch.object(video,'get_video_info',info),patch.object(video,'build_progress_urls',urls):
            cases=[(video_task(job=False),True,2,'non_job_video_allowed'),
                   (video_task(job=True),True,1,'school_disallowed'),
                   (video_task(job=False,fid='259036'),True,1,'institution_below_2x'),
                   (video_task(job=False,fid=''),True,1,'institution_unknown'),
                   (video_task(job=False),False,3.5,'auto_disabled')]
            for task,enabled,speed,reason in cases:
                with self.subTest(enabled=enabled,speed=speed,reason=reason):
                    prefs.write_text(json.dumps({'autoVideo2x':enabled}),encoding='utf8')
                    runner=TaskRunner([],{},store=self.store,context={'fid':'2644','uid':'fixture','clazz_id':'2','report_url':'https://fixture.invalid/report'})
                    runner._integration_state_adapter=state
                    calls.clear();executor.execute(task,runner)
                    self.assertTrue(calls)
                    self.assertEqual(set(calls),{speed})
                    observed=state.monitor_progress()['video']
                    self.assertEqual((observed['beisu'],observed['decision_reason']),(speed,reason))
                    self.assertFalse(observed['active'])
        self.assertEqual(self.store.get('config.beisu'),3.5)

if __name__=='__main__':unittest.main()
