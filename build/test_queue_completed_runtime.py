"""Exercise completed-item removal against the shipped engine without network."""
from pathlib import Path
from types import SimpleNamespace as NS
import asyncio, json, logging, os, socket, sys, tempfile, threading

S = Path(__file__).resolve().parents[1]
R = Path(os.environ['XBT_RUNTIME_ROOT']) / 'star-runtime'
Q = Path(os.environ['XBT_QA_ROOT'])
DATA = Path(tempfile.mkdtemp(prefix='completed-queue-', dir=Q))
os.chdir(DATA)
sys.path[:0] = [str(S / 'src/fusion'), str(R)]
DLLS = [os.add_dll_directory(str(p)) for p in {R, *[p.parent for p in R.rglob('*.pyd')]}]
def blocked(*a, **k): raise AssertionError('External network forbidden')
original_connect = socket.socket.connect
def local_pipe(self, address):
    if isinstance(address, tuple) and address[0] in ('127.0.0.1', '::1'): return original_connect(self, address)
    return blocked()
socket.socket.connect = local_pipe
socket.socket.connect_ex = socket.create_connection = blocked
import core.paths
core.paths.user_data_dir = lambda: DATA
logging.disable(logging.CRITICAL)
from core.storage import KeyValueStore
from core.models import Course, TaskPoint
from core.taskpoint import Chapter
from core.scheduler import TaskResult
from engine.app import AppEngine
from engine.models import QueueItem
from integration_state import IntegrationState
from integration_controls import install_routes
from queue_prune import install as install_prune, KEY
from server.app import create_app
from server.events import EventHub

checks = []
def fixture(name):
    folder = DATA / name; folder.mkdir()
    store = KeyValueStore(folder / 'store.json')
    store.set('task.progress.preserve', {'completed': True})
    engine = AppEngine(store=store, emit=lambda e: None, base_dir=folder)
    engine.session = NS(); engine.user = NS(uid='synthetic', name='Synthetic')
    state = IntegrationState(engine, store, instrument_video=False)
    install_prune(engine, store, state)
    app = create_app(web_dir=S / 'src/star-panel', hub=EventHub(), engine=engine, token='fixture-token')
    install_routes(app, token='fixture-token', host='127.0.0.1', port=18763, store=store, state=state)
    return engine, store, state, app

def item(name, status='ready', mode='task'):
    value = QueueItem(course=Course(course_id=name, clazz_id=name + '1', name=name), chapter_id='0', lazy=True, mode=mode)
    value.chapters = [Chapter(chapter_id=name, name='Synthetic', jobcount=1, unfinishcount=0 if status == 'done' else 1)]
    value.tasks = [TaskPoint(chapter_id=name, name='Synthetic', task_type='workid', index=0)]
    value.chapter_points = {name: value.tasks}
    value.chapter_state = {name: 'done' if status == 'done' else 'pending'}
    value.status = status
    if status == 'done':
        value.tasks[0].finished = True; value.tasks[0].extra['completion_verified'] = True
    return value

async def remove(app, token='fixture-token', origin=None, *, path='/api/integration/queue/prune-completed', body=None):
    messages = []; sent = False; finished = asyncio.Event()
    async def receive():
        nonlocal sent
        if not sent: sent = True; return {'type': 'http.request', 'body': json.dumps(body).encode() if body is not None else b'', 'more_body': False}
        await finished.wait(); return {'type': 'http.disconnect'}
    async def send(value):
        messages.append(value)
        if value['type'] == 'http.response.body' and not value.get('more_body'): finished.set()
    name = path
    headers = [(b'host', b'127.0.0.1:18763'), (b'x-token', token.encode())]
    if origin: headers.append((b'origin', origin.encode()))
    scope = {'type': 'http', 'asgi': {'version': '3.0'}, 'http_version': '1.1', 'scheme': 'http', 'method': 'POST', 'path': name, 'raw_path': name.encode(), 'query_string': b'', 'root_path': '', 'server': ('127.0.0.1', 18763), 'client': ('127.0.0.1', 12000), 'headers': headers}
    await asyncio.wait_for(app(scope, receive, send), 5)
    status = next(v['status'] for v in messages if v['type'] == 'http.response.start')
    body = json.loads(b''.join(v.get('body', b'') for v in messages if v['type'] == 'http.response.body'))
    return status, body

