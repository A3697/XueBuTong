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

async def remove(app, token='fixture-token', origin=None):
    messages = []; sent = False; finished = asyncio.Event()
    async def receive():
        nonlocal sent
        if not sent: sent = True; return {'type': 'http.request', 'body': b'', 'more_body': False}
        await finished.wait(); return {'type': 'http.disconnect'}
    async def send(value):
        messages.append(value)
        if value['type'] == 'http.response.body' and not value.get('more_body'): finished.set()
    name = '/api/integration/queue/prune-completed'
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
result = {'passed': True, 'checks': checks, 'network': 'disabled'}
(Q / 'queue-completed-runtime.json').write_text(json.dumps(result, indent=2) + '\n', encoding='utf-8')
print(json.dumps(result))
