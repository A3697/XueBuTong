"""Original homework loader, verification protocol and recovery adapter, offline.

Only transport, OCR recognition and retry delays are synthetic. The installed
challenge parser, form/image requests, submit verdict, resource probe, engine
loader and catalogue validation run unchanged. No live account files are read.
"""
import base64
import html.parser
import json
import logging
import os
from pathlib import Path
import sys
import tempfile
import threading
import time
import types
import unittest
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

SOURCE = Path(os.environ.get('XBT_SOURCE_ROOT', Path(__file__).resolve().parents[1]))
RUNTIME = Path(os.environ['XBT_RUNTIME_ROOT']) / 'star-runtime'
RECORD = Path(tempfile.mkdtemp(prefix='homework-recovery-', dir=os.environ['XBT_QA_ROOT']))
os.chdir(RECORD)
sys.dont_write_bytecode = True
sys.path[:0] = [str(SOURCE / 'src/fusion'), str(RUNTIME)]
HANDLES = [os.add_dll_directory(str(p)) for p in {RUNTIME, *(f.parent for f in RUNTIME.rglob('*.pyd'))}]

def audit(event, args):
    if event.startswith(('socket.', 'subprocess.')) or event in ('os.system', 'os.startfile'):
        raise AssertionError('Offline recovery fixture forbids external activity')
    if event == 'open' and args:
        mode, flags = args[1:3]
        writing = isinstance(mode, str) and any(c in mode for c in 'wax+') or isinstance(flags, int) and flags & (os.O_WRONLY | os.O_RDWR | os.O_CREAT | os.O_TRUNC)
        # fdopen wraps a descriptor whose creating path was checked already.
        if writing and not isinstance(args[0], int) and not Path(os.fsdecode(args[0])).resolve().is_relative_to(RECORD):
            raise AssertionError('Offline recovery fixture write escaped QA')
sys.addaudithook(audit)
logging.disable(logging.CRITICAL)
import core.paths
core.paths.user_data_dir = lambda: RECORD
import core.log
core.log.get_logger = lambda *a, **kw: logging.getLogger('fixture')
core.log.get_category_logger = core.log.get_logger
import core.antispider as anti
from antispider_recovery import install as install_recovery, OCRCancelled

current = None
def prepare():
    current.ocr_prepare += 1
    if recovery['cancelled']():
        raise OCRCancelled()
def solve(image):
    current.ocr_solve += 1
    if recovery['cancelled']():
        raise OCRCancelled()
    return '4826', 'synthetic recognition'
recovery = install_recovery(ocr=types.SimpleNamespace(prepare=prepare, solve=solve))
anti.ddddocr_available = lambda: True
import engine.unlock as unlock
from engine.app import AppEngine
from engine.models import QueueItem
from core.models import Course
from core.storage import KeyValueStore
import requests
import homework_catalog as catalog
catalog._INTERVAL = 0
catalog.install()

PNG = base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j9QAAAABJRU5ErkJggg==')

def response(url, body, *, status=200, content_type='text/html'):
    value = requests.Response()
    value.status_code, value.url, value.encoding = status, url, 'utf-8'
    value.headers['Content-Type'] = content_type
    value._content = body if isinstance(body, bytes) else body.encode('utf-8')
    return value

def page(number, *, invalid=''):
    ids = [1, 2] if number == 1 else [3, 4]
    course = '999' if invalid == 'course' else '100'
    clazz = '999' if invalid == 'class' else '200'
    status = '1' if invalid == 'status' else '0'
    total = 5 if invalid == 'count' else 4
    rows = ''.join('<li onclick="goTask(this);" data="https://mooc1.chaoxing.com/mooc-ans/mooc2/work/task?workId=%d&amp;answerId=0" aria-label="合成作业 ; %s"><p class="overHidden2 fl">合成作业</p></li>' % (uid, '已完成' if uid == 1 else '未交') for uid in ids)
    return (f'<input id="courseId" value="{course}"><input id="classId" value="{clazz}"><input id="status" value="{status}">'
            f'<span>1/{total}</span>{rows}<script>$("#page").paging({{nowPage : {number},pageNum : 2,callback:function(num){{}}}});</script>')