engine, store, state, app = fixture('idle')
engine.queue = [item('1', 'done'), item('2', 'failed'), item('3', 'partial'), item('4', 'course_ended'), item('5', 'ready'), item('6', 'done', 'homework'), item('7', 'done', 'both')]
ended = item('8', 'ready'); ended.course_ended = True; engine.queue.append(ended)
for token, origin in [('wrong', None), ('fixture-token', 'https://example.invalid')]:
    assert asyncio.run(remove(app, token, origin))[0] in (401, 403)
    assert len(engine.queue) == 8
status, result = asyncio.run(remove(app))
assert status == 200 and result == {'removed': 5, 'deferred': False}, result
assert [v.course.name for v in engine.queue] == ['2', '3', '5']
assert asyncio.run(remove(app))[1]['removed'] == 0
assert store.get('task.progress.preserve') == {'completed': True}
checks += ['authenticated API rejects invalid token and origin', 'idle removes done in all modes and ended status/flag, retains failed/partial/pending', 'repeated click is idempotent and progress survives']

# A confirmed closure can coexist with pending chapter counts. Neither
# unfinished tasks nor a restart automatically clear the closure flag.
engine, store, state, app = fixture('ended')
by_status, by_flag, closed_flat = item('1', 'course_ended'), item('2'), item('3')
by_flag.course_ended = closed_flat.course_ended = True
closed_flat.lazy = False
engine.queue = [by_status, by_flag, closed_flat, item('4', 'failed'), item('5')]
engine._emit_queue()
assert engine.runnable_indexes() == [3, 4]
restored_engine = AppEngine(store=store, emit=lambda e: None, base_dir=DATA/'ended')
restored = IntegrationState(restored_engine, store, instrument_video=False)
assert not restored._needs_load and restored_engine.runnable_indexes() == [3, 4]
assert [r.course.course_id for r in restored_engine.queue] == list('12345')
# The original explicit reload clears an old flag when the course reopens.
from unittest.mock import patch
from core.taskpoint import TaskPointFetchResult
import engine.app as native_app
engine.load_catalog_progress = lambda *a, **kw: {}
engine.course_face_check = lambda course: False
engine.course_face_known = lambda course: True
reply = TaskPointFetchResult(chapters=[Chapter(chapter_id='2', name='Synthetic', jobcount=1, unfinishcount=1)])
with patch.object(native_app, 'fetch_chapters_ex', return_value=reply):
    engine._load_item(by_flag, force=True)
assert not by_flag.course_ended and by_flag.status == 'ready'
assert engine.runnable_indexes() == [1, 3, 4]
calls = []
def dispatch(row, index, args):
    calls.append(index)
    row.status = 'done'
engine._run_one = dispatch
writes = []
store_set = KeyValueStore.set
def record_set(self, key, value):
    writes.append(key)
    return store_set(self, key, value)
with patch.object(KeyValueStore, 'set', record_set):
    engine.start_run({'ignore_progress': False})
    engine._run_worker.join(5)
assert KEY not in writes, 'an empty removal set must not require another write at worker exit'
checks.append('worker exit skips empty removal writes')
assert not engine._run_worker.is_alive() and calls == [1, 3, 4], calls
assert engine.queue[0].status == 'course_ended' and engine.queue[2].course_ended
assert store.get('task.progress.preserve') == {'completed': True}
checks.append('ended courses survive restart, remain skipped and can resume after an explicit successful reload')

engine, store, state, app = fixture('locked-state')
engine.queue = [item('1'), item('2')]
def busy_queue(self, key, value):
    if key == 'integration.queue':
        raise PermissionError('synthetic locked state file')
    return store_set(self, key, value)
with patch.object(KeyValueStore, 'set', busy_queue):
    state.save_queue()
    assert state.persistence_error == 'PermissionError'
engine.queue[0].status = 'stopped'
writes.clear()
with patch.object(KeyValueStore, 'set', record_set):
    for _ in range(2):
        engine.emit({'type':'integration.course-watch', 'payload':{'state':{'suspended':True}}})
