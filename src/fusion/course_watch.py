"""Account-local opening monitor, using the original engine and one runner only."""
import copy
import hmac
import json
import logging
import re
import threading
import time
from contextlib import contextmanager
from functools import wraps

CONFIG = 'config.fusion_course_watch'
SEEN = 'integration.course_watch_seen'
SUSPENDED = 'integration.course_watch_suspended'


class MonitorBlocked(RuntimeError):
    pass


class ScanCancelled(RuntimeError):
    pass


def normalize(value):
    if not isinstance(value, dict):
        raise ValueError('监控配置无效')
    enabled, interval, courses = value.get('enabled', False), value.get('interval_seconds', 300), value.get('courses', [])
    if type(enabled) is not bool or type(interval) is not int or not 60 <= interval <= 86400:
        raise ValueError('扫描间隔必须为 60～86400 秒')
    if not isinstance(courses, list) or len(courses) > 200:
        raise ValueError('最多选择 200 门课程')
    rows = {}
    for course in courses:
        if not isinstance(course, dict) or any(not isinstance(course.get(k), str) or not re.fullmatch(r'[0-9]{1,32}', course[k]) for k in ('course_id', 'clazz_id')):
            raise ValueError('课程标识无效')
        rows[course['course_id'] + ':' + course['clazz_id']] = {k: course[k] for k in ('course_id', 'clazz_id')}
    if enabled and not rows:
        raise ValueError('请至少选择一门课程')
    return {'enabled': enabled, 'interval_seconds': interval, 'courses': list(rows.values())}


def course_key(course):
    return str(course.course_id) + ':' + str(course.clazz_id)


def task_pending(point, force_optional=False):
    extra = getattr(point, 'extra', {}) or {}
    if extra.get('isPassed') is True or extra.get('completion_verified') is True or getattr(point, 'server_done', False):
        return False
    # Optional quizzes are governed by the same managed force-answer setting;
    # parent completion alone must not manufacture a submitted quiz result.
    if force_optional and extra.get('is_job') is False and getattr(point, 'task_type', '') in ('work', 'workid', 'quiz'):
        return True
    return not bool(getattr(point, 'finished', False))


def read_course(engine, course, cancelled):
    """Read catalogue/cards only. Missing cards are unknown, never an opening."""
    from core.taskpoint import fetch_chapter_tree, fetch_task_points_ex
    class SessionView:
        def __getattr__(self, name):
            return getattr(engine.session, name)
        def get(self, *args, **kwargs):
            if cancelled():
                raise ScanCancelled()
            response = engine.session.get(*args, **kwargs)
            if cancelled():
                raise ScanCancelled()
            return response
    session = SessionView()
    tree = fetch_chapter_tree(session, clazz_id=course.clazz_id, cpi=course.cpi, timeout=20)
    if tree.face_check or getattr(tree.status, 'face_check', False):
        raise MonitorBlocked('课程要求本人验证，监控已暂停')
    if getattr(tree.status, 'filed', False):
        return []
    observations = []
    claimed = getattr(getattr(engine, '_fusion_course_watch', None), 'seen', {})
    prefix = course_key(course) + ':'
    for chapter in tree.chapters:
        if cancelled():
            break
        cid = str(chapter.chapter_id)
        if not re.fullmatch(r'[0-9]{1,32}', cid):
            continue
        # Skip catalogue containers. Only leaf chapters have runnable cards.
        if any(str(getattr(child, 'parent_node_id', '')) == cid for child in tree.chapters):
            continue
        # Accepted chapters cannot be admitted again. Refreshing the tree is
        # enough to discover new chapters; do not fetch their old cards again.
        if claimed.get(prefix + cid) is True:
            continue
        # Confirmed in the official Android Course2/ChapterDetailViewModel:
        # close = teacher-closed, time = outside the chapter's opening window.
        # task is rule-dependent, and numeric/absent states remain unknown.
        if str(chapter.status) in ('close', 'time'):
            observations.append({'chapter_id': cid, 'available': False})
            continue
        result = fetch_task_points_ex(session, course_id=course.course_id,
            clazz_id=course.clazz_id, chapter_id=cid, cpi=course.cpi, timeout=20, use_cache=False)
        if result.face_check:
            raise MonitorBlocked('章节要求本人验证，监控已暂停')
        if not result.points or result.diag.get('locked_hint'):
            # The original engine uses the same hint for genuinely empty,
            # sequentially locked and unpublished pages. Do not guess status.
            continue
        settings = (engine.store.get('config.fusion_answer_policy') or {}).get('settings', {})
        force_optional = settings.get('work-when-no-job') is True
        pending = any(task_pending(p, force_optional) and ((getattr(p, 'extra', {}) or {}).get('is_job') is not False
                      or force_optional) for p in result.points)
        observations.append({'chapter_id': cid, 'available': True, 'pending': pending})
    return observations