class Transport(requests.Session):
    def __init__(self, case):
        super().__init__()
        self.case = case
        self.calls = []
        self.restored = False
    def challenge(self, url):
        if self.case.html_challenge:
            return response(url, '<html><body>【9010】操作异常，请输入图片中的验证码</body></html>', status=202)
        body = {'error': 'invalid_verify', 'error_description': 'synthetic challenge',
                'verify_path': '/antispiderShowVerify.ac', 'verify_png_path': '/processVerifyPng.ac',
                'unlock_form_path': '/html/processVerify.ac', 'unlock_form_ucodename': 'ucode'}
        return response(url, json.dumps(body), status=202, content_type='application/json')
    def request(self, method, url, **kwargs):
        path = urlsplit(url).path
        self.calls.append((method, path))
        if 'processVerifyPng' in path:
            if self.case.hold_image:
                self.case.image_started.set()
                if not self.case.image_release.wait(5):
                    raise AssertionError('Fixture image was not released')
            if self.case.cancel == 'image':
                self.case.engine.stop()
            if self.case.cancel == 'image-epoch':
                self.case.engine.stop()
                self.case.engine._stop_requested = False
            if self.case.cancel == 'image-session':
                self.case.engine.session = requests.Session()
            return response(url, PNG, content_type='image/png')
        if 'processVerify.ac' in path:
            self.case.submits += 1
            if self.case.accepted and not self.case.still_blocked:
                self.restored = True
            return response(url, json.dumps({'status': True} if self.case.accepted else {'error': 'invalid_verify', 'error_description': '验证码错误'}), content_type='application/json')
        if 'antispiderShowVerify' in path:
            return response(url, '<form><input type="hidden" name="fixture" value="offline"></form>')
        if '/visit/' in path:
            if self.case.cancel == 'entry':
                self.case.engine.stop()
            if self.case.cancel == 'session':
                self.case.engine.session = requests.Session()
            if self.case.challenge_at == 'entry' and not self.restored:
                return self.challenge(url)
            if self.case.timeout:
                raise requests.ReadTimeout('synthetic timeout')
            return response(url, '<input id="workEnc" value="fixture">')
        if path.endswith('/work/list'):
            number = int(parse_qs(urlsplit(url).query)['pageNum'][0])
            self.case.pages_read.append(number)
            if self.case.challenge_at == 'page2' and number == 2 and not self.restored:
                return self.challenge(url)
            return response(url, page(number, invalid=self.case.invalid if self.restored and number == 2 else ''))
        raise AssertionError('Unexpected synthetic protocol request: ' + path)