assert not state.persistence_error and writes.count('integration.queue') == 1
saved = KeyValueStore(DATA / 'locked-state/store.json')
assert len(saved.get('integration.queue')['items']) == 2
assert saved.get('integration.queue')['items'][0]['status'] == 'stopped'
assert saved.get('task.progress.preserve') == {'completed': True}
checks.append('watch notification flushes the latest blocked queue once without stale replay')

for phase in ('request', 'cleanup'):
    folder = 'locked-prune-' + phase
    engine, store, state, app = fixture(folder)
    engine.queue = [item('1', 'done'), item('2', 'ready')]
    engine._emit_queue()
    def read_store():
        return KeyValueStore(DATA / folder / 'store.json')
    original = KeyValueStore.set
    reader = None
    def occupy(self, key, value):
        global reader
        if key == KEY and not reader and bool(value) == (phase == 'request'):
            reader = (DATA / folder / 'store.json').open('rb')
        return original(self, key, value)
    try:
        with patch.object(KeyValueStore, 'set', occupy):
            assert asyncio.run(remove(app)) == (200, {'removed': 1, 'deferred': False, 'save_pending': True})
            assert reader and state._queue_write_blocked and state.persistence_error == 'PermissionError'
            assert store.get(KEY) == []
            assert [v.course.name for v in engine.queue] == ['2']
            if phase == 'cleanup':
                assert read_store().get(KEY) == [['1', '11', '0', 'task']]
    finally:
        if reader:reader.close()
    writes.clear()
    with patch.object(KeyValueStore, 'set', record_set):
        state._retry_progress()
        state._retry_progress()
    assert writes == ['integration.queue']
    assert not state._queue_write_blocked and not state.persistence_error
    saved = read_store()
    assert saved.get(KEY) == [] and len(saved.get('integration.queue')['items']) == 1
    assert saved.get('task.progress.preserve') == {'completed': True}
    assert asyncio.run(remove(app)) == (200, {'removed': 0, 'deferred': False})
    checks.append('blocked ' + phase + ' flushes the latest removal list without repeating the deletion')

engine, store, state, app = fixture('running')
engine.queue = [item('1', 'done'), item('2'), item('3', 'course_ended'), item('4')]
started = threading.Event(); release = threading.Event(); calls = []
def execute(task, runner):
    calls.append(task.chapter_id)
    if len(calls) == 1: started.set(); assert release.wait(12)
    task.finished = True; task.extra['completion_verified'] = True
    return TaskResult(success=True, finished=True, message='Synthetic completed')
engine.ensure_chapter_points = lambda value, chapter: value.chapter_points[chapter.chapter_id]
def run_one(value, index, args):
    return AppEngine._run_lazy(engine, value, index, {'workid': NS(execute=execute)}, {'course_id': value.course.course_id, 'clazz_id': value.course.clazz_id}, False)
# Reinstall pruning around the synthetic executor so its active-object guard runs.
engine._run_one = run_one
install_prune(engine, store, state)
try:
    engine.start_run({'ignore_progress': False})
    assert started.wait(5)
    worker = engine._run_worker; current = engine.queue[1]
    current.status = 'done'  # Final event may arrive while the active callback is still returning.
    status, result = asyncio.run(remove(app))
    assert status == 200 and result == {'removed': 2, 'deferred': True}, result
    assert engine.queue[1] is current and engine._active_index == 1 and engine._run_worker is worker
    assert len(engine.queue) == 4 and not getattr(current, '_fusion_pending_removal', False)
    assert [engine.item_payload(v)['pending_removal'] for v in engine.queue] == [True, False, True, False]
    current.status = 'course_ended'; current.course_ended = True
    assert asyncio.run(remove(app))[1]['removed'] == 0
    assert not getattr(current, '_fusion_pending_removal', False)
    current.course_ended = False
    fresh = AppEngine(store=KeyValueStore(DATA / 'running/store.json'), emit=lambda e: None, base_dir=DATA / 'running')
    restored = IntegrationState(fresh, fresh.store, instrument_video=False)
    install_prune(fresh, fresh.store, restored)
    assert [v.course.name for v in fresh.queue] == ['2', '4']
    current.status = 'running'; release.set(); worker.join(10)
    assert not worker.is_alive()
    assert calls == ['2', '4'], calls
    assert [v.course.name for v in engine.queue] == ['2', '4']
    assert store.get(KEY) == [] and store.get('task.progress.preserve') == {'completed': True}
    checks += ['running removal keeps active object, worker and indices', 'deferred removal persists across process restart', 'worker completes current and next item once, then compacts queue']
