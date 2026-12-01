"""Repeated monitor cycles must not split a course owned by the shipped runner.

Uses the original engine, scheduler and persistent store, with synthetic tasks
and socket connections disabled. No user profile, credential or coursework is
read or changed.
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
RECORD = Path(tempfile.mkdtemp(prefix='course-watch-idempotence-', dir=os.environ['XBT_QA_ROOT']))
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
from core.storage import KeyValueStore
from core.models import Course, TaskPoint
from core.taskpoint import Chapter
from core.scheduler import TaskResult
from engine.models import QueueItem
from engine.app import AppEngine
from integration_state import IntegrationState
from queue_prune import install as install_queue_prune
from course_watch import CourseWatch, SEEN

store = KeyValueStore(RECORD / 'store.json')
store.set('config.max_retry', 0)
store.set('task.progress.unrelated', {'0': {'state': 'done', 'fixture': 'preserve'}})
events, executed, stops = [], [], []
engine = AppEngine(store=store, emit=events.append, base_dir=RECORD)
engine.session = SimpleNamespace()
engine.user = SimpleNamespace(uid='synthetic', name='Synthetic')
course = Course(course_id='11', clazz_id='12', name='Synthetic active whole course')
engine.courses = [course]
whole = QueueItem(course=course, chapter_id='0', lazy=True, status='ready')
whole.chapters = [Chapter(chapter_id=cid, name='Synthetic chapter', jobcount=1, unfinishcount=1)
                  for cid in ('101', '102')]
whole.chapter_points = {cid: [TaskPoint(chapter_id=cid, name='Synthetic task', task_type='workid', index=0)]
                        for cid in ('101', '102')}
whole.tasks = [point for points in whole.chapter_points.values() for point in points]
whole.chapter_state = {'101': 'pending', '102': 'pending'}
engine.queue.append(whole)
state = IntegrationState(engine, store, instrument_video=False)
install_queue_prune(engine, store, state)
engine._visit_empty_chapters_after_run = lambda *args, **kwargs: None
engine.ensure_chapter_points = lambda item, chapter: item.chapter_points[chapter.chapter_id]
entered, release = threading.Event(), threading.Event()
counts = {'active': 0, 'max': 0}


def execute(task, runner):
    counts['active'] += 1
    counts['max'] = max(counts['max'], counts['active'])
    executed.append(task.chapter_id)
    try:
        if task.chapter_id == '101':
            entered.set()
            deadline = time.monotonic() + 10
            while not release.is_set() and not engine._stop_requested and time.monotonic() < deadline:
                time.sleep(.01)
            if engine._stop_requested:
                return TaskResult(success=False, finished=False, message='Synthetic interrupted task')
            assert release.is_set(), 'fixture did not release task'
        task.finished = True
        task.extra['completion_verified'] = True
        return TaskResult(success=True, finished=True, message='Synthetic confirmed task')
    finally:
        counts['active'] -= 1


executor = SimpleNamespace(execute=execute)
engine._run_one = lambda item, index, args: AppEngine._run_lazy(
    engine, item, index, {'workid': executor},
    {'course_id': course.course_id, 'clazz_id': course.clazz_id}, False)
native_stop = engine.stop


def counted_stop(*args, **kwargs):
    stops.append(True)
    return native_stop(*args, **kwargs)


engine.stop = counted_stop


def synthetic_load(item, **kwargs):
    cid = str(item.chapter_id)
    item.chapters = [Chapter(chapter_id=cid, name='Synthetic duplicate', jobcount=1, unfinishcount=1)]
    item.tasks = [TaskPoint(chapter_id=cid, name='Synthetic duplicate task', task_type='workid', index=0)]
    item.chapter_points = {cid: item.tasks}
    item.chapter_state = {cid: 'pending'}
    item.status = 'ready'


engine.request_load = synthetic_load
clock = [1000]
rows = [{'chapter_id': '102', 'available': True, 'pending': True}]
watch = CourseWatch(engine, store, reader=lambda *args: rows, clock=lambda: clock[0])
result = {'passed': False, 'network': 'disabled', 'record': str(RECORD)}
try:
    watch.configure({'enabled': True, 'interval_seconds': 60,
                     'courses': [{'course_id': '11', 'clazz_id': '12'}]})
    engine.start_run({'ignore_progress': False})
    assert entered.wait(2), 'original worker did not start'
    original_worker = engine._run_worker
    for _ in range(4):
        watch.tick()
        clock[0] += 61
        assert not stops, 'monitor interrupted a course that already owns the chapter'
        assert engine._run_worker is original_worker, 'monitor replaced the original worker'
        assert engine.queue == [whole], 'monitor appended a duplicate chapter item'
    release.set()
    original_worker.join(5)
    assert not original_worker.is_alive()
    assert executed == ['101', '102'], executed
    assert counts['max'] == 1
    rows[:] = [{'chapter_id': '102', 'available': False}]
    watch.tick(); clock[0] += 61
    rows[:] = [{'chapter_id': '102', 'available': True, 'pending': True}]
    watch.tick(); clock[0] += 61
    assert not stops and engine.queue == [whole]
    assert store.get(SEEN) == {'11:12:102': True}
    # Re-open the actual persisted store in another engine with an empty queue.
    # A removed item is not recreated merely because the process restarted.
    reloaded = KeyValueStore(RECORD / 'store.json')
    fresh = AppEngine(store=reloaded, emit=lambda event: None, base_dir=RECORD)
    fresh.session, fresh.user, fresh.courses = SimpleNamespace(), engine.user, [course]
    fresh_watch = CourseWatch(fresh, reloaded, reader=lambda *args: rows, clock=lambda: clock[0])
    try:
        fresh_watch.tick()
        assert not fresh.queue and not fresh.is_running
    finally:
        fresh_watch.close()
        fresh.stop_and_wait(timeout=2)
    assert store.get('task.progress.unrelated') == {'0': {'state': 'done', 'fixture': 'preserve'}}
    result.update(passed=True, monitorCycles=6, executionOrder=executed,
                  maxConcurrentExecutors=counts['max'], unexpectedStops=len(stops),
                  wholeCourseObjectPreserved=True, restartDidNotRecreateRemovedItem=True,
                  persistedClaims=store.get(SEEN), unrelatedProgressPreserved=True)
finally:
    release.set()
    watch.close()
    engine.stop_and_wait(timeout=3)
    (RECORD / 'result.json').write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding='utf-8')
print(json.dumps(result, ensure_ascii=True))
