"""Deterministic monitor transitions; no network, coursework or user profiles."""
from pathlib import Path
import sys
import threading
import types
import unittest
from unittest.mock import patch
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'src/fusion'))
from course_watch import CourseWatch, MonitorBlocked, CONFIG, SEEN, SUSPENDED, normalize, read_course


class Store(dict):
    def set(self, key, value):
        self[key] = value


class Engine:
    def __init__(self, store):
        self.store, self.logged_in, self.is_running = store, True, True
        self.course = types.SimpleNamespace(course_id='1', clazz_id='2', cpi='3')
        old_course = types.SimpleNamespace(course_id='8', clazz_id='9', cpi='3')
        self.queue = [types.SimpleNamespace(course=old_course, chapter_id='0', status='running')]
        self.calls, self.events = [], []
        self.stops = True
    def emit(self, event):
        self.events.append(event)
    def find_course(self, *_):
        return self.course
    def queue_add(self, course, chapter_id, mode):
        self.calls.append('add:' + chapter_id)
        item = types.SimpleNamespace(course=course, chapter_id=chapter_id, status='ready')
        self.queue.append(item)
        return item
    def queue_remove(self, index):
        self.queue.pop(index)
    def request_load(self, item, *, force=False):
        assert force and item.status == 'loading'
        self.calls.append('reload:' + item.chapter_id)
        item.status = 'ready'
    def queue_move(self, index, offset):
        self.calls.append('move')
        self.queue.insert(index + offset, self.queue.pop(index))
    def stop(self):
        self.calls.append('stop')
    def pause(self):
        self.calls.append('pause')
    def resume(self):
        self.calls.append('resume')
    def stop_and_wait(self, **_):
        self.stop()
        if self.stops:
            self.is_running = False
        return self.stops
    def start_run(self, options):
        assert not self.is_running, 'must not create two workers'
        self.calls.append(('start', options))
        self.is_running = True


