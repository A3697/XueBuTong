"""Original-engine opening dispatch must not cancel its own fresh OCR loaders.

Only synthetic cards, OCR, tasks and profile files are used. All network sockets
are blocked; the real engine, watcher and recovery cancellation adapter run.
"""
from pathlib import Path
from types import SimpleNamespace
import json
import os
import socket
import sys
import tempfile
import threading
import time

SOURCE = Path(os.environ.get('XBT_SOURCE_ROOT', Path(__file__).resolve().parents[1]))
RUNTIME = Path(os.environ['XBT_RUNTIME_ROOT']) / 'star-runtime'
RECORD = Path(tempfile.mkdtemp(prefix='course-watch-recovery-', dir=os.environ['XBT_QA_ROOT']))
os.chdir(RECORD)
sys.path[:0] = [str(SOURCE / 'src/fusion'), str(RUNTIME)]
HANDLES = [os.add_dll_directory(str(p)) for p in {RUNTIME, *[x.parent for x in RUNTIME.rglob('*.pyd')]}]


def blocked(*args, **kwargs):
    raise AssertionError('runtime fixture forbids network')


socket.socket.connect = blocked
socket.socket.connect_ex = blocked
socket.create_connection = blocked
import core.paths
core.paths.user_data_dir = lambda: RECORD
import core.antispider as anti
from antispider_recovery import install, OCRCancelled

ocr_calls = []
recovery = None


def prepare():
    ocr_calls.append(('prepare', bool(recovery['cancelled']())))
    if recovery['cancelled']():
        raise OCRCancelled()


def solve(*args):
    ocr_calls.append(('solve', bool(recovery['cancelled']())))
    if recovery['cancelled']():
        raise OCRCancelled()
    return 'synthetic-code', 'synthetic OCR'


def unlock(*args, **kwargs):
    anti.solve_with_ddddocr(SimpleNamespace(data=b'synthetic image'))
    return anti.AutoUnlockReport(ok=True, message='Synthetic resource restored')


anti.auto_unlock = unlock
recovery = install(ocr=SimpleNamespace(prepare=prepare, solve=solve))
from core.storage import KeyValueStore
from core.models import Course, TaskPoint
from core.taskpoint import Chapter
from core.scheduler import TaskResult
from engine.app import AppEngine
from engine.models import QueueItem
from integration_state import IntegrationState
from queue_prune import install as install_queue_prune
from course_watch import CourseWatch


def fill(item, cid):
    item.chapters = [Chapter(chapter_id=cid, name='Synthetic chapter', jobcount=1, unfinishcount=1)]
    item.tasks = [TaskPoint(chapter_id=cid, name='Synthetic task', task_type='workid', index=0)]
    item.chapter_points = {cid: item.tasks}
    item.chapter_state = {cid: 'pending'}
    item.status = 'ready'


def scenario(name, *, stop_during_load=False, fail_loading=False):
    folder = RECORD / name
    folder.mkdir()
    store = KeyValueStore(folder / 'store.json')
    store.set('task.progress.unrelated', {'0': {'state': 'done'}})
    events, loaded, executed = [], [], []
    engine = AppEngine(store=store, emit=events.append, base_dir=folder)
    engine.session = SimpleNamespace()
    engine.user = SimpleNamespace(uid='synthetic', name='Synthetic')
    course = Course(course_id='11', clazz_id='12', name='Synthetic course')
    engine.courses = [course]
    original = QueueItem(course=course, chapter_id='0', lazy=True, status='done')
    engine.queue.append(original)
    state = IntegrationState(engine, store, instrument_video=False)
    recovery['bind'](engine)
    install_queue_prune(engine, store, state)
    engine._visit_empty_chapters_after_run = lambda *args, **kwargs: None
    engine.ensure_chapter_points = lambda item, chapter: item.chapter_points[chapter.chapter_id]

    def execute(task, runner):
        executed.append(task.chapter_id)
        task.finished = True
        task.extra['completion_verified'] = True
        return TaskResult(success=True, finished=True, message='Synthetic complete')

    engine._run_one = lambda item, index, args: AppEngine._run_lazy(
        engine, item, index, {'workid': SimpleNamespace(execute=execute)},
        {'course_id': course.course_id, 'clazz_id': course.clazz_id}, False)
    loader_started, release_loader = threading.Event(), threading.Event()
    loaders = []

    def acquire(item):
        if stop_during_load:
            loader_started.set()
            assert release_loader.wait(3), 'test did not release held loader'
        report = anti.AutoUnlockReport(ok=False, message='Synthetic load failure') if fail_loading else anti.auto_unlock()
        loaded.append({'ok': report.ok, 'message': report.message,
                       'stop_requested': engine._stop_requested})
        if report.ok:
            fill(item, str(item.chapter_id))
        else:
            item.status, item.error = 'failed', report.message

    def request_load(item, **kwargs):
        if stop_during_load:
            worker = threading.Thread(target=acquire, args=(item,))
            loaders.append(worker)
            worker.start()
        else:
            acquire(item)

    engine.request_load = request_load
    watch = CourseWatch(engine, store, reader=lambda *args: [
        {'chapter_id': '101', 'available': True, 'pending': True}])
    try:
        engine.stop_and_wait(timeout=2)
        assert engine._stop_requested, 'fixture must begin after a real original-engine stop'
        watch.configure({'enabled': True, 'interval_seconds': 60,
                         'courses': [{'course_id': '11', 'clazz_id': '12'}]})
        if stop_during_load:
            scan = threading.Thread(target=watch.tick)
            scan.start()
            assert loader_started.wait(2)
            engine.stop()
            release_loader.set()
            scan.join(3)
            assert not scan.is_alive(), 'watch did not honor manual stop'
            for worker in loaders:
                worker.join(2)
            assert watch.suspended
            assert loaded and not loaded[0]['ok'], loaded
            assert '取消' in loaded[0]['message']
            assert not executed, executed
            assert not engine.is_running
        elif fail_loading:
            watch.tick()
            assert loaded and not loaded[0]['ok']
            assert not executed and not engine.is_running
            assert engine.snapshot()['run']['stopping'] is False
            idle_events = [event['payload'] for event in events if event['type'] == 'run.state']
            assert idle_events and idle_events[-1]['running'] is False and idle_events[-1]['stopping'] is False
            assert watch.status == 'error'
        else:
            watch.tick()
            assert loaded and loaded[0]['ok'], loaded
            worker = engine._run_worker
            worker.join(3)
            assert not worker.is_alive()
            assert executed == ['101'], executed
            assert not watch.suspended
        assert engine.queue[-1] is original
        assert store.get('task.progress.unrelated') == {'0': {'state': 'done'}}
        return {'name': name, 'loaded': loaded, 'executed': executed,
                'originalQueuePreserved': True, 'unrelatedProgressPreserved': True}
    finally:
        release_loader.set()
        watch.close()
        engine.stop_and_wait(timeout=3)
        for worker in loaders:
            worker.join(2)


result = {'passed': False, 'network': 'disabled', 'scenarios': [], 'record': str(RECORD)}
try:
    result['scenarios'].append(scenario('fresh-after-stopped'))
    result['scenarios'].append(scenario('manual-stop-during-new-load', stop_during_load=True))
    result['scenarios'].append(scenario('failed-load-keeps-idle', fail_loading=True))
    result['ocrCalls'] = ocr_calls
    result['passed'] = True
finally:
    (RECORD / 'result.json').write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding='utf-8')
print(json.dumps(result, ensure_ascii=True))