class RecoveryContract(unittest.TestCase):
    def setUp(self):
        global current
        current = self
        self.challenge_at = 'entry'
        self.accepted, self.still_blocked, self.timeout = True, False, False
        self.cancel, self.invalid = '', ''
        self.html_challenge = self.hold_image = False
        self.image_started, self.image_release = threading.Event(), threading.Event()
        self.ocr_prepare = self.ocr_solve = self.submits = 0
        self.pages_read, self.events = [], []
        self.auto = True
        self.folder = RECORD / self._testMethodName
        self.folder.mkdir()
        self.store = KeyValueStore(self.folder / 'state.json')
        self.store.set('task.progress.unrelated', {'0': {'state': 'done'}})
        self.engine = AppEngine(store=self.store, emit=self.events.append, base_dir=self.folder)
        self.transport = Transport(self)
        self.engine.session = self.transport
        self.item = QueueItem(course=Course(course_id='100', clazz_id='200', cpi='300', name='Synthetic'), mode='homework')
        self.engine.queue.append(self.item)
        recovery.update(ready=None, failed=False, error='', reason='')
        recovery['emit'] = self.events.append
        recovery['bind'](self.engine)
        unlock.ConfigManager = lambda *a, **kw: types.SimpleNamespace(load=lambda: types.SimpleNamespace(auto_captcha=self.auto, captcha_command=''))
        self.engine.unlock.rounds = lambda: (1, 0)
        # Preserve the shipped auto_unlock protocol and verdict/probe behavior;
        # cap synthetic attempts and delay only, making failure cases bounded.
        def bounded_unlock(*args, **kwargs):
            kwargs.update(max_attempts=1, pause=0)
            return anti.auto_unlock(*args, **kwargs)
        unlock.auto_unlock = bounded_unlock
    def tearDown(self):
        self.assertEqual(self.store.get('task.progress.unrelated'), {'0': {'state': 'done'}})
        self.assertFalse(hasattr(catalog._CONTEXT, 'engine'))
    def load(self):
        self.engine._load_item(self.item, force=True)
    def wait_loading(self):
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            if (self.item.status != 'loading' and not self.engine._fusion_homework_active
                    and not self.engine._load_pending and self.engine._load_queue.empty()):
                return
            time.sleep(.01)
        self.fail('Original loader did not settle')
    def failure(self):
        try:
            self.load()
        except (catalog.HomeworkListError, requests.RequestException):
            pass
        self.assertEqual(self.item.status, 'failed')
        self.assertFalse(self.item._fusion_homework_loaded)
        self.assertEqual(self.item.tasks, [])
    def test_entry_challenge_recovers_and_probe_completes_full_catalogue(self):
        self.load()
        self.assertEqual(self.item.status, 'ready')
        self.assertTrue(self.item._fusion_homework_loaded)
        self.assertEqual(len(self.item.tasks), 3)
        self.assertGreater(self.ocr_solve, 0)
        self.assertGreater(self.submits, 0)
        self.assertEqual(self.pages_read, [1, 2])
        self.assertEqual(catalog._state(self.transport)['blocked'], 0)
    def test_second_page_challenge_restarts_full_validation(self):
        self.challenge_at = 'page2'
        self.load()
        self.assertEqual(self.item.status, 'ready')
        self.assertEqual(self.pages_read, [1, 2, 1, 2])
        self.assertEqual(len(self.item.tasks), 3)
    def test_html_202_uses_original_challenge_defaults_and_real_protocol(self):
        self.html_challenge = True
        self.load()
        self.assertEqual(self.item.status, 'ready')
        self.assertGreater(self.ocr_solve, 0)
    def test_disabled_auto_verification_never_runs_ocr(self):
        self.auto = False
        self.failure()
        self.assertEqual((self.ocr_prepare, self.ocr_solve, self.submits), (0, 0, 0))
    def test_accepted_submission_without_resource_recovery_stays_failed_and_cools_down(self):
        self.still_blocked = True
        self.failure()
        self.assertGreater(self.submits, 0)
        before = len(self.transport.calls)
        self.failure()
        self.assertEqual(len(self.transport.calls), before)
        self.assertGreater(catalog._state(self.transport)['blocked'] - time.monotonic(), 110)
    def test_rejected_submission_cools_down_without_fake_completion(self):
        self.accepted = False
        self.failure()
        self.assertGreater(self.submits, 0)
        before = len(self.transport.calls)
        self.failure()
        self.assertEqual(len(self.transport.calls), before)
    def test_stop_before_loading_is_not_cleared(self):
        self.engine.stop()
        self.failure()
        self.assertTrue(self.engine._stop_requested)
        self.assertEqual(self.transport.calls, [])
        self.assertEqual(catalog._state(self.transport)['blocked'], 0)
    def test_explicit_reload_after_completed_stop_starts_a_fresh_acquisition(self):
        self.engine.stop_and_wait(timeout=2)
        self.assertTrue(self.engine._stop_requested)
        self.assertFalse(self.engine.is_running)
        self.engine.request_load(self.item, force=True)
        self.wait_loading()
        self.assertEqual(self.item.status, 'ready')
        self.assertGreater(self.ocr_solve, 0)
    def test_explicit_queue_add_after_completed_stop_uses_fresh_acquisition(self):
        course = self.item.course
        self.engine.queue.clear()
        self.engine.stop_and_wait(timeout=2)
        self.engine.queue_add(course, mode='homework')
        self.item = self.engine.queue[-1]
        self.wait_loading()
        self.assertEqual(self.item.status, 'ready')
        self.assertGreater(self.ocr_solve, 0)
    def test_pending_callback_keeps_old_epoch_even_if_run_flag_is_reset(self):
        self.engine._load_worker = types.SimpleNamespace(is_alive=lambda: True)
        self.engine.request_load(self.item, force=True)
        self.engine.stop()
        # Simulate an upstream flag reset; actual watch interleaving is covered
        # separately below. It must not revive this older callback.
        self.engine._stop_requested = False
        self.engine._load_worker = threading.Thread(target=self.engine._load_worker_loop, daemon=True)
        self.engine._load_worker.start()
        self.wait_loading()
        self.assertEqual(self.item.status, 'failed')
        self.assertEqual(self.transport.calls, [])
        self.assertFalse(hasattr(self.item, '_fusion_homework_request_epoch'))
        self.load()
        self.assertEqual(self.item.status, 'ready', 'Consumed request token must not poison a fresh runner load')
    def test_duplicate_pending_reload_coalesces_and_latest_explicit_request_wins(self):
        self.engine._load_worker = types.SimpleNamespace(is_alive=lambda: True)
        self.engine.request_load(self.item, force=True)
        self.engine.stop()
        self.engine.request_load(self.item, force=True)
        self.engine.request_load(self.item, force=True)
        self.assertEqual(self.engine._load_queue.qsize(), 1)
        self.engine._load_worker = threading.Thread(target=self.engine._load_worker_loop, daemon=True)
        self.engine._load_worker.start()
        self.wait_loading()
        self.assertEqual(self.item.status, 'ready')
        self.assertEqual(self.ocr_solve, 1)
    def test_new_stop_with_active_loader_cannot_be_cleared_by_reload(self):
        self.hold_image = True
        self.engine.request_load(self.item, force=True)
        self.assertTrue(self.image_started.wait(3))
        self.engine.stop()
        self.engine.request_load(self.item, force=True)
        self.assertTrue(self.engine._stop_requested)
        self.image_release.set()
        self.wait_loading()
        self.assertEqual(self.item.status, 'failed')
        self.assertEqual(self.submits, 0)
        self.hold_image = False
        self.engine.request_load(self.item, force=True)
        self.wait_loading()
        self.assertEqual(self.item.status, 'ready')
    def test_stop_during_request_prevents_ocr(self):
        self.cancel = 'entry'
        self.failure()
        self.assertTrue(self.engine._stop_requested)
        self.assertEqual(self.ocr_prepare, 0)
        self.assertEqual(catalog._state(self.transport)['blocked'], 0)
    def test_explicit_stop_does_not_warn_about_account_or_load_failure(self):
        for mode, stage in [('homework', 'entry'), ('both', 'entry'), ('homework', 'image-epoch')]:
            with self.subTest(mode=mode, stage=stage):
                self.item.mode, self.item.status = mode, 'ready'
                self.engine._stop_requested = False
                self.cancel = stage
                with patch.object(logging.Logger, 'warning', autospec=True) as warning:
                    if mode == 'both':
                        self.engine._load_homework_into(self.item)
                        self.assertEqual(self.item.status, 'ready')
                    else:
                        self.failure()
                self.assertTrue(self.item._fusion_homework_stopped)
                self.assertFalse(self.item.error)
                self.assertNotIn('作业列表加载失败', str(warning.call_args_list))
                self.assertNotIn('请确认账号状态', str(warning.call_args_list))
        self.assertEqual(self.submits, 0)

    def test_late_timeout_obeys_stop_without_hiding_current_or_session_errors(self):
        self.challenge_at = ''
        for mode in ('homework', 'both'):
            for action in ('stop', 'epoch', 'session', 'current'):
                with self.subTest(mode=mode, action=action):
                    self.item.mode, self.item.status, self.item.error = mode, 'ready', ''
                    self.engine.session = self.transport
                    self.engine._stop_requested = False

                    def timeout(*args, **kwargs):
                        if action in ('stop', 'epoch'):
                            self.engine.stop()
                        if action == 'epoch':
                            self.engine._stop_requested = False
                        if action == 'session':
                            self.engine.session = requests.Session()
                        raise requests.ReadTimeout('late synthetic timeout')

                    with patch.object(self.transport, 'request', side_effect=timeout), \
                            patch.object(logging.Logger, 'warning', autospec=True) as warning:
                        if mode == 'both':
                            self.engine._load_homework_into(self.item)
                            self.assertEqual(self.item.status, 'ready')
                        else:
                            self.failure()
                    stopped = action in ('stop', 'epoch')
                    self.assertEqual(self.item._fusion_homework_stopped, stopped)
                    self.assertEqual('作业列表加载失败' in str(warning.call_args_list), not stopped)
                    if stopped:
                        self.assertFalse(self.item.error)
        self.assertEqual(self.submits, 0)

    def test_replaced_read_cannot_overwrite_newer_homework_result(self):
        self.challenge_at = ''
        for mode in ('homework', 'both'):
            for timeout in (True, False):
                with self.subTest(mode=mode, timeout=timeout):
                    self.item.mode, self.item.status, self.item.error = mode, 'ready', ''
                    self.engine.session = self.transport
                    self.engine._stop_requested = False
                    started, release = threading.Event(), threading.Event()
                    errors = []

                    def slow_entry(method, url, **kwargs):
                        started.set()
                        if not release.wait(5):
                            raise AssertionError('Old read was not released')
                        if timeout:
                            raise requests.ReadTimeout('late synthetic timeout')
                        return response(url, '<input id="workEnc" value="old">')

                    def read():
                        try:
                            if mode == 'both':
                                self.engine._load_homework_into(self.item)
                            else:
                                self.load()
                        except BaseException as error:
                            errors.append(error)

                    with patch.object(self.transport, 'request', side_effect=slow_entry), \
                            patch.object(logging.Logger, 'warning', autospec=True) as warning:
                        worker = threading.Thread(target=read)
                        worker.start()
                        try:
                            self.assertTrue(started.wait(3))
                            self.engine.stop()
                            self.engine._stop_requested = False
                            self.engine.session = Transport(self)
                            read()
                            count = len(self.events)
                            self.assertTrue(self.item._fusion_homework_loaded)
                        finally:
                            release.set()
                            worker.join(5)
                    self.assertFalse(worker.is_alive())
                    self.assertEqual(errors, [])
                    self.assertEqual(len(self.events), count)
                    self.assertEqual(self.item.status, 'ready')
                    self.assertFalse(self.item._fusion_homework_stopped)
                    self.assertFalse(self.item.error)
                    rows = self.item.tasks if mode == 'homework' else self.item.homeworks
                    self.assertEqual([r.extra['work_id'] for r in rows], ['2', '3', '4'])
                    self.assertNotIn('作业列表加载失败', str(warning.call_args_list))


    def test_real_load_failure_is_still_reported(self):
        self.challenge_at = ''
        self.timeout = True
        with patch.object(logging.Logger, 'warning', autospec=True) as warning:
            self.failure()
        self.assertFalse(self.item._fusion_homework_stopped)
        self.assertIn('作业列表加载失败', str(warning.call_args_list))
        self.assertIn('synthetic timeout', str(warning.call_args_list))

    def test_changed_session_stops_old_loader_before_ocr(self):
        self.cancel = 'session'
        self.failure()
        self.assertEqual((self.ocr_prepare, self.submits), (0, 0))
    def test_new_cookie_identity_recovers_after_failure_cooldown(self):
        self.accepted = False
        self.failure()
        self.accepted = True
        self.transport.cookies.set('synthetic-login', 'new-session')
        self.load()
        self.assertEqual(self.item.status, 'ready')
        self.assertEqual(catalog._state(self.transport)['blocked'], 0)
    def test_stop_during_image_prevents_submission_and_retry(self):
        self.cancel = 'image'
        self.failure()
        self.assertTrue(self.engine._stop_requested)
        self.assertEqual(self.submits, 0)
        self.assertEqual(catalog._state(self.transport)['blocked'], 0)
    def test_stop_epoch_during_image_survives_upstream_flag_reset(self):
        self.cancel = 'image-epoch'
        self.failure()
        self.assertFalse(self.engine._stop_requested)
        self.assertEqual(self.submits, 0)
        self.assertEqual(catalog._state(self.transport)['blocked'], 0)
    def test_session_replacement_during_image_prevents_old_submission(self):
        self.cancel = 'image-session'
        self.failure()
        self.assertEqual(self.submits, 0)
        self.assertEqual(catalog._state(self.transport)['blocked'], 0)
    def test_actual_watch_resumption_cannot_revive_old_image_or_ocr_result(self):
        from course_watch import CourseWatch
        for phase in ('image', 'solve'):
            with self.subTest(phase=phase):
                self.transport = Transport(self)
                self.engine.session = self.transport
                self.engine.user = types.SimpleNamespace(uid='fixture', name='Synthetic')
                self.engine.courses = [self.item.course]
                watcher = CourseWatch(self.engine, self.store, reader=lambda *_: [])
                watcher.configure({'enabled': True, 'interval_seconds': 300,
                                   'courses': [{'course_id': '100', 'clazz_id': '200'}]})
                observed = []
                def stop_and_resume():
                    self.engine.stop()
                    watcher.resume()
                    watcher.tick()
                    observed.append(not self.engine._stop_requested)
                original_request, original_solve = self.transport.request, anti.solve_with_ddddocr
                def request(method, url, **kwargs):
                    result = original_request(method, url, **kwargs)
                    if 'processVerifyPng' in url:
                        stop_and_resume()
                    return result
                def solve(*args, **kwargs):
                    result = original_solve(*args, **kwargs)
                    stop_and_resume()
                    return result
                if phase == 'image':
                    self.transport.request = request
                else:
                    anti.solve_with_ddddocr = solve
                try:
                    self.failure()
                finally:
                    anti.solve_with_ddddocr = original_solve
                    watcher.close()
                self.assertEqual(observed, [True], 'Actual watch tick must have cleared the flag')
                self.assertEqual(self.submits, 0)
                self.assertEqual(catalog._state(self.transport)['blocked'], 0)
    def test_session_guard_is_local_to_acquisition_thread_and_preserves_cookies(self):
        self.assertIs(self.engine.unlock._session(), self.transport)
        with catalog._acquiring(self.engine):
            guarded = self.engine.unlock._session()
            self.assertIsNot(guarded, self.transport)
            self.assertIs(guarded.cookies, self.transport.cookies)
            other = []
            thread = threading.Thread(target=lambda: other.append(self.engine.unlock._session()))
            thread.start()
            thread.join(2)
            self.assertFalse(thread.is_alive())
            self.assertEqual(len(other), 1)
            self.assertIs(other[0], self.transport)
    def test_background_and_explicit_no_recovery_never_invoke_ocr(self):
        for explicit in (False, True):
            session = Transport(self)
            if explicit:
                catalog._CONTEXT.engine = self.engine
            try:
                with self.assertRaises(catalog.HomeworkListError):
                    catalog.fetch_homework_list(session, '100', '200', '300', recovery=not explicit)
            finally:
                if explicit:
                    del catalog._CONTEXT.engine
        self.assertEqual((self.ocr_prepare, self.ocr_solve, self.submits), (0, 0, 0))
    def test_normal_timeout_does_not_start_verification(self):
        self.challenge_at = ''
        self.timeout = True
        self.failure()
        self.assertEqual((self.ocr_prepare, self.ocr_solve, self.submits), (0, 0, 0))
        self.assertEqual(catalog._state(self.transport)['blocked'], 0)
    def test_probe_and_catalogue_lock_do_not_deadlock(self):
        errors = []
        def load():
            try:
                self.load()
            except BaseException as error:
                errors.append(type(error).__name__)
        thread = threading.Thread(target=load, daemon=True)
        thread.start()
        thread.join(10)
        self.assertFalse(thread.is_alive(), 'catalogue lock/probe deadlock')
        self.assertEqual(errors, [])
        self.assertEqual(self.item.status, 'ready')
    def test_recovered_response_still_requires_course_class_status_and_total(self):
        for invalid in ('course', 'class', 'status', 'count'):
            with self.subTest(invalid=invalid):
                self.invalid = invalid
                self.transport = Transport(self)
                self.engine.session = self.transport
                self.failure()

if __name__ == '__main__':
    suite = unittest.defaultTestLoader.loadTestsFromTestCase(RecoveryContract)
    result = unittest.TextTestRunner(verbosity=2).run(suite)
    (RECORD / 'result.json').write_text(json.dumps({'passed': result.wasSuccessful(), 'tests': result.testsRun,
        'failures': len(result.failures), 'errors': len(result.errors),
        'realComponents': ['AppEngine homework loader', 'parse_challenge', 'UnlockService', 'auto_unlock', 'fetch_captcha', 'unlock_with_code', 'original homework parser', 'recovery adapter'],
        'synthetic': ['HTTP transport', 'OCR recognition', 'auto flag configuration reader', 'retry delay/attempt cap', 'upstream run-flag reset in delayed-callback case'], 'network': 'disabled'}, ensure_ascii=False, indent=2), 'utf-8')
    print(json.dumps({'record': str(RECORD), 'passed': result.wasSuccessful()}))
    raise SystemExit(0 if result.wasSuccessful() else 1)