class WatchTests(unittest.TestCase):
    def make(self, rows=None):
        store = Store({CONFIG: {'enabled': True, 'interval_seconds': 60,
            'courses': [{'course_id': '1', 'clazz_id': '2'}]}})
        engine = Engine(store)
        clock = [100]
        self.rows = rows if rows is not None else [{'chapter_id': '4', 'available': True, 'pending': True}]
        watcher = CourseWatch(engine, store, reader=lambda *_: self.rows, clock=lambda: clock[0])
        return watcher, engine, store, clock

    def test_disk_full_cannot_commit_rejected_config_on_later_stop(self):
        watch, engine, store, _ = self.make()
        store._lock, store._data = threading.RLock(), store
        watch.suspend()
        original = watch.snapshot()
        before = dict(store)
        def full(key, value):
            store[key] = value
            raise OSError(28, 'full')
        with patch.object(store, 'set', full), self.assertRaises(OSError):
            watch.configure({'enabled': False, 'interval_seconds': 120})
        self.assertEqual(dict(store), before)
        self.assertEqual(watch.snapshot(), original)
        engine.stop()
        self.assertEqual(store.get(CONFIG), before.get(CONFIG))
        self.assertTrue(store[SUSPENDED])

    def test_pending_configuration_flush_never_replays_first_edit(self):
        watch, _, store, _ = self.make()
        store._lock, store._data = threading.RLock(), store
        def denied(key, value):
            store[key] = value
            err = PermissionError('file busy')
            err.winerror = 32
            raise err
        with patch.object(store, 'set', denied):
            watch.configure({'enabled': False, 'interval_seconds': 120})
            self.assertTrue(watch.snapshot()['state']['save_pending'])
            self.assertFalse(watch.flush_pending(timeout=0))
        watch.configure({'enabled': False, 'interval_seconds': 480})
        self.assertTrue(watch.flush_pending(timeout=0))
        self.assertEqual(store[CONFIG]['interval_seconds'], 480)
        self.assertFalse(watch.snapshot()['state']['save_pending'])

    def test_configure_under_rename_lock_flushes_only_latest_watch_state(self):
        for blocked in (CONFIG, SUSPENDED):
            with self.subTest(blocked=blocked):
                watch, engine, store, _ = self.make()
                watch.suspend()
                saved = dict(store)
                def save(key, value):
                    store[key] = value
                    if key == blocked or key == SUSPENDED:
                        err = PermissionError('locked')
                        err.winerror = 32
                        raise err
                    saved.update(store)
                def flush(key, value):
                    store[key] = value
                    saved.update(store)
                with patch.object(store, 'set', save), patch('course_watch.time.sleep'):
                    result = watch.configure({'enabled': False, 'interval_seconds': 120})
                    self.assertFalse(result['state']['suspended'])
                    self.assertEqual(result['config'], store[CONFIG])
                    self.assertIn('正在重试', result['state']['message'])
                    engine.stop()
                with patch.object(store, 'set', side_effect=flush) as write:
                    watch._retry_suspension()
                    watch._retry_suspension()
                    write.assert_called_once_with(SUSPENDED, True)
                self.assertEqual(engine.calls, ['stop'])
                self.assertEqual(saved[CONFIG], watch.config)
                self.assertIs(saved[SUSPENDED], True)
                self.assertFalse(watch._suspension_pending)

    def test_unaccepted_monitor_config_is_not_reported_as_saved(self):
        for code in (5, 32, 33, 87):
            watch, engine, store, _ = self.make()
            before = watch.snapshot()
            err = PermissionError('write rejected')
            err.winerror = code
            with patch.object(store, 'set', side_effect=err):
                with self.assertRaises(PermissionError):
                    watch.configure({'enabled': False})
            self.assertEqual(watch.snapshot(), before)
            self.assertFalse(watch._suspension_pending)
            self.assertEqual(engine.calls, [])

    def test_short_windows_lock_only_retries_the_watch_flag(self):
        for operation, value in [('start_run', False), ('resume', False), ('stop', True), ('pause', True)]:
            watch, engine, store, _ = self.make()
            engine.is_running = operation != 'start_run'
            watch.suspended = store[SUSPENDED] = not value
            writes = []
            def save(key, flag):
                writes.append((key, flag))
                if len(writes) < 4:
                    err = PermissionError('locked')
                    err.winerror = (5, 32, 33)[len(writes) - 1]
                    raise err
                store[key] = flag
            with patch.object(store, 'set', save), patch('course_watch.time.sleep') as sleep:
                getattr(engine, operation)(*([{}] if operation == 'start_run' else []))
            self.assertEqual(sleep.call_count, 3)
            self.assertEqual(writes, [(SUSPENDED, value)] * 4)
            self.assertEqual(len(engine.calls), 1)
            self.assertIs(watch.suspended, value)
            self.assertIs(store[SUSPENDED], value)

    def test_locked_resume_reports_pending_then_flushes_the_latest_flag(self):
        for op in ('resume', 'start_run'):
            for latest in ('resume', 'pause', 'stop'):
                with self.subTest(op=op, latest=latest):
                    watch, engine, store, _ = self.make()
                    watch.suspended = store[SUSPENDED] = True
                    engine.is_running = op != 'start_run'
                    err = PermissionError('locked')
                    err.winerror = 5
                    with patch.object(store, 'set', side_effect=err) as save, patch('course_watch.time.sleep'), \
                            self.assertLogs('course_watch', level='WARNING'):
                        getattr(engine, op)(*([{}] if op == 'start_run' else []))
                        self.assertEqual(save.call_count, 4)
                        self.assertFalse(watch.suspended)
                        self.assertEqual(watch.snapshot()['state']['message'], '监控状态尚未保存，正在重试')
                        if latest != 'resume':
                            getattr(engine, latest)()
                    count = len(engine.calls)
                    self.assertEqual(count, 1 if latest == 'resume' else 2)
                    watch.next_scan = 500
                    watch.tick()
                    self.assertIs(watch.suspended, latest != 'resume')
                    self.assertIs(store[SUSPENDED], watch.suspended)
                    self.assertNotIn('尚未保存', watch.snapshot()['state']['message'])
                    self.assertEqual(len(engine.calls), count)

    def test_other_error_is_reported_without_restarting(self):
        for code, attempts in [(87, 1), (None, 1)]:
            watch, engine, store, _ = self.make()
            engine.is_running = False
            watch.suspended = store[SUSPENDED] = True
            error = PermissionError('blocked')
            error.winerror = code
            with patch.object(store, 'set', side_effect=error) as save, patch('course_watch.time.sleep'):
                with self.assertRaises(PermissionError):
                    engine.start_run({})
            self.assertEqual(save.call_count, attempts)
            self.assertEqual(len(engine.calls), 1)
            self.assertTrue(watch.suspended and store[SUSPENDED])

    def test_manual_stop_or_pause_reaches_runner_before_blocked_save(self):
        for operation in ('stop', 'pause'):
            with self.subTest(operation=operation):
                watch, engine, store, _ = self.make()
                store[SUSPENDED] = False
                error = PermissionError('held by reader')
                error.winerror = 5
                def blocked(key, value):
                    self.assertEqual(engine.calls, [operation])
                    self.assertEqual((key, value), (SUSPENDED, True))
                    raise error
                with patch.object(store, 'set', blocked), patch('course_watch.time.sleep'):
                    with self.assertLogs('course_watch', level='WARNING') as messages:
                        getattr(engine, operation)()
                        watch.tick()
                self.assertEqual(len(messages.records), 1)
                self.assertTrue(watch.suspended)
                self.assertFalse(store[SUSPENDED])
                self.assertIn('尚未保存', engine.events[-1]['payload']['state']['message'])
                watch.tick()
                self.assertTrue(store[SUSPENDED])
                self.assertNotIn('尚未保存', engine.events[-1]['payload']['state']['message'])
                self.assertEqual(engine.calls, [operation])

    def test_queued_save_cannot_overwrite_later_resume_or_configuration(self):
        for change in ('resume', 'configure'):
            with self.subTest(change=change):
                watch, engine, store, _ = self.make()
                with patch.object(store, 'set', side_effect=OSError('busy')), self.assertLogs('course_watch'):
                    engine.pause()
                if change == 'resume':
                    engine.resume()
                else:
                    watch.configure({'enabled': False})
                with patch.object(store, 'set') as save:
                    watch.next_scan = 500
                    watch.tick()
                    watch.close()
                    save.assert_not_called()
                self.assertFalse(store[SUSPENDED] or watch.suspended)

    def test_watch_close_flushes_pending_flag_without_reissuing_stop(self):
        watch, engine, store, _ = self.make()
        with patch.object(store, 'set', side_effect=OSError('busy')), self.assertLogs('course_watch'):
            engine.stop()
        self.assertTrue(watch.close())
        self.assertTrue(store[SUSPENDED])
        self.assertEqual(engine.calls, ['stop'])

    def test_original_command_failure_is_preserved_when_saving_also_fails(self):
        store = Store()
        engine = Engine(store)
        def fail():
            engine.calls.append('pause')
            raise RuntimeError('runner unavailable')
        engine.pause = fail
        watch = CourseWatch(engine, store)
        with patch.object(store, 'set', side_effect=OSError('busy')), self.assertLogs('course_watch'):
            with self.assertRaisesRegex(RuntimeError, 'runner unavailable'):
                engine.pause()
        watch.tick()
        self.assertEqual(engine.calls, ['pause'])
        self.assertTrue(store[SUSPENDED] and watch.suspended)

    def test_synchronous_resume_inside_stop_takes_precedence(self):
        store = Store()
        engine = Engine(store)
        def stop():
            engine.calls.append('stop')
            engine.resume()
            return 'delivered'
        engine.stop = stop
        watch = CourseWatch(engine, store)
        self.assertEqual(engine.stop(), 'delivered')
        self.assertFalse(store[SUSPENDED] or watch.suspended)
        self.assertEqual(engine.calls, ['stop', 'resume'])

    def test_strict_config(self):
        for value in ({'enabled': True}, {'interval_seconds': True}, {'interval_seconds': 1},
                      {'courses': [{'course_id': '../bad', 'clazz_id': '2'}]}, {'courses': None}):
            with self.subTest(value=value), self.assertRaises(ValueError):
                normalize(value)
        self.assertEqual(normalize({})['interval_seconds'], 300)

    def test_opening_stops_joins_prioritizes_and_preserves_original(self):
        watch, engine, store, _ = self.make()
        original = engine.queue[0]
        watch.tick()
        self.assertEqual(engine.calls[:3], ['stop', 'add:4', 'move'])
        self.assertIs(engine.queue[1], original)
        self.assertEqual(engine.calls[-1][0], 'start')
        self.assertIs(engine.calls[-1][1]['ignore_progress'], False)
        self.assertEqual(store[SEEN], {'1:2:4': True})
        self.assertFalse(watch.suspended)

    def test_locked_chapter_claim_preserves_priority_and_dispatches_once(self):
        for ids in (['4'], ['4', '5']):
            with self.subTest(ids=ids):
                watch, engine, store, clock = self.make([
                    {'chapter_id': cid, 'available': True, 'pending': True} for cid in ids])
                original = engine.queue[0]
                def save(key, value):
                    store[key] = value
                    if key == SEEN:
                        err = PermissionError('locked')
                        err.winerror = 33
                        raise err
                with patch.object(store, 'set', save):
                    watch.tick()
                self.assertTrue(watch._suspension_pending)
                self.assertEqual(store[SEEN], {'1:2:' + cid: True for cid in ids})
                self.assertEqual([item.chapter_id for item in engine.queue], ids + ['0'])
                self.assertIs(engine.queue[-1], original)
                self.assertEqual(engine.calls[-1][0], 'start')
                calls = list(engine.calls)
                watch.tick()
                self.assertFalse(watch._suspension_pending)
                clock[0] += 61
                watch.tick()
                self.assertEqual(engine.calls, calls)

    def test_unknown_and_close_reopen_do_not_requeue_accepted_work(self):
        watch, engine, _, clock = self.make()
        watch.tick()
        count = len(engine.calls)
        self.rows = []; clock[0] += 61; watch.tick()
        self.rows = [{'chapter_id': '4', 'available': True, 'pending': True}]; clock[0] += 61; watch.tick()
        self.assertEqual(len(engine.calls), count)
        self.rows = [{'chapter_id': '4', 'available': False}]; clock[0] += 61; watch.tick()
        self.rows = [{'chapter_id': '4', 'available': True, 'pending': True}]; clock[0] += 61; watch.tick()
        self.assertEqual(len(engine.queue), 2)
        self.assertEqual(len(engine.calls), count)

    def test_failed_stop_never_reorders_or_starts(self):
        watch, engine, store, _ = self.make(); engine.stops = False
        watch.tick()
        self.assertEqual(engine.calls, ['stop'])
        self.assertTrue(watch.suspended)
        self.assertEqual(store.get(SEEN, {}), {})

    def test_current_chapter_already_running_is_not_restarted(self):
        watch, engine, store, _ = self.make()
        engine._active_index = 0
        engine.queue[0].course = engine.course
        engine.queue[0].current_chapter_id = '4'
        watch.tick()
        self.assertEqual(engine.calls, [])
        self.assertEqual(store[SEEN], {'1:2:4': True})

    def test_existing_completed_chapter_is_refreshed_before_start(self):
        watch, engine, store, _ = self.make()
        item = types.SimpleNamespace(course=engine.course, chapter_id='4', status='done')
        engine.queue.append(item)
        watch.tick()
        self.assertEqual(engine.calls[:3], ['stop', 'reload:4', 'move'])
        self.assertIs(engine.queue[0], item)
        self.assertEqual(store[SEEN], {'1:2:4': True})

    def test_waiting_whole_course_owns_known_chapters_without_extra_items(self):
        watch, engine, store, clock = self.make()
        queued = types.SimpleNamespace(course=engine.course, chapter_id='0', mode='task', status='ready',
            chapters=[types.SimpleNamespace(chapter_id='4', status='open')], chapter_state={'4': 'pending'})
        engine.queue.append(queued)
        for _ in range(4):
            watch.tick(); clock[0] += 61
        self.assertEqual(engine.calls, [])
        self.assertEqual(len(engine.queue), 2)
        self.assertEqual(store[SEEN], {'1:2:4': True})

    def test_active_whole_course_does_not_split_other_pending_chapters(self):
        watch, engine, store, _ = self.make()
        engine.queue[0] = types.SimpleNamespace(course=engine.course, chapter_id='0', status='running',
            current_chapter_id='3', chapters=[types.SimpleNamespace(chapter_id='4', status='open')],
            chapter_state={'4': 'pending'})
        engine._active_index = 0
        watch.tick()
        self.assertEqual(engine.calls, [])
        self.assertEqual(store[SEEN], {'1:2:4': True})

    def test_whole_course_does_not_hide_a_genuinely_new_chapter(self):
        watch, engine, store, _ = self.make()
        engine.queue[0].course = engine.course
        engine.queue[0].chapters = [types.SimpleNamespace(chapter_id='3', status='open')]
        engine.queue[0].chapter_state = {'3': 'running'}
        watch.tick()
        self.assertEqual(engine.calls[:3], ['stop', 'add:4', 'move'])
        self.assertEqual(store[SEEN], {'1:2:4': True})

    def test_whole_course_does_not_hide_a_previously_closed_chapter(self):
        watch, engine, store, _ = self.make()
        engine.queue[0].course = engine.course
        engine.queue[0].chapters = [types.SimpleNamespace(chapter_id='4', status='close')]
        engine.queue[0].chapter_state = {'4': 'pending'}
        watch.tick()
        self.assertIn('add:4', engine.calls)
        self.assertEqual(store[SEEN], {'1:2:4': True})

    def test_queued_exact_chapter_is_not_reloaded_or_restarted(self):
        for status in ('pending', 'ready', 'loading', 'running', 'paused'):
            with self.subTest(status=status):
                watch, engine, store, _ = self.make()
                item = types.SimpleNamespace(course=engine.course, chapter_id='4', mode='task', status=status)
                engine.queue.append(item)
                watch.tick()
                self.assertEqual(engine.calls, [])
                self.assertEqual(store[SEEN], {'1:2:4': True})

    def test_homework_item_does_not_cover_chapter_tasks(self):
        watch, engine, store, _ = self.make()
        engine.queue.append(types.SimpleNamespace(course=engine.course, chapter_id='0', mode='homework', status='ready'))
        watch.tick()
        self.assertIn('add:4', engine.calls)

    def test_combined_course_item_covers_chapter_tasks(self):
        watch, engine, store, _ = self.make()
        item = types.SimpleNamespace(course=engine.course, chapter_id='0', mode='both', status='ready')
        engine.queue.append(item)
        watch.tick()
        self.assertEqual(engine.calls, [])
        self.assertEqual(item.mode, 'both')
        self.assertEqual(store[SEEN], {'1:2:4': True})

    def test_completed_combined_chapter_is_reused_without_changing_mode(self):
        watch, engine, store, _ = self.make()
        item = types.SimpleNamespace(course=engine.course, chapter_id='4', mode='both', status='done')
        engine.queue.append(item)
        watch.tick()
        self.assertEqual(engine.calls[:3], ['stop', 'reload:4', 'move'])
        self.assertIs(engine.queue[0], item)
        self.assertEqual(item.mode, 'both')

    def test_closed_unclaimed_chapter_can_open_once(self):
        watch, engine, store, clock = self.make([{'chapter_id': '4', 'available': False}])
        watch.tick()
        self.assertEqual(store[SEEN], {'1:2:4': False})
        self.assertEqual(engine.calls, [])
        self.rows = [{'chapter_id': '4', 'available': True, 'pending': True}]
        clock[0] += 61; watch.tick()
        self.assertEqual(engine.calls.count('add:4'), 1)
        clock[0] += 61; watch.tick()
        self.assertEqual(engine.calls.count('add:4'), 1)

    def test_accepted_claim_survives_failed_start_and_restart(self):
        watch, engine, store, clock = self.make()
        def fail_start(*args, **kwargs):
            raise RuntimeError('synthetic start failure')
        engine.start_run = fail_start
        watch.tick()
        self.assertEqual(watch.status, 'error')
        self.assertEqual(store[SEEN], {'1:2:4': True})
        fresh_engine = Engine(store)
        fresh_watch = CourseWatch(fresh_engine, store, reader=lambda *_: self.rows, clock=lambda: clock[0])
        fresh_watch.tick()
        self.assertEqual(fresh_engine.calls, [])

    def test_manual_removal_is_not_undone_by_resume_or_restart(self):
        watch, engine, store, clock = self.make()
        watch.tick()
        engine.queue_remove(0)
        watch.resume(); clock[0] += 61; watch.tick()
        self.assertEqual(engine.calls.count('add:4'), 1)
        fresh_engine = Engine(store)
        fresh_watch = CourseWatch(fresh_engine, store, reader=lambda *_: self.rows, clock=lambda: clock[0])
        fresh_watch.configure({'enabled': True, 'interval_seconds': 60,
                              'courses': [{'course_id': '1', 'clazz_id': '2'}]})
        fresh_watch.tick()
        self.assertEqual(fresh_engine.calls, [])

    def test_concurrent_scan_does_not_enter_reader_twice(self):
        watch, engine, store, _ = self.make()
        entered, release, reads = threading.Event(), threading.Event(), []
        def reader(*args):
            reads.append(True); entered.set()
            self.assertTrue(release.wait(2))
            return self.rows
        watch.reader = reader
        first = threading.Thread(target=watch.tick)
        first.start()
        try:
            self.assertTrue(entered.wait(1))
            second = threading.Thread(target=watch.tick)
            second.start(); second.join(1)
            self.assertFalse(second.is_alive())
            self.assertEqual(len(reads), 1)
            release.set(); first.join(2)
            self.assertFalse(first.is_alive())
            self.assertEqual(engine.calls.count('add:4'), 1)
        finally:
            release.set(); first.join(2)

    def test_duplicate_observations_only_admit_one_item(self):
        row = {'chapter_id': '4', 'available': True, 'pending': True}
        watch, engine, store, _ = self.make([row, dict(row)])
        watch.tick()
        self.assertEqual(engine.calls.count('add:4'), 1)
        self.assertFalse(any(str(call).startswith('reload:') for call in engine.calls))

    def test_queue_added_after_read_is_not_interrupted(self):
        watch, engine, store, _ = self.make()
        dispatch = watch.dispatch
        def intervening_add(course, chapter_ids, generation):
            engine.queue.append(types.SimpleNamespace(course=course, chapter_id='0', status='ready'))
            return dispatch(course, chapter_ids, generation)
        watch.dispatch = intervening_add
        watch.tick()
        self.assertEqual(engine.calls, [])
        self.assertTrue(engine.is_running)
        self.assertEqual(store[SEEN], {'1:2:4': True})

    def test_manual_stop_during_switch_has_priority(self):
        watch, engine, _, _ = self.make()
        def join(**_):
            worker = threading.Thread(target=engine.stop)
            worker.start(); worker.join(1)
            self.assertFalse(worker.is_alive(), 'stop join must not hold gate')
            engine.is_running = False
            return True
        engine.stop_and_wait = join
        watch.tick()
        self.assertEqual(engine.calls, ['stop'])
        self.assertTrue(watch.suspended)

    def test_blacklist_read_again_before_switch(self):
        watch, engine, _, _ = self.make()
        blocked = []
        watch.blacklist = lambda: blocked
        def reader(*_):
            blocked.append('1:2')
            return self.rows
        watch.reader = reader
        watch.tick()
        self.assertEqual(engine.calls, [])

    def test_edit_while_scanning_invalidates_result(self):
        watch, engine, _, _ = self.make()
        def reader(*_):
            watch.configure({'enabled': False})
            return self.rows
        watch.reader = reader
        watch.tick()
        self.assertEqual(engine.calls, [])
        self.assertEqual(watch.next_scan, 0)

    def test_pause_persists_but_host_shutdown_does_not(self):
        watch, engine, store, _ = self.make()
        engine.pause(); watch.tick()
        self.assertEqual(engine.calls, ['pause'])
        self.assertTrue(store[SUSPENDED])
        watch.resume(); watch.close(); engine.stop()
        self.assertFalse(store[SUSPENDED])

    def test_logged_out_and_error_never_start_work(self):
        watch, engine, _, clock = self.make()
        engine.logged_in = False; watch.tick()
        self.assertEqual(watch.status, 'waiting_login')
        engine.logged_in = True
        watch.reader = lambda *_: (_ for _ in ()).throw(OSError('timeout'))
        watch.tick()
        self.assertEqual(engine.calls, [])
        self.assertEqual(watch.next_scan, clock[0] + 60)
        self.assertFalse(watch.suspended)

    def test_verification_suspends_instead_of_repeated_scanning(self):
        watch, engine, _, _ = self.make()
        watch.reader = lambda *_: (_ for _ in ()).throw(MonitorBlocked('需本人验证'))
        watch.tick()
        self.assertTrue(watch.suspended)
        self.assertEqual(engine.calls, [])

    def test_manual_start_rejected_only_during_transition(self):
        watch, engine, _, _ = self.make()
        watch.transition = True
        with self.assertRaises(RuntimeError): engine.start_run({})
        engine.stop()
        self.assertTrue(watch.suspended)

    def test_manual_removal_while_loading_cancels_automatic_restart(self):
        watch, engine, store, _ = self.make()
        original = engine.queue[0]
        loading = threading.Event()
        add = engine.queue_add
        def delayed_add(*args, **kwargs):
            item = add(*args, **kwargs)
            item.status = 'loading'
            loading.set()
            return item
        engine.queue_add = delayed_add
        worker = threading.Thread(target=watch.tick)
        worker.start()
        try:
            self.assertTrue(loading.wait(1))
            # Wait until dispatch releases its short gate after moving the item.
            with watch.gate:
                index = next(i for i, item in enumerate(engine.queue) if item.chapter_id == '4')
                engine.queue_remove(index)
            worker.join(1)
            self.assertFalse(worker.is_alive())
            self.assertEqual(engine.queue, [original])
            self.assertTrue(watch.suspended)
            self.assertFalse(any(isinstance(call, tuple) and call[0] == 'start' for call in engine.calls))
            self.assertEqual(store.get(SEEN, {}), {'1:2:4': True})
        finally:
            watch.close()
            worker.join(1)

    def test_shutdown_during_read_prevents_more_requests_or_dispatch(self):
        watch, engine, store, _ = self.make()
        entered, requests = threading.Event(), []
        class Session:
            def get(self, *args, **kwargs):
                requests.append('GET')
                entered.set()
                self.assert_stopped = watch.closed.wait(1)
                return object()
        engine.session = Session()
        def tree(session, **kwargs):
            session.get('https://example.invalid/catalogue')
            self.fail('cancelled GET must be rejected before catalogue parsing')
        fake = types.SimpleNamespace(fetch_chapter_tree=tree, fetch_task_points_ex=lambda *a, **k: self.fail('extra card request'))
        watch.reader = read_course
        with patch.dict(sys.modules, {'core': types.ModuleType('core'), 'core.taskpoint': fake}):
            watch.start()
            self.assertTrue(entered.wait(1))
            self.assertTrue(watch.close())
        self.assertEqual(requests, ['GET'])
        self.assertEqual(engine.calls, [])
        self.assertEqual(store.get(SEEN, {}), {})
        self.assertFalse(store.get(SUSPENDED, False))

    def test_close_verifies_final_values_even_after_write_succeeded(self):
        import json, tempfile
        with tempfile.TemporaryDirectory() as tmp:
            watch, engine, store, _ = self.make()
            store.path = Path(tmp)/'state.json'
            store.contains = store.__contains__
            store.path.write_text(json.dumps(store), encoding='utf8')
            watch.suspend()
            self.assertTrue(watch.close(flush=False))
            self.assertFalse(watch.flush_pending(timeout=0))
            store.path.write_text(json.dumps(store), encoding='utf8')
            self.assertTrue(watch.flush_pending(timeout=0))

    def test_close_flushes_after_last_worker_event_and_reports_persistent_lock(self):
        watch, engine, store, _ = self.make()
        self.assertTrue(watch.close(flush=False))
        engine._fusion_retry_progress = lambda: False
        self.assertFalse(watch.flush_pending(timeout=0))
        attempts = iter([False, True])
        engine._fusion_retry_progress = lambda: next(attempts)
        self.assertTrue(watch.flush_pending(timeout=1))
        self.assertFalse(engine.calls)

    def test_shutdown_error_is_not_a_successful_save(self):
        watch, engine, store, _ = self.make()
        def locked(key, value):
            raise PermissionError()
        store.set = locked
        engine.stop()
        self.assertTrue(watch.close(flush=False))
        self.assertFalse(watch.flush_pending(timeout=0))
        self.assertTrue(watch._suspension_pending)
        self.assertEqual(engine.calls, ['stop'])

    def test_close_reports_a_thread_that_did_not_stop(self):
        watch, _, _, _ = self.make()
        calls = []
        watch.thread = types.SimpleNamespace(join=lambda **kw: calls.append(kw), is_alive=lambda: True)
        self.assertFalse(watch.close())
        self.assertTrue(watch.closed.is_set())
        self.assertEqual(calls, [{'timeout': 25}])

    def test_closed_time_and_unknown_cards(self):
        watch, engine, _, _ = self.make()
        chapters = [types.SimpleNamespace(chapter_id=str(i), status=status, parent_node_id='0')
                    for i, status in [(4, 'close'), (5, 'time'), (6, 'task'), (7, '1'), (8, 'open')]]
        tree = types.SimpleNamespace(chapters=chapters, face_check=False, status=types.SimpleNamespace(face_check=False, filed=False))
        calls = []
        def fetch(*_, chapter_id, **kwargs):
            calls.append(chapter_id)
            point = types.SimpleNamespace(task_type='work', finished=chapter_id == '8', extra={'is_job': True})
            return types.SimpleNamespace(face_check=False, diag={}, points=[] if chapter_id == '7' else [point])
        fake = types.SimpleNamespace(fetch_chapter_tree=lambda *_, **__: tree, fetch_task_points_ex=fetch)
        engine.session = object()
        with patch.dict(sys.modules, {'core': types.ModuleType('core'), 'core.taskpoint': fake}):
            rows = read_course(engine, engine.course, lambda: False)
        self.assertEqual(calls, ['6', '7', '8'])
        self.assertEqual(rows, [{'chapter_id': '4', 'available': False}, {'chapter_id': '5', 'available': False},
            {'chapter_id': '6', 'available': True, 'pending': True}, {'chapter_id': '8', 'available': True, 'pending': False}])

    def test_reader_fetches_only_unclaimed_chapter_cards(self):
        watch, engine, _, _ = self.make()
        engine._fusion_course_watch = watch
        watch.seen = {'1:2:4': True, '1:2:5': False}
        engine.session = object()
        tree = types.SimpleNamespace(chapters=[types.SimpleNamespace(chapter_id=cid, status='open', parent_node_id='0')
            for cid in ('4', '5', '6')], face_check=False, status=types.SimpleNamespace(face_check=False, filed=False))
        calls = []
        def fetch(*args, chapter_id, **kwargs):
            calls.append(chapter_id)
            return types.SimpleNamespace(face_check=False, diag={}, points=[types.SimpleNamespace(task_type='video', finished=False, extra={'is_job': True})])
        fake = types.SimpleNamespace(fetch_chapter_tree=lambda *args, **kwargs: tree, fetch_task_points_ex=fetch)
        with patch.dict(sys.modules, {'core': types.ModuleType('core'), 'core.taskpoint': fake}):
            rows = read_course(engine, engine.course, lambda: False)
        self.assertEqual(calls, ['5', '6'])
        self.assertEqual([row['chapter_id'] for row in rows], ['5', '6'])

    def test_reader_refreshes_tree_but_no_cards_when_all_chapters_are_claimed(self):
        watch, engine, _, _ = self.make()
        engine._fusion_course_watch = watch
        watch.seen = {'1:2:4': True}
        engine.session = object()
        tree = types.SimpleNamespace(chapters=[types.SimpleNamespace(chapter_id='4', status='open', parent_node_id='0')],
            face_check=False, status=types.SimpleNamespace(face_check=False, filed=False))
        catalogues = []
        def catalogue(*args, **kwargs):
            catalogues.append(True)
            return tree
        fake = types.SimpleNamespace(fetch_chapter_tree=catalogue,
            fetch_task_points_ex=lambda *args, **kwargs: self.fail('claimed chapter must not request cards'))
        with patch.dict(sys.modules, {'core': types.ModuleType('core'), 'core.taskpoint': fake}):
            rows = read_course(engine, engine.course, lambda: False)
        self.assertEqual(rows, [])
        self.assertEqual(catalogues, [True])


if __name__ == '__main__':
    unittest.main(verbosity=2)
