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

def video_task(job=True,school=0,frame=1,fid='2644',audio=False,layout='nested'):
    prop={'objectid':'1'*32,'name':'Synthetic video','doublespeed':0}
    attachment={'type':'audio' if audio else 'video','jobid':'synthetic-video','property':prop}
    if layout in ('top','both'):attachment['objectId']=prop['objectid']
    if layout=='top':del prop['objectid']
    if audio:prop['doublespeed']=frame;prop['name']='fixture.mp3'
    if job:attachment['job']=True
    else:attachment['isPassed']=True
    card={'control':True,'defaults':{'schooldoublespeed':school,'cFid':fid},'attachments':[attachment]}
    markup='<script>try { mArg = '+json.dumps(card)+'; } catch(e) {}</script><iframe '+('module="insertaudio" src="/ananas/modules/audio/index_new.html"' if audio else 'module="insertvideo"')+' data="'+html.escape(json.dumps({'objectid':'1'*32,'_jobid':'synthetic-video','doublespeed':frame}),quote=True)+'"></iframe>'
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

    def test_execution_settings_rollback_preserves_unflushed_progress_and_missing_keys(self):
        from integration_controls import RunOptionsWriteError, run_options, save_run_options
        state = IntegrationState(self.engine, self.store, instrument_video=False)
        state.save_queue()
        keep = {'0': {'state': 'done'}}
        for initialized in (False, True):
            if initialized:
                save_run_options(self.store, 6, False)
            before = run_options(self.store)
            disk = self.store.path.read_bytes()
            with patch.object(self.store, '_save', side_effect=OSError('storage busy')):
                with self.assertRaises(OSError):
                    self.store.set('task.progress.pending', keep)
                with self.assertRaises(RunOptionsWriteError):
                    save_run_options(self.store, 3, True)
                self.assertEqual(run_options(self.store), before)
                with self.assertRaises(RunOptionsWriteError):
                    state.set_playback(2)
                self.assertEqual(run_options(self.store), before)
                self.assertEqual(self.store.path.read_bytes(), disk)
                for key in ('config.beisu', 'config.ignore_progress'):
                    self.assertEqual(self.store.contains(key), initialized)
            state.save_queue()
            saved = KeyValueStore(self.store.path)
            self.assertEqual(saved.get('task.progress.pending'), keep)
            self.assertEqual(run_options(saved), before)
        with patch.object(self.store, '_save', wraps=self.store._save) as commit:
            save_run_options(self.store, 3, True)
            commit.assert_called_once_with()
        self.assertEqual(state.set_playback(4)['beisu'], 4)
        self.assertTrue(run_options(KeyValueStore(self.store.path))['ignore_progress'])

    def test_locked_execution_routes_return_previous_settings_and_only_valid_edits_commit(self):
        from integration_controls import install_routes, run_options, save_run_options
        state = IntegrationState(self.engine, self.store, instrument_video=False)
        save_run_options(self.store, 6, False)
        before = run_options(self.store)
        app = create_app(web_dir=RUNTIME/'web/dist', hub=EventHub(), engine=self.engine, token='fixture-token')
        install_routes(app, token='fixture-token', host='127.0.0.1', port=12345, store=self.store, state=state)

        async def put(route, value):
            path = '/api/integration/' + route
            messages = []
            async def receive():
                return {'type': 'http.request', 'body': json.dumps(value).encode(), 'more_body': False}
            async def send(message):
                messages.append(message)
            scope = {'type': 'http', 'asgi': {'version': '3.0'}, 'http_version': '1.1', 'scheme': 'http',
                     'method': 'PUT', 'path': path, 'raw_path': path.encode(), 'query_string': b'',
                     'root_path': '', 'server': ('127.0.0.1', 12345), 'client': ('127.0.0.1', 12000),
                     'headers': [(b'host', b'127.0.0.1:12345'), (b'x-token', b'fixture-token'),
                                 (b'content-type', b'application/json')]}
            await app(scope, receive, send)
            return messages[0]['status'], json.loads(b''.join(m.get('body', b'') for m in messages))

        for route, body in [('run-options', {'ignore_progress': True}), ('run-options', {'beisu': 3}),
                            ('run-options', {'beisu': 3, 'ignore_progress': True}), ('playback', {'beisu': 3})]:
            with self.subTest(route=route, body=body), self.store.path.open('rb'):
                status, reply = asyncio.run(put(route, body))
                self.assertEqual(status, 503)
                self.assertEqual(reply['error'], 'run_options_save_failed')
                self.assertEqual(reply['options'], before)
                self.assertEqual(run_options(self.store), before)
            state.save_queue()
            self.assertEqual(run_options(KeyValueStore(self.store.path)), before)
            self.assertEqual(asyncio.run(put(route, {'beisu': 0}))[0], 400)
        self.assertEqual(asyncio.run(put('run-options', {'ignore_progress': True}))[0], 200)
        revision = state.monitor_progress()['revision']
        self.assertEqual(asyncio.run(put('run-options', {'beisu': 2}))[0], 200)
        snapshot = state.monitor_progress()
        self.assertGreater(snapshot['revision'], revision)
        self.assertEqual(snapshot['playback']['beisu'], 2)
        self.assertEqual(asyncio.run(put('playback', {'beisu': 3}))[0], 200)
        self.assertEqual(run_options(KeyValueStore(self.store.path)), {**before, 'beisu': 3, 'ignore_progress': True})

    def test_speed_revision_prevents_rollback_over_same_value_or_newer_edit(self):
        from integration_controls import PlaybackConflict, RunOptionsWriteError, save_run_options
        state = IntegrationState(self.engine, self.store, instrument_video=False)
        self.assertEqual(state.playback()['revision'], 0)
        self.assertFalse(state.playback()['configured'])
        original = state.set_playback(6, expected_revision=0, initialize=True)
        first = state.set_playback(3, expected_revision=original['revision'])
        second = save_run_options(self.store, 2, False)
        same = save_run_options(self.store, 3, False)
        latest = save_run_options(self.store, 3, False)
        self.assertGreater(latest, same)
        self.assertGreater(same, second)
        with self.assertRaises(PlaybackConflict):
            state.set_playback(6, expected_revision=first['revision'])
        with self.assertRaises(PlaybackConflict):
            state.set_playback(6, expected_revision=latest, initialize=True)
        with patch.object(self.store, '_save', side_effect=OSError('locked')), self.assertRaises(RunOptionsWriteError):
            state.set_playback(4, expected_revision=latest)
        save_run_options(self.store, 6, True, edit_speed=False)
        self.assertEqual(state.playback()['revision'], latest)
        self.assertEqual(state.playback()['beisu'], 3)
        disk = KeyValueStore(self.store.path)
        self.assertEqual(disk.get('integration.playback_revision'), latest)
        self.assertEqual(disk.get('config.beisu'), 3)

    def test_deferred_progress_retries_current_account_snapshot_without_replay(self):
        from course_watch import CourseWatch
        state=IntegrationState(self.engine,self.store,instrument_video=False)
        watch=CourseWatch(self.engine,self.store)
        runner=TaskRunner([],{},store=self.store,state_key='task.progress.1.2.c')
        state._guard_task_progress(runner)
        state.save_queue()
        first={'0':{'state':'done','name':'first'}}
        latest=dict(first)
        latest['1']={'state':'done','name':'second'}
        error=PermissionError('busy')
        error.winerror=32
        with patch.object(self.store,'_save',side_effect=error):
            runner._save_progress(first)
            runner._save_progress(latest)
            watch.tick()
        self.assertTrue(state._queue_write_blocked)
        self.assertEqual(state.persistence_error,'PermissionError')
        self.assertIsNone(KeyValueStore(self.folder/'state.json').get(runner.state_key))
        self.item.status='done'
        watch.tick()
        self.assertFalse(state._queue_write_blocked or state.persistence_error)
        saved=KeyValueStore(self.folder/'state.json')
        self.assertEqual(saved.get(runner.state_key),latest)
        self.assertEqual(saved.get(QUEUE_KEY)['items'][0]['status'],'done')
        # If the key has not been accepted, or the fault is unrelated,
        # preserve the original exception instead of assuming durability.
        for code,progress in [(5,first),(87,latest)]:
            error.winerror=code
            with patch.object(self.store,'set',side_effect=error),self.assertRaises(PermissionError):
                runner._save_progress(progress)
        self.assertTrue(watch.close())

    def test_worker_exit_does_not_leave_an_orphaned_running_item(self):
        state=IntegrationState(self.engine,self.store,instrument_video=False)
        self.item.status=self.item.chapter_state['c']='running'
        self.engine.emit({'type':'task.event','payload':{'queue_index':0,'chapter_id':'c','index':0,'status':'running'}})
        self.engine.emit({'type':'run.done','payload':{}})
        self.assertEqual(self.item.status,'failed')
        saved=KeyValueStore(self.folder/'state.json').get(QUEUE_KEY)['items'][0]
        self.assertEqual((saved['status'],saved['chapter_state']['c'],saved['task_states']['c:0']),('failed',)*3)
        self.assertTrue(saved['error'])
        self.assertFalse(state.persistence_error)
        self.item.status='running'
        self.engine.emit({'type':'queue.item','payload':{'index':0,'item':{'error':saved['error']}}})
        self.assertFalse(self.item.error)
        self.assertFalse(self.events[-1]['payload']['item']['error'])
        self.assertFalse(KeyValueStore(self.folder/'state.json').get(QUEUE_KEY)['items'][0]['error'])
        self.item.error='specific diagnostic'
        self.engine.emit({'type':'queue.changed','payload':{}})
        self.assertEqual(self.item.error,'specific diagnostic')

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

    def test_restored_lazy_queue_loads_missing_catalogues_and_runs_pending_tail(self):
        adapter=self.scan_fixture(complete=2,remaining=0)
        self.item.status='done'
        for n in ('2','3'):
            item=QueueItem(course=Course(course_id=n,clazz_id=n,name='Pending '+n),chapter_id='0',lazy=True)
            item.status='ready';self.engine.queue.append(item)
        adapter.save_queue()
        restored_engine=AppEngine(store=self.store,emit=lambda e:None,base_dir=self.folder)
        restored=IntegrationState(restored_engine,self.store,instrument_video=False)
        self.assertEqual([x.course.course_id for x in restored._needs_load],['2','3'])
        self.assertFalse(restored.monitor_progress()['queue']['restore_ready'])
        loaded=[]
        def load(item):
            loaded.append(item.course.course_id)
            item.chapters=[Chapter(chapter_id=item.course.course_id,name='Pending',jobcount=1,unfinishcount=1)]
            item.chapter_state={item.course.course_id:'pending'};item.status='ready'
        restored_engine.request_load=load
        restored_engine.session=NS();restored_engine.user=NS(uid='fixture',name='Synthetic')
        restored._after_login();restored._after_login()
        self.assertEqual(loaded,['2','3'])
        self.assertTrue(restored.monitor_progress()['queue']['restore_ready'])
        self.assertEqual(self.run_scan(restored_engine),['2','3'])
        self.assertEqual(restored_engine.queue[0].status,'done')
        self.assertTrue(all(not x.todo_chapters() for x in restored_engine.queue))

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

    def test_progress_refresh_keeps_native_auth_and_allows_other_requests(self):
        import threading
        from integration_controls import install_routes
        engine = self.engine
        hub = EventHub()
        state = IntegrationState(engine, self.store, instrument_video=False)
        app = create_app(web_dir=RUNTIME/'web/dist', hub=hub, engine=engine, token='fixture-token',
                         on_shutdown_request=lambda: None)
        install_routes(app, token='fixture-token', host='127.0.0.1', port=12345, store=self.store, state=state)

        async def get(path, token=b'fixture-token'):
            messages = []
            path, _, query = path.partition('?')
            async def receive():
                return {'type': 'http.request', 'body': b'', 'more_body': False}
            async def send(message):
                messages.append(message)
            scope = {'type': 'http', 'asgi': {'version': '3.0'}, 'http_version': '1.1', 'scheme': 'http',
                     'method': 'GET', 'path': path, 'raw_path': path.encode(), 'query_string': query.encode(),
                     'root_path': '', 'server': ('127.0.0.1', 12345), 'client': ('127.0.0.1', 12000),
                     'headers': [(b'host', b'127.0.0.1:12345'), (b'x-token', token)]}
            await app(scope, receive, send)
            status = next(m['status'] for m in messages if m['type'] == 'http.response.start')
            return status, json.loads(b''.join(m.get('body', b'') for m in messages))

        async def run():
            loop = asyncio.get_running_loop()
            hub.bind_loop(loop)
            entered, release = asyncio.Event(), threading.Event()
            calls = []
            def read(*, refresh=False):
                calls.append(refresh)
                if not refresh:
                    raise ValueError('fixture error')
                loop.call_soon_threadsafe(entered.set)
                release.wait(2)
                return {'fixture': {'completed': 3}}
            engine.course_progress = read
            self.assertEqual((await get('/api/progress?refresh=1', b'wrong'))[0], 401)
            self.assertEqual((await get('/api/progress?refresh=invalid'))[0], 422)
            self.assertEqual(calls, [])
            pending = asyncio.create_task(get('/api/progress?refresh=1'))
            try:
                await asyncio.wait_for(entered.wait(), 3)
                following = asyncio.create_task(get('/api/progress'))
                for path in ('/api/run', '/api/queue', '/api/integration/monitor-progress'):
                    self.assertEqual((await get(path))[0], 200)
                await asyncio.sleep(0)
                self.assertFalse(pending.done() or following.done())
                self.assertEqual(calls, [True])
            finally:
                release.set()
            self.assertEqual(await pending, (200, {'courses': {'fixture': {'completed': 3}}, 'error': ''}))
            self.assertEqual(await following, (200, {'courses': {}, 'error': 'ValueError: fixture error'}))
            self.assertEqual(calls, [True, False])

        asyncio.run(run())

    def test_native_chapter_handoff_keeps_local_indices_in_both_http_views(self):
        import engine.app as native
        import threading
        engine, item = self.engine, self.item
        engine.session = NS()
        engine.user = NS(uid='fixture', fid='2644', name='Synthetic')
        item.chapters = []
        item.chapter_state = {}
        groups = {}
        for cid, count in [('83', 3), ('90', 0), ('91', 5)]:
            item.chapters.append(Chapter(chapter_id=cid, name=cid, layer=2 if count else 1,
                                         jobcount=count, unfinishcount=count))
            item.chapter_state[cid] = 'pending'
            groups[cid] = [TaskPoint(chapter_id=cid, index=0, name=cid+'-'+str(i), task_type='video',
                                    finished=cid == '83' and i == 0, extra={'is_job': not (cid == '83' and i == 0)}) for i in range(count)]
        state = IntegrationState(engine, self.store, instrument_video=False)
        def acquire(row, chapter):
            cid = chapter.chapter_id
            row.chapter_points[cid] = groups[cid]
            engine.cache_chapter_points(row, cid, groups[cid])
            return groups[cid]
        engine.ensure_chapter_points = acquire
        engine._check_job_consistency = lambda *a, **kw: None
        engine._visit_empty_chapters_after_run = lambda *a, **kw: None
        active, release = threading.Event(), threading.Event()
        def execute(task, runner):
            if task.name == '91-0':
                active.set()
                assert release.wait(10)
            return TaskResult(success=True, finished=True, message='Synthetic completed')
        with patch.object(native, 'extract_defaults', return_value={}), \
             patch.object(native, 'default_executors', return_value={'video': NS(execute=execute)}):
            engine.start_run({'ignore_progress': False})
            try:
                self.assertTrue(active.wait(4))
                self.assertEqual(engine.snapshot()['run']['task_total'], 5)
                self.assertEqual(len(item.tasks), 5)
                tasks = asyncio.run(self.http_payload(engine, state, 'tasks'))['tasks']
                tree = asyncio.run(self.http_payload(engine, state, 'chapters'))['chapters']
                self.assertEqual([t['index'] for t in tasks], [0,1,2,0,1,2,3,4])
                self.assertEqual([(t['chapter_id'], t['index']) for t in tasks if t.get('status') == 'running'], [('91',0)])
                self.assertEqual(tasks[0]['status'], 'server_done')
                for chapter in tree:
                    flat = [t for t in tasks if t['chapter_id'] == chapter['id']]
                    for key in ('index', 'name', 'server_done', 'completion_verified', 'status'):
                        self.assertEqual([t.get(key) or None if key == 'status' else t.get(key) for t in flat],
                                         [t.get(key) or None if key == 'status' else t.get(key) for t in chapter['tasks']], key)
            finally:
                release.set()
                engine._run_worker.join(5)
            self.assertFalse(engine._run_worker.is_alive())
            tasks = asyncio.run(self.http_payload(engine, state, 'tasks'))['tasks']
            self.assertEqual([t.get('status') for t in tasks], ['server_done'] + ['ok'] * 7)
            self.assertFalse(state.persistence_error)

    def test_partial_native_response_survives_point_refresh_before_overlay(self):
        item = self.item
        points = [TaskPoint(chapter_id='c', name='Video'+str(i), task_type='video', finished=i == 1)
                  for i in range(3)]
        state = IntegrationState(self.engine, self.store, instrument_video=False)
        for i, status in enumerate(('running', 'server_done', 'failed')):
            state.observe({'type': 'task.event', 'payload': {'queue_index': 0, 'chapter_id': 'c',
                                                           'index': i, 'status': status}})
        original = state.task_payload
        def refresh(index, payload):
            item.tasks = item.chapter_points['c'] = points
            return original(index, payload)
        state.task_payload = refresh
        for endpoint in ('tasks', 'chapters'):
            with self.subTest(endpoint=endpoint):
                item.tasks = item.chapter_points['c'] = points[1:]
                response = asyncio.run(self.http_payload(self.engine, state, endpoint))
                rows = (response if endpoint == 'tasks' else response['chapters'][0])['tasks']
                self.assertEqual([(r['name'], r['index'], r.get('status'), r.get('server_done')) for r in rows],
                                 [('Video1', 1, 'server_done', True), ('Video2', 2, 'failed', False)])

    async def http_payload(self, engine, state, endpoint, *, check_auth=False):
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
            path = '/api/queue/0/' + endpoint
            scope={'type':'http','asgi':{'version':'3.0'},'http_version':'1.1','scheme':'http','method':'GET',
                   'path':path,'raw_path':path.encode(),'query_string':b'',
                   'root_path':'','server':('127.0.0.1',12345),'client':('127.0.0.1',12000),'headers':headers}
            await asyncio.wait_for(TaskEvidence(app,state)(scope,receive,send),10)
            status=next(m['status'] for m in messages if m['type']=='http.response.start')
            raw=b''.join(m.get('body',b'') for m in messages if m['type']=='http.response.body')
            return status,json.loads(raw)
        if check_auth:
            denied,_=await get()
            self.assertNotEqual(denied,200,'Original authentication must remain active')
        status,payload=await get('fixture-token')
        self.assertEqual(status,200,str(payload)[:300])
        return payload

    def verify_http(self, engine, state, expected_status='skipped'):
        payload = asyncio.run(self.http_payload(engine, state, 'chapters', check_auth=True))
        row=next(c for c in payload['chapters'] if c['id']=='c')['tasks'][1]
        self.assertTrue(row['completion_verified'],row)
        self.assertEqual(row['index'],1)
        self.assertEqual(row['status'],expected_status)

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
        def urls(*a,**k):calls.append((k['beisu'],k['dtype']));return []
        with patch.object(video,'get_video_info',info),patch.object(video,'build_progress_urls',urls):
            cases=[(video_task(job=False),True,2,'non_job_video_allowed'),
                   (video_task(job=True),True,1,'school_disallowed'),
                   (video_task(job=False,fid='259036'),True,1,'institution_below_2x'),
                   (video_task(job=False,fid=''),True,1,'institution_unknown'),
                     (video_task(audio=True,frame=1,fid='259036'),True,2,'audio_maximum_2x'),
                     (video_task(audio=True,frame=0),True,1,'audio_disallowed'),
                   (video_task(job=False),False,3.5,'auto_disabled')]
            for task,enabled,speed,reason in cases:
                with self.subTest(enabled=enabled,speed=speed,reason=reason):
                    prefs.write_text(json.dumps({'autoVideo2x':enabled}),encoding='utf8')
                    runner=TaskRunner([],{},store=self.store,context={'fid':'2644','uid':'fixture','clazz_id':'2','report_url':'https://fixture.invalid/report'})
                    runner._integration_state_adapter=state
                    calls.clear();executor.execute(task,runner)
                    self.assertTrue(calls)
                    kind='Audio' if (task.extra.get(policy.POLICY_KEY) or {}).get('media_kind')=='audio' else 'Video'
                    self.assertEqual(set(calls),{(speed,kind)})
                    observed=state.monitor_progress()['video']
                    self.assertEqual((observed['beisu'],observed['decision_reason']),(speed,reason))
                    self.assertFalse(observed['active'])
                    self.assertEqual(observed['media_kind'], 'audio' if kind == 'Audio' else 'video')
        self.assertEqual(self.store.get('config.beisu'),3.5)

    def test_real_media_executor_resumes_nested_and_top_level_cards_after_interruption(self):
        from media_progress import STORE_KEY, MediaCheckpoint, report_position
        class Interrupted(BaseException):pass
        class Session(requests.Session):
            def send(self,request,**kwargs):
                row=report_position(request.url)
                if row['current_seconds']>60:raise Interrupted
                reports.append((row['object_id'],row['job_id'],row['current_seconds']))
                response=requests.Response()
                response.request=request;response.url=request.url;response.status_code=200
                response._content=b'{"isPassed":false,"status":true}'
                return response
        self.store.set('config.beisu',1)
        state=IntegrationState(self.engine,self.store,video_module=video,
                               requests_module=NS(sessions=NS(Session=Session)))
        context={'fid':'2644','uid':'fixture','clazz_id':'2','report_url':'https://fixture.invalid/report'}
        def info(session,object_id,*a,**k):
            return video.VideoInfo(status='success',object_id=object_id,duration=360,dtoken='fixture')
        for layout in ('nested','top','both'):
            for start in (0,60):
                with self.subTest(layout=layout,start=start),patch.object(video,'get_video_info',info):
                    task=video_task(layout=layout)
                    task.chapter_id=layout
                    original=json.dumps(task.extra,sort_keys=True)
                    runner=TaskRunner([],{},store=self.store,context=context.copy())
                    runner._integration_state_adapter=state
                    reports=[]
                    executor=video.VideoExecutor(session=Session(),sleeper=lambda seconds:None,
                                                retry_times=0,retry_interval=0)
                    with self.assertRaises(Interrupted):
                        executor.execute(task,runner)
                    self.assertEqual(reports,[('1'*32,'synthetic-video',t) for t in range(start,61,60)])
                    self.assertEqual(json.dumps(task.extra,sort_keys=True),original)
                    observed=state.monitor_progress()['video']
                    self.assertEqual(observed['current_seconds'],60)
                    self.assertEqual(observed['resumed_from_seconds'],start or None)
                    self.assertFalse(observed['completed'] or observed['active'])
                    cp=MediaCheckpoint(self.store,task,context)
                    self.assertEqual(self.store.get(STORE_KEY)[cp.key]['current_seconds'],60)
        self.assertEqual(len(self.store.get(STORE_KEY)),3)

    def test_media_queue_requires_a_boolean_pass_for_this_execution(self):
        from media_progress import MediaCheckpoint, report_position

        class Session(requests.Session):
            def send(self,request,**kwargs):
                t=report_position(request.url)['current_seconds']
                sent.append(t)
                body={'status':True,'isPassed':False} if t<120 else reply
                response=requests.Response()
                response.request=request;response.url=request.url;response.status_code=200
                response._content=json.dumps(body).encode()
                return response

        def info(session,object_id,*args,**kwargs):
            return video.VideoInfo(status='success',object_id=object_id,duration=360,dtoken='fixture')

        state=IntegrationState(self.engine,self.store,video_module=video,
                               requests_module=NS(sessions=NS(Session=Session)))
        context={'fid':'2644','uid':'fixture','clazz_id':'2','report_url':'https://fixture.invalid/report'}
        self.store.set('config.beisu',1)
        cases=[('nested',True,True),('nested','false',True),('top','false',True),
               ('top','0',True),('nested','true',True),('nested',1,True),
               ('nested',0,True),('nested',True,False)]
        cases.extend(('nested',body,None) for body in ([{'isPassed':True}],[],True,1,2.5,'true',None))
        for i,(layout,value,status) in enumerate(cases):
            with self.subTest(layout=layout,value=value,status=status),patch.object(video,'get_video_info',info):
                task=video_task(layout=layout)
                task.chapter_id=cid=str(i)
                state_key='task.progress.1.2.'+cid
                self.item.chapter_points[cid]=[task]
                reply=value if status is None else {'status':status,'isPassed':value}
                sent=[];self.events.clear()
                executor=video.VideoExecutor(session=Session(),sleeper=lambda _:None,retry_times=0,retry_interval=0)
                runner=self.engine._make_runner(self.item,0,[task],state_key,{'video':executor},dict(context))
                self.engine._runner=runner
                runner.run()
                self.assertEqual(sent[:3],[0,60,120])
                accepted=status is True and value is True
                events=[e['payload']['status'] for e in self.events if e['type']=='task.event']
                self.assertEqual(events[-1],'ok' if accepted else 'failed')
                if status is None:
                    messages=[e['payload']['message'] for e in self.events if e['type']=='task.event']
                    if value is None:
                        self.assertIn('已重试 0 次',messages[-1])
                        self.assertIn('媒体进度回执为空',messages[-1])
                    else:
                        self.assertIn('媒体进度回执格式异常',messages[-1])
                stored=KeyValueStore(self.folder/'state.json')
                progress=stored.get(state_key,{})
                self.assertEqual(progress.get('0',{}).get('state')=='done',accepted)
                cp=MediaCheckpoint(stored,task,context)
                monitor=state.monitor_progress()['video']
                self.assertFalse(monitor['active'])
                self.assertEqual(monitor['percent'],100 if accepted else 16.67)
                for source in (cp.saved,monitor):
                    self.assertIs(source['completed'],accepted)
                    self.assertEqual(source['current_seconds'],120 if accepted else 60)

    def test_media_does_not_translate_an_unrelated_attribute_error(self):
        state=IntegrationState(self.engine,self.store,video_module=video,requests_module=requests)
        runner=TaskRunner([],{},store=self.store,context={'fid':'2644','uid':'fixture','clazz_id':'2',
                                                         'report_url':'https://fixture.invalid/report'})
        runner._integration_state_adapter=state
        executor=video.VideoExecutor(session=requests.Session(),sleeper=lambda _:None,retry_times=0)
        def unexpected(*args,**kwargs):
            return [].get('unrelated')
        with patch.object(video,'get_video_info',unexpected),self.assertRaises(AttributeError):
            executor.execute(video_task(),runner)
        self.assertFalse(state.monitor_progress()['video']['active'])

    def test_media_renewal_preserves_initial_resume_and_actual_reports(self):
        import time
        from media_progress import MediaCheckpoint, report_position

        class Session(requests.Session):
            def send(self, request, **kwargs):
                current=report_position(request.url)['current_seconds']
                reports.append(current)
                response=requests.Response()
                response.request=request;response.url=request.url;response.status_code=200
                response._content=json.dumps({'isPassed':current==480,'status':True}).encode()
                return response

        def info(session,object_id,*args,**kwargs):
            return video.VideoInfo(status='success',object_id=object_id,duration=480,dtoken='fixture')

        prefs=self.folder/'preferences.json'
        prefs.write_text('{"autoVideo2x":true}',encoding='utf8')
        state=IntegrationState(self.engine,self.store,preferences_path=prefs,video_module=video,
                               requests_module=NS(sessions=NS(Session=Session)))
        context={'fid':'2644','uid':'fixture','clazz_id':'2','report_url':'https://fixture.invalid/report'}
        real_time=time.time
        for speed in (1,2):
            for seed in (None,120):
                with self.subTest(speed=speed,seed=seed):
                    task=video_task(school=speed-1,layout='top' if seed else 'nested')
                    task.chapter_id=f'{speed}-{seed}'
                    cp=MediaCheckpoint(self.store,task,context)
                    if seed:
                        cp.save(dict(object_id=cp.object_id,job_id=cp.job_id,
                                     current_seconds=seed,duration_seconds=480,completed=False))
                    runner=TaskRunner([],{},store=self.store,context=dict(context))
                    runner._integration_state_adapter=state
                    self.events.clear();reports=[];elapsed=[]
                    # Renewals depend on wall time. A no-op sleeper misses them.
                    executor=video.VideoExecutor(session=Session(),sleeper=elapsed.append,retry_times=0)
                    with patch.object(video,'get_video_info',info),patch.object(time,'time',lambda:real_time()+sum(elapsed)):
                        result=executor.execute(task,runner)
                    self.assertTrue(result.finished)
                    self.assertEqual(reports,list(range(seed or 0,481,60*speed)))
                    frames=[e['payload']['video'] for e in self.events if e['type']=='integration.progress']
                    self.assertEqual(sum(v['source']=='saved_media_report' for v in frames),int(bool(seed)))
                    actual=[v for v in frames if v['source']=='video_report_response']
                    self.assertTrue(actual)
                    self.assertEqual({v['resumed_from_seconds'] for v in actual},{seed})
                    self.assertEqual(state.monitor_progress()['video']['resumed_from_seconds'],seed)

    def test_real_media_replay_reconciles_speed_changes_and_repeated_early_passes(self):
        from media_progress import STORE_KEY, MediaCheckpoint, report_position
        class Interrupted(BaseException):pass
        class Session(requests.Session):
            def send(self,request,**kwargs):
                current=report_position(request.url)['current_seconds']
                if current>cut:raise Interrupted
                reports.append(current)
                response=requests.Response()
                response.request=request;response.url=request.url;response.status_code=200
                response._content=json.dumps({'isPassed':current==passed_at,'status':True}).encode()
                return response
        def info(session,object_id,*a,**k):
            return video.VideoInfo(status='success',object_id=object_id,duration=628,dtoken='fixture')
        prefs=self.folder/'preferences.json'
        prefs.write_text('{"autoVideo2x":true}',encoding='utf8')
        state=IntegrationState(self.engine,self.store,preferences_path=prefs,video_module=video,
                               requests_module=NS(sessions=NS(Session=Session)))
        context={'fid':'2644','uid':'fixture','clazz_id':'2','report_url':'https://fixture.invalid/report'}
        for chapter,speed,cut,passed_at,card_ms,expected,furthest in [
            ('speed',1,180,None,None,0,180),
            ('speed',2,120,None,None,120,180),
            ('speed',1,180,None,None,180,180),
            ('replay',1,540,540,None,0,540),
            ('replay',1,60,60,60000,60,540),
            ('replay',1,0,None,None,0,0),
        ]:
            with self.subTest(chapter=chapter,speed=speed,cut=cut),patch.object(video,'get_video_info',info):
                task=video_task(school=speed-1)
                task.chapter_id=chapter
                if card_ms:task.extra['playTime']=card_ms
                runner=TaskRunner([],{},store=self.store,context=dict(context))
                runner._integration_state_adapter=state
                executor=video.VideoExecutor(session=Session(),sleeper=lambda _:None,retry_times=0,retry_interval=0)
                self.events.clear();reports=[]
                if passed_at is None:
                    with self.assertRaises(Interrupted):executor.execute(task,runner)
                else:
                    self.assertTrue(executor.execute(task,runner).finished)
                observed=state.monitor_progress()['video']
                first=next(e['payload']['video'] for e in self.events if e['type']=='integration.progress')
                self.assertIsNone(first['furthest_seconds'])
                self.assertEqual((observed['beisu'],reports[0],reports[-1]),(speed,expected,cut))
                self.assertEqual((observed['current_seconds'],observed['furthest_seconds']),(cut,furthest))
                self.assertEqual(observed['completed'],passed_at is not None)
                key=MediaCheckpoint(self.store,task,context).key
                record=self.store.get(STORE_KEY)[key]
                self.assertEqual(record['current_seconds'],cut)
                self.assertEqual(record['completed'],observed['completed'])

    def test_closed_course_stops_before_execution_and_next_course_runs(self):
        import engine.app as app_module
        from course_metadata import install_card_status
        install_card_status(taskpoint)
        for lazy in (True,False):
            for field in ('state','isFiled'):
                with self.subTest(lazy=lazy,field=field):
                    folder=Path(tempfile.mkdtemp(dir=self.folder))
                    store=KeyValueStore(folder/'state.json');events=[];executed=[]
                    engine=AppEngine(store=store,emit=events.append,base_dir=folder)
                    engine.session=NS();engine.user=NS(uid='fixture',fid='2644',name='Synthetic')
                    points={}
                    for n in ('1','2'):
                        item=QueueItem(course=Course(course_id=n,clazz_id=n,name='Course '+n),chapter_id='0',lazy=lazy)
                        item.chapters=[Chapter(chapter_id=n,name='Chapter',jobcount=1,unfinishcount=1)]
                        item.status='ready'
                        data={'defaults':{'courseid':n,'clazzId':n,field:1 if n=='1' else 0},
                              'attachments':[{'type':'video','job':True,'jobid':'job'+n,
                                              'property':{'objectid':n*32,'name':'Video '+n}}]}
                        points[n]=taskpoint.parse_task_points(data,n)
                        if not lazy:item.tasks=points[n]
                        engine.queue.append(item)
                    state=IntegrationState(engine,store,instrument_video=False)
                    def acquire(item,chapter):
                        rows=points[item.course.course_id];item.chapter_points[chapter.chapter_id]=rows
                        engine.cache_chapter_points(item,chapter.chapter_id,rows)
                        return rows
                    engine.ensure_chapter_points=acquire
                    engine._check_job_consistency=lambda *a,**k:None
                    engine._visit_empty_chapters_after_run=lambda *a,**k:None
                    def execute(task,runner):
                        executed.append(task.name)
                        return TaskResult(success=True,finished=True)
                    with patch.object(app_module,'extract_defaults',return_value={}), \
                         patch.object(app_module,'default_executors',return_value={'video':NS(execute=execute)}):
                        engine.start_run({'auto_submit':True})
                        if engine._run_worker:engine._run_worker.join(5)
                    self.assertFalse(engine._run_worker and engine._run_worker.is_alive())
                    self.assertEqual(executed,['Video 2'],str(events)[-4000:])
                    self.assertEqual(engine.queue[0].status,'course_ended')
                    self.assertEqual(engine.queue[0].chapter_state['1'],'course_ended')
                    self.assertTrue(engine.queue[0].course_ended)
                    self.assertEqual(engine.queue[1].status,'done')
                    self.assertFalse(engine.snapshot()['run']['paused'])
                    self.assertTrue(any(e['type']=='task.event' and e.get('payload',{}).get('status')=='course_ended' for e in events))

    def test_cancelled_chapter_summary_keeps_counts_and_excludes_other_threads(self):
        import course_metadata, threading
        logger = logging.getLogger('执行')
        previous = list(logger.filters)
        message = '章节「2.2 变压器」完成：成功 1 / 失败 0 / 跳过 0'
        def render(func='_run_lazy'):
            record = logger.makeRecord(logger.name, logging.INFO, __file__, 1, message, (), None, func)
            logger.filter(record)
            return record.getMessage()

        def emit_summary(item, index, args):
            self.assertEqual(render('visit_empty_chapters'), message)
            other = []
            worker = threading.Thread(target=lambda: other.append(render()))
            worker.start()
            worker.join(3)
            self.assertEqual(other, [message])
            return render()

        engine = NS(_run_one=emit_summary, _make_runner=lambda *a: None)
        course_metadata.install_execution_guard(engine)
        item = NS(current_chapter_id='2', chapter_state={'1':'done','2':'stopped'})
        self.assertEqual(engine._run_one(item, 0, {}), '章节「2.2 变压器」已中断，本轮成功 1 / 失败 0 / 跳过 0')
        item.current_chapter_id = '1'
        self.assertEqual(engine._run_one(item, 0, {}), message)
        self.assertEqual(logger.filters, previous)

    def test_stop_during_chapter_load_discards_late_tasks_and_allows_retry(self):
        import threading
        import engine.app as app_module
        for outcome in ('video', 'empty', 'timeout', 'displaced', 'handoff', 'entry'):
            with self.subTest(outcome=outcome):
                folder=Path(tempfile.mkdtemp(dir=self.folder))
                store=KeyValueStore(folder/'state.json')
                events=[];executed=[]
                engine=AppEngine(store=store,emit=events.append,base_dir=folder)
                engine.session=NS();engine.user=NS(uid='fixture',fid='2644',name='Synthetic')
                item=QueueItem(course=Course(course_id='1',clazz_id='2',name='Synthetic'),lazy=True)
                item.chapters=[Chapter(chapter_id='c',name='Chapter',jobcount=1,unfinishcount=1)]
                item.status='ready';item.chapter_state={'old':'done','c':'pending'}
                engine.queue.append(item)
                waiting,release=threading.Event(),threading.Event()
                def acquire(row,chapter):
                    if outcome not in ('handoff','entry') and not waiting.is_set():
                        waiting.set()
                        if not release.wait(5):
                            raise RuntimeError('test did not release the chapter')
                        if outcome=='timeout':
                            raise requests.exceptions.ConnectTimeout('late chapter')
                        if outcome in ('empty','displaced'):
                            row.chapter_state['c']='failed'
                            return []
                    rows=[video_task()]
                    rows[0].chapter_id='c'
                    row.chapter_points['c']=rows
                    return rows
                engine.ensure_chapter_points=acquire
                engine._check_job_consistency=lambda *a,**k:None
                engine._visit_empty_chapters_after_run=lambda *a,**k:None
                if outcome=='displaced':
                    engine._session_payload=lambda:{'session_guard':{'reason':'concurrent-login'}}
                state=IntegrationState(engine,store,instrument_video=False)
                if outcome in ('handoff','entry'):
                    # Stop before and after the engine picks up its runner.
                    make=engine._make_runner
                    def wait_for_stop():
                        if not waiting.is_set():
                            waiting.set()
                            if not release.wait(5):
                                raise RuntimeError('test did not release the runner')
                    def hold(*args,**kwargs):
                        runner=make(*args,**kwargs)
                        if outcome=='handoff':
                            wait_for_stop()
                        else:
                            run=runner.run
                            def delayed(*a,**kw):
                                wait_for_stop()
                                return run(*a,**kw)
                            runner.run=delayed
                        return runner
                    engine._make_runner=hold
                def execute(task,runner):
                    executed.append(task.name)
                    return TaskResult(success=True,finished=True)
                with patch.object(app_module,'extract_defaults',return_value={}), \
                     patch.object(app_module,'default_executors',return_value={'video':NS(execute=execute)}):
                    engine.start_run({'auto_submit':False})
                    worker=engine._run_worker
                    try:
                        self.assertTrue(waiting.wait(4))
                        engine.stop()
                    finally:
                        release.set()
                        worker.join(5)
                    self.assertFalse(worker.is_alive())
                    self.assertFalse(engine.snapshot()['run']['running'])
                    self.assertFalse(executed)
                    self.assertFalse(any(e['type']=='task.event' for e in events))
                    self.assertEqual(item.chapter_state['old'],'done')
                    self.assertFalse(state.persistence_error)
                    if outcome=='displaced':
                        self.assertEqual((item.status,item.chapter_state['c']),('failed','failed'))
                        continue
                    self.assertEqual((item.status,item.chapter_state['c']),('stopped','pending'))
                    self.assertIn(0,engine.runnable_indexes())
                    engine.start_run({'auto_submit':False})
                    engine._run_worker.join(5)
                    self.assertFalse(engine._run_worker.is_alive())
                    self.assertEqual(executed,['Synthetic video'])
                    self.assertEqual(item.status,'done')

    def test_stop_before_or_between_tasks_keeps_unvisited_work_pending(self):
        import engine.app as app_module
        for boundary,expected in [('entry','pending'),('server_done','pending'),('ok','pending'),
                                  ('failed','failed'),('last','done')]:
            with self.subTest(boundary=boundary):
                folder=Path(tempfile.mkdtemp(dir=self.folder))
                store=KeyValueStore(folder/'state.json')
                events=[]
                engine=AppEngine(store=store,emit=events.append,base_dir=folder)
                engine.session=NS();engine.user=NS(uid='fixture',fid='2644',name='Synthetic')
                item=QueueItem(course=Course(course_id='1',clazz_id='2',name='Synthetic'),lazy=True)
                item.chapters=[Chapter(chapter_id='c',name='Chapter',jobcount=2,unfinishcount=2)]
                item.status='ready';item.chapter_state={'c':'pending'}
                engine.queue.append(item)
                def acquire(row,chapter):
                    rows=[TaskPoint(chapter_id='c',name=str(i),index=i,task_type='video',
                                    finished=(boundary=='server_done' if i==0 else boundary=='last'))
                          for i in range(2)]
                    for task in rows:
                        if task.finished:
                            task.extra={'isPassed':True,'is_job':False}
                    row.chapter_points['c']=rows
                    engine.cache_chapter_points(row,'c',rows)
                    return rows
                engine.ensure_chapter_points=acquire
                engine._check_job_consistency=lambda *a,**k:None
                engine._visit_empty_chapters_after_run=lambda *a,**k:None
                state=IntegrationState(engine,store,instrument_video=False)
                emit=engine.emit
                trigger='ok' if boundary=='last' else boundary
                def stop_after_event(event):
                    emit(event)
                    if event['type']=='task.event' and event['payload']['status']==trigger:
                        engine.stop()
                engine.emit=stop_after_event
                run=TaskRunner.run
                def stop_on_entry(runner,*args,**kwargs):
                    if boundary=='entry':
                        engine.stop()
                    return run(runner,*args,**kwargs)
                def execute(task,runner):
                    return TaskResult(success=boundary!='failed',finished=boundary!='failed')
                with patch.object(app_module,'extract_defaults',return_value={}), \
                     patch.object(app_module,'default_executors',return_value={'video':NS(execute=execute)}), \
                     patch.object(TaskRunner,'run',stop_on_entry):
                    engine.start_run({'auto_submit':False})
                    if engine._run_worker:
                        engine._run_worker.join(5)
                self.assertFalse(engine.is_running or state.persistence_error)
                self.assertIsNone(engine._runner)
                task_events=[e['payload'] for e in events if e['type']=='task.event']
                self.assertFalse(any(e['index']==1 for e in task_events),task_events)
                statuses=[e['payload']['item']['status'] for e in events if e['type']=='queue.item']
                self.assertEqual(statuses[-1],'stopped')
                self.assertEqual((item.status,item.chapter_state['c']),('stopped',expected))
                saved=KeyValueStore(folder/'state.json').get(QUEUE_KEY)['items'][0]
                self.assertEqual((saved['status'],saved['chapter_state']['c']),('stopped',expected))
                self.assertEqual(saved['task_states'],{} if boundary=='entry' else {'c:0':trigger})

    def test_card_restriction_is_explicit_and_bound_to_course_identity(self):
        from course_metadata import CARD_STATUS_KEY,install_card_status
        install_card_status(taskpoint)
        for state in (None,0,2,'unknown'):
            data={'defaults':{'state':state},'attachments':[{'type':'video','job':True,
                   'property':{'objectid':'1'*32,'name':'Video'}}]}
            self.assertNotIn(CARD_STATUS_KEY,taskpoint.parse_task_points(data,'c')[0].extra)
        IntegrationState(self.engine,self.store,instrument_video=False)
        point=TaskPoint(chapter_id='c',name='Video',task_type='video',extra={
            CARD_STATUS_KEY:{'course_id':'other','clazz_id':'2','reason':'Closed'}})
        # An unrelated card's state must never suppress this course.
        runner=self.engine._make_runner(self.item,0,[point],'fixture',{}, {})
        self.assertIsInstance(runner,TaskRunner)

if __name__=='__main__':unittest.main()