finally:
    release.set(); engine.stop_and_wait(timeout=5)

engine, store, state, app = fixture('readd')
engine.queue = [item('1', 'done'), item('2'), item('3', 'course_ended'), item('4')]
started = threading.Event(); release = threading.Event(); calls = []; loads = []
def run_one(value, index, args):
    if value.tasks and all(task.finished for task in value.tasks):
        value.status = 'done';return
    calls.append(value.course.name)
    if len(calls) == 1:started.set();assert release.wait(12)
    value.status = 'done'
engine._run_one = run_one
engine.request_load = lambda value: (loads.append(value), setattr(value, 'status', 'ready'))
install_prune(engine, store, state)
readd_path = '/api/integration/queue/readd-removed'
body = {'course_id':'1','clazz_id':'11','mode':'homework'}
try:
    engine.start_run({'ignore_progress': False});assert started.wait(5)
    worker = engine._run_worker;current = engine.queue[1]
    removal = asyncio.run(remove(app))[1]
    assert removal == {'removed':2,'deferred':True}, removal
    removed = engine.queue[0]
    for token, origin, data, expected in [
        ('wrong',None,body,403),('fixture-token','https://example.invalid',body,403),
        ('fixture-token',None,{**body,'mode':'invalid'},400),
        ('fixture-token',None,{**body,'course_id':[]},400)]:
        assert asyncio.run(remove(app,token,origin,path=readd_path,body=data))[0] == expected
    status, response = asyncio.run(remove(app,path=readd_path,body=body))
    assert status == 200 and response == {'restored':True,'index':0}, response
    assert engine.queue[0] is not removed and engine.queue[0].mode == 'homework' and not engine.queue[0].lazy
    assert len(loads) == 1 and len(engine.queue) == 4
    assert engine.queue[1] is current and engine._active_index == 1 and engine._run_worker is worker
    assert [engine.item_payload(v)['pending_removal'] for v in engine.queue] == [False,False,True,False]
    assert asyncio.run(remove(app,path=readd_path,body=body))[1] == {'restored':True,'index':0,'already_queued':True}
    assert len(loads) == 1 and len(engine.queue) == 4
    fresh = AppEngine(store=KeyValueStore(DATA/'readd/store.json'),emit=lambda e:None,base_dir=DATA/'readd')
    restored = IntegrationState(fresh,fresh.store,instrument_video=False);install_prune(fresh,fresh.store,restored)
    assert [v.course.name for v in fresh.queue] == ['1','2','4'] and fresh.queue[0].mode == 'homework'
    release.set();worker.join(8);assert not worker.is_alive()
    assert calls == ['2','4'], calls
    assert [v.course.name for v in engine.queue] == ['1','2','4'] and engine.queue[0].status == 'ready'
    assert store.get(KEY) == [] and store.get('task.progress.preserve') == {'completed':True}
    checks += ['re-add endpoint rejects invalid origin, token and mode',
               're-add applies selected mode once and preserves active worker and indices',
               're-added course survives restart and deferred cleanup without repeating the current run']
finally:
    release.set();engine.stop_and_wait(timeout=5)

engine, store, state, app = fixture('readd-failure')
engine.queue = [item('1','done'),item('2')]
engine._run_worker = NS(is_alive=lambda:True)
assert engine.prune_completed() == {'removed':1,'deferred':True}
old = engine.queue[0]
def fail_load(value):raise RuntimeError('fixture load failed')
engine.request_load = fail_load
try:
    engine.readd_removed('1','11','both')
    raise AssertionError('Expected load failure')
except RuntimeError as error:
    assert str(error) == 'fixture load failed'
assert engine.queue[0] is old and engine.item_payload(old)['pending_removal']
assert store.get(KEY) == [['1','11','0','task']]
assert engine.readd_removed('missing','missing','task') == {'restored':False}
checks.append('failed re-add rolls back the removed slot and preserves its progress')
result = {'passed': True, 'checks': checks, 'network': 'disabled'}
(Q / 'queue-completed-runtime.json').write_text(json.dumps(result, indent=2) + '\n', encoding='utf-8')
print(json.dumps(result))