class CourseWatch:
    def __init__(self, engine, store, blacklist=lambda: (), reader=read_course, clock=time.time):
        self.engine, self.store, self.blacklist, self.reader, self.clock = engine, store, blacklist, reader, clock
        self.gate, self.local = threading.RLock(), threading.local()
        self.scan_gate = threading.Lock()
        self.wake, self.closed = threading.Event(), threading.Event()
        self.thread = None
        self.generation, self.transition = 0, False
        self.next_scan, self.last_scan = 0, None
        self.message, self.status = '', 'disabled'
        self.suspended = bool(store.get(SUSPENDED))
        self._suspension_pending = False
        try:
            self.config = normalize(store.get(CONFIG) or {})
        except (ValueError, TypeError):
            self.config = normalize({})
        raw = store.get(SEEN) or {}
        self.seen = {k: v for k, v in raw.items() if isinstance(k, str) and type(v) is bool} if isinstance(raw, dict) else {}
        self._wrap_engine()

    def snapshot(self):
        with self.gate:
            status = 'disabled' if not self.config['enabled'] else 'suspended' if self.suspended else self.status
            message = self.message
            if self._suspension_pending:
                message += ('。' if message else '') + '监控状态尚未保存，正在重试'
            return {'config': copy.deepcopy(self.config), 'state': {'status': status, 'suspended': self.suspended,
                'message': message, 'save_pending': self._suspension_pending, 'last_scan_at': self.last_scan, 'next_scan_at': self.next_scan or None}}

    def emit(self):
        self.engine.emit({'type': 'integration.course-watch', 'payload': self.snapshot()})

    def _save_watch_value(self, key, value):
        try:
            self.store.set(key, value)
        except PermissionError as exc:
            # Only defer after the native store accepted this exact update.
            # Saving the latest suspended flag flushes the full account,
            # without replaying a priority switch or an earlier configuration.
            if (getattr(exc, 'winerror', None) not in (5, 32, 33)
                    or self.store.get(key) != value):
                raise
            self._suspension_pending = True
            logging.getLogger(__name__).warning('监控状态尚未保存，将重试写入（%s）', type(exc).__name__)

    @contextmanager
    def _watch_update(self, *keys):
        # KeyValueStore mutates _data before replacing state.json. Hold its
        # reentrant lock through rollback, including keys not previously set.
        lock = getattr(self.store, '_lock', self.gate)
        with lock:
            data = getattr(self.store, '_data', self.store)
            before = {k: data[k] for k in keys if isinstance(data, dict) and k in data}
            pending = self._suspension_pending
            try:
                yield data
            except Exception:
                self._suspension_pending = pending
                if isinstance(data, dict):
                    for k in keys:
                        data.pop(k, None)
                    data.update(before)
                raise

    def configure(self, value):
        config = normalize(value)
        with self.gate:
            with self._watch_update(CONFIG, SUSPENDED) as data:
                if hasattr(self.store, '_data') and isinstance(data, dict):
                    # Commit the new configuration and its resume flag together.
                    data[SUSPENDED] = False
                    self._suspension_pending = False
                    self._save_watch_value(CONFIG, config)
                    self._resumed()
                else:
                    self._save_watch_value(CONFIG, config)
                    self._resume_locked()
                self.config = config
        self.wake.set()
        self.emit()
        return self.snapshot()

    def suspend(self, message='已手动暂停监控；恢复监控后继续检查'):
        with self.gate:
            self.suspended = True
            self.generation += 1
            self.message = message
            try:
                self._save_suspension(True)
                self._suspension_pending = False
            except OSError as exc:
                self._suspension_pending = True
                logging.getLogger(__name__).warning('监控暂停状态尚未保存，将重试写入（%s）', type(exc).__name__)
        self.wake.set()
        self.emit()

    def _retry_suspension(self):
        # Called under the same gate as resume/configure. The watch loop can
        # retry the flag even when scanning is disabled. Never replay a command.
        if not self._suspension_pending:
            return
        try:
            self.store.set(SUSPENDED, self.suspended)
        except OSError:
            return
        self._suspension_pending = False
        if not self.closed.is_set():
            self.emit()

    def _save_suspension(self, value):
        # On Windows even a short-lived reader can block the atomic rename.
        # Only repeat this idempotent flag write, never the engine command.
        delays = (0.01, 0.03, 0.06)
        for attempt in range(len(delays) + 1):
            try:
                self.store.set(SUSPENDED, value)
                return
            except PermissionError as exc:
                if getattr(exc, 'winerror', None) not in (5, 32, 33) or attempt == len(delays):
                    raise
                time.sleep(delays[attempt])

    def _resume_locked(self):
        try:
            self._save_suspension(False)
            self._suspension_pending = False
        except PermissionError as exc:
            if getattr(exc, 'winerror', None) not in (5, 32, 33):
                raise
            # Retry only the latest flag, including any intervening pause/stop.
            self._suspension_pending = True
            logging.getLogger(__name__).warning('监控恢复状态尚未保存，将重试写入（%s）', type(exc).__name__)
        self._resumed()

    def _resumed(self):
        self.suspended = False
        self.generation += 1
        self.next_scan = 0
        self.message = ''

    def resume(self):
        with self.gate, self._watch_update(SUSPENDED):
            self._resume_locked()
        self.wake.set()
        self.emit()
        return self.snapshot()

    @contextmanager
    def internal(self):
        old = getattr(self.local, 'internal', False)
        self.local.internal = True
        try:
            yield
        finally:
            self.local.internal = old

    def _wrap_engine(self):
        for name in ('queue_add', 'queue_remove', 'queue_move', 'start_run', 'resume', 'pause', 'stop'):
            original = getattr(self.engine, name)
            def wrap(method, operation):
                @wraps(method)
                def call(*args, **kwargs):
                    internal = getattr(self.local, 'internal', False)
                    with self.gate:
                        if operation in ('start_run', 'resume') and self.transition and not internal:
                            raise RuntimeError('正在优先切换新开放章节，请稍后操作')
                        if operation.startswith('queue_') and self.transition and not internal and threading.current_thread() is not getattr(self.engine, '_run_worker', None):
                            self.suspend('队列已手动更改，自动切换已取消；确认队列后可恢复监控')
                        if operation in ('pause', 'stop') and not internal and not self.closed.is_set():
                            # Deliver the command before touching storage. A reader
                            # may hold state.json longer than the retry window.
                            generation = self.generation
                            try:
                                return method(*args, **kwargs)
                            finally:
                                if self.generation == generation:
                                    self.suspend()
                        result = method(*args, **kwargs)
                        if operation in ('start_run', 'resume') and not internal:
                            self.resume()
                        return result
                return call
            setattr(self.engine, name, wrap(original, name))

    def valid(self, generation):
        return (not self.closed.is_set() and self.config['enabled'] and not self.suspended
                and not getattr(self.engine, '_fusion_catalog_only', False)
                and self.generation == generation and bool(self.engine.logged_in))

    def selected(self, config):
        blocked = set(self.blacklist())
        return [c for c in config['courses'] if c['course_id'] + ':' + c['clazz_id'] not in blocked]

    def _remember(self, course, chapter_id, available=True):
        """An accepted opening stays accepted, including across close/reopen.

        A server's pending flag can lag execution; a closed catalogue row is
        not evidence of a new task. Keep the existing on-disk boolean format,
        but never turn a claimed chapter back into an undiscovered one.
        """
        key = course_key(course) + ':' + chapter_id
        if self.seen.get(key) is True or self.seen.get(key) is available:
            return
        self._save_watch_value(SEEN, {**self.seen, key: available})
        self.seen[key] = available

    def _queue_covers(self, course, chapter_id):
        """Do not split work already owned by a queued/active course item."""
        for item in self.engine.queue:
            if (course_key(item.course) != course_key(course)
                    or getattr(item, 'mode', 'task') not in ('task', 'both')
                    or getattr(item, '_fusion_pending_removal', False)):
                continue
            if getattr(item, 'status', '') not in ('pending', 'ready', 'loading', 'running', 'paused'):
                continue
            target = str(getattr(item, 'chapter_id', '') or '0')
            if target == chapter_id:
                return True
            if target != '0':
                continue
            chapters = getattr(item, 'chapters', ()) or ()
            # A not-yet-loaded whole-course item will acquire its own tree.
            # Once known, only its actual runnable chapters are covered: a
            # genuinely new/opened chapter still needs discovery/dispatch.
            if not chapters:
                return True
            chapter = next((c for c in chapters if str(c.chapter_id) == chapter_id), None)
            if chapter is not None and str(getattr(chapter, 'status', '')) not in ('close', 'time'):
                state = (getattr(item, 'chapter_state', {}) or {}).get(chapter_id, 'pending')
                if state in ('pending', 'ready', 'loading', 'running'):
                    return True
        return False

    def _prepare_idle_acquisition(self):
        """Release the previous run's stop after its worker is fully gone.

        The original engine normally resets this flag in start_run, but watch
        discovery and queued loaders run before start_run. Recovery/OCR consults
        the same flag, so leaving it set cancels the newly authorized reads.
        Call only under the gate after checking this watch generation; a new
        manual stop still sets the flag and invalidates the generation.
        """
        if not getattr(self.engine, '_stop_requested', False):
            return
        worker = getattr(self.engine, '_run_worker', None)
        if self.engine.is_running or (worker is not None and worker.is_alive()):
            return
        self.engine._stop_requested = False
        # Loading may fail or find no runnable tasks, in which case upstream
        # start_run raises without emitting any state. Publish the real idle
        # snapshot now instead of leaving clients on the previous stopping one.
        self.engine.emit({'type': 'run.state', 'payload': self.engine.snapshot()['run']})

    def tick(self):
        # The background loop and a requested immediate scan may overlap.
        # Queue admission and persisted claims must have a single owner.
        if not self.scan_gate.acquire(blocking=False):
            return
        try:
            self._tick()
        finally:
            self.scan_gate.release()

    def _retry_progress(self):
        # Even when course scanning is disabled, the account has one watch
        # loop. A storage lock at run end may leave no further engine events.
        retry = getattr(self.engine, '_fusion_retry_progress', None)
        if retry is not None:
            return retry()

    def _tick(self):
        self._retry_progress()
        with self.gate:
            if self.closed.is_set():
                return
            self._retry_suspension()
            if not self.config['enabled'] or self.suspended or getattr(self.engine, '_fusion_catalog_only', False):
                return
            if not self.engine.logged_in:
                self.status = 'waiting_login'
                return
            if self.clock() < self.next_scan:
                return
            generation, config = self.generation, copy.deepcopy(self.config)
            self._prepare_idle_acquisition()
            self.status, self.message = 'scanning', ''
        self.emit()
        try:
            for selected in self.selected(config):
                if not self.valid(generation):
                    return
                course = self.engine.find_course(selected['course_id'], selected['clazz_id'])
                if course is None:
                    self.message = '部分所选课程暂不可用，保留选择并在下次检查'
                    continue
                observations = self.reader(self.engine, course, lambda: not self.valid(generation))
                new_chapters = []
                for row in observations:
                    if not self.valid(generation):
                        return
                    cid = str(row.get('chapter_id', ''))
                    if not re.fullmatch(r'[0-9]{1,32}', cid) or type(row.get('available')) is not bool:
                        continue
                    with self.gate:
                        if not self.valid(generation):
                            return
                        key = course_key(course) + ':' + cid
                        if row['available'] and row.get('pending') is True and self.seen.get(key) is not True:
                            if course_key(course) in set(self.blacklist()):
                                continue
                            if not self._queue_covers(course, cid):
                                if cid not in new_chapters:
                                    new_chapters.append(cid)
                                continue
                        self._remember(course, cid, row['available'])
                if new_chapters:
                    if self.dispatch(course, new_chapters, generation):
                        self.status = 'waiting'
                    # A course's newly opened chapters enter one batch; do not
                    # immediately interrupt that batch for the next course.
                    return
            self.status = 'waiting'
        except ScanCancelled:
            pass
        except MonitorBlocked as error:
            self.suspend(str(error))
        except Exception:
            if self.valid(generation):
                self.status = 'error'
                self.message = '本轮检查未完成；不会把读取异常当作章节开放，将按间隔重试'
        finally:
            with self.gate:
                self.last_scan = self.clock()
                if generation == self.generation:
                    self.next_scan = self.last_scan + config['interval_seconds']
            self.emit()

    def dispatch(self, course, chapter_ids, generation):
        with self.gate:
            if not self.valid(generation):
                return False
            pending = []
            for cid in dict.fromkeys(chapter_ids):
                if self._queue_covers(course, cid):
                    self._remember(course, cid)
                elif self.seen.get(course_key(course) + ':' + cid) is not True:
                    pending.append(cid)
            if not pending:
                return True
            chapter_ids = pending
            self.transition, self.status = True, 'switching'
        self.emit()
        try:
            # Never hold the gate while joining: the exiting worker emits queue
            # changes and blacklist cleanup can need the same short-lived gate.
            with self.internal():
                stopped = self.engine.stop_and_wait(timeout=10.0)
            if not stopped:
                self.suspend('当前任务尚未安全停止，未启动第二个任务；请确认状态后恢复监控')
                return False
            with self.gate, self.internal():
                if not self.valid(generation) or course_key(course) in set(self.blacklist()):
                    return False
                self._prepare_idle_acquisition()
                items = []
                for cid in dict.fromkeys(chapter_ids):
                    item = next((q for q in self.engine.queue if course_key(q.course) == course_key(course)
                                 and str(q.chapter_id) == cid and getattr(q, 'mode', 'task') in ('task', 'both')), None)
                    if item is None:
                        item = self.engine.queue_add(course, chapter_id=cid, mode='task')
                    else:
                        # A previously completed chapter can acquire new tasks.
                        # Reload the targeted item before trusting its old rows.
                        previous_status = item.status
                        item.status = 'loading'
                        try:
                            self.engine.request_load(item, force=True)
                        except Exception:
                            item.status = previous_status
                            raise
                    items.append(item)
                    # Admission, not successful execution, is the idempotency
                    # boundary. A slow/failed loader, manual removal or process
                    # restart must not manufacture another automatic task.
                    self._remember(course, cid)
                # Exact-chapter items are deliberately separate from the saved
                # whole-course item; original runner resumes its saved progress.
                for item in reversed(items):
                    index = self.engine.queue.index(item)
                    if index:
                        self.engine.queue_move(index, -index)
                self.status = 'loading'
            self.emit()
            deadline = time.monotonic() + 90
            while any(q.status == 'loading' for q in self.engine.queue):
                if not self.valid(generation):
                    return False
                if time.monotonic() >= deadline:
                    self.suspend('章节加载尚未完成，队列和原进度已保留；请确认后恢复监控')
                    return False
                self.closed.wait(0.2)
            with self.gate, self.internal():
                if not self.valid(generation) or course_key(course) in set(self.blacklist()):
                    return False
                if any(item not in self.engine.queue for item in items):
                    self.suspend('优先章节已移出队列，自动启动已取消')
                    return False
                from integration_controls import run_options
                options = run_options(self.store)
                # Resuming interrupted work must never clear saved progress.
                options['ignore_progress'] = False
                self.engine.start_run(options)
                self.message = '已优先执行开放章节，结束后继续原队列'
            return True
        finally:
            with self.gate:
                self.transition = False

    def start(self):
        if self.thread is not None:
            return
        def loop():
            while not self.closed.is_set():
                self.wake.clear()
                self.tick()
                self.wake.wait(1)
        self.thread = threading.Thread(target=loop, name='course-opening-watch', daemon=True)
        self.thread.start()

    def _saved_on_disk(self):
        # Check the local account file, never reload it over newer memory.
        # Anonymous test stores do not necessarily have a backing file.
        path = getattr(self.store, 'path', None)
        if path is None:
            return True
        keys = {CONFIG, SEEN, SUSPENDED, 'integration.queue',
                'integration.pending_queue_removals', 'integration.media_progress'}
        keys.update(k for k in self.store.keys() if k.startswith('task.progress.'))
        expected = {k: self.store.get(k) for k in keys if self.store.contains(k)}
        if not expected and not path.exists():
            return True
        disk = json.loads(path.read_bytes())
        # Queue identifiers can be numeric before the JSON round trip.
        return (isinstance(disk, dict) and
                {k: disk[k] for k in keys if k in disk} == json.loads(json.dumps(expected, allow_nan=False)))

    def flush_pending(self, *, timeout=5.0):
        """Drain accepted writes without reissuing commands or running a scan."""
        deadline = time.monotonic() + timeout
        delay = 0.05
        while True:
            try:
                with self.gate:
                    self._retry_suspension()
                    pending = self._suspension_pending
                if self._retry_progress() is not False and not pending and self._saved_on_disk():
                    return True
            except (OSError, ValueError, TypeError):
                # A transient reader can also block verification itself.
                pass
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                logging.getLogger(__name__).error('退出时未能确认队列、进度或监控状态已保存')
                return False
            time.sleep(min(delay, remaining))
            delay = min(delay * 2, 0.25)

    def close(self, *, flush=True):
        self.closed.set()
        self.wake.set()
        if self.thread and self.thread is not threading.current_thread():
            self.thread.join(timeout=25)
        if self.thread and self.thread.is_alive():
            return False
        # The integrated host also has a worker to join before the final save.
        return self.flush_pending() if flush else True

    def install_routes(self, application, *, token, host, port):
        from starlette.requests import Request
        from starlette.responses import JSONResponse
        canonical = f'http://{host}:{port}'
        async def handle(request: Request):
            headers = request.headers
            tokens = headers.getlist('x-token')
            if not (len(tokens) == 1 and hmac.compare_digest(tokens[0].encode(), token.encode())
                    and headers.getlist('host') == [f'{host}:{port}']
                    and headers.getlist('origin') in ([], [canonical])):
                return JSONResponse({'error': 'local_auth_failed'}, status_code=403)
            try:
                if request.method == 'PUT':
                    body = await request.body()
                    if len(body) > 32768:
                        raise ValueError('监控配置过大')
                    result = self.configure(json.loads(body))
                elif request.method == 'POST':
                    result = self.resume()
                else:
                    result = self.snapshot()
                return JSONResponse(result, headers={'Cache-Control': 'no-store'})
            except (ValueError, TypeError, UnicodeError):
                return JSONResponse({'error': 'course_watch_config_invalid'}, status_code=400)
            except OSError:
                return JSONResponse({'error': 'course_watch_save_failed',
                    'detail': '监控设置未保存，已保留原设置。请检查可用空间和文件占用。'}, status_code=503)
        for path, methods in (('/api/integration/course-watch', ['GET', 'PUT']), ('/api/integration/course-watch/resume', ['POST'])):
            application.add_api_route(path, handle, methods=methods, include_in_schema=False)
            application.router.routes.insert(0, application.router.routes.pop())


def install(engine, store, *, blacklist=lambda: ()):
    watcher = CourseWatch(engine, store, blacklist=blacklist)
    engine._fusion_course_watch = watcher
    return watcher
