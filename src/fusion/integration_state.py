"""Per-account queue persistence and observations around the original engine.

This adapter does not log in, start a runner, or probe a version. An already
started runner can read back legacy quiz completion before skipping old work.
Saved summaries contain completion evidence but no executable task payloads.
Confirmed chapters can be excluded before fetching; the original engine still
fetches payloads for chapters that need work when the user starts a run.
"""
from dataclasses import fields, is_dataclass, replace
from copy import copy
from functools import wraps
import importlib
import hashlib
import json
import logging
import math
import re
import threading
import time
from media_progress import MediaCheckpoint, accepted_report

QUEUE_KEY = 'integration.queue'
_INTERRUPTED = '执行意外中断，请检查运行日志后重试'
QUEUE_SCHEMA = 1
MAX_QUEUE_BYTES = 2 * 1024 * 1024
MAX_QUEUE_ITEMS = 1000
MAX_ROWS = 50000
_QUIZ = frozenset(('work', 'workid', 'quiz', 'homework'))
_VERIFIED_TASKS = _QUIZ | frozenset(('discussion', 'survey', 'image', 'attachment'))
_RESOURCES = frozenset(('image_resource', 'attachment_resource'))
_INCOMPLETE = frozenset(('running', 'failed', 'partial', 'stopped', 'cancelled',
                         'waiting_face', 'face_required', 'unsupported', 'course_ended', 'unverified', 'manual'))
_STATES = frozenset(('pending', 'ready', 'loading', 'running', 'done', 'ok',
                     'server_done', 'skipped', 'failed', 'partial', 'stopped',
                     'cancelled', 'waiting_face', 'face_required', 'unsupported',
                     'course_ended', 'local_done', 'unverified', 'manual', 'resource'))
_PRIVATE = frozenset(('password', 'passwd', 'cookies', 'cookie', 'authorization',
                      'api_key', 'apikey', 'access_token', 'refresh_token', 'token',
                      'secret', 'headers', 'dtoken'))
_LOCAL = threading.local()


def _number(value, default=None):
    if type(value) in (int, float) and math.isfinite(value):
        return value
    return default


def _count(value):
    value = _number(value)
    return max(0, int(value)) if value is not None else 0


def _text(value, limit=2000):
    return str(value)[:limit] if isinstance(value, (str, int, float)) else ''


def _plain(value, depth=0):
    if depth > 12:
        raise ValueError('queue_nested_too_deep')
    if value is None or isinstance(value, (bool, str)):
        if isinstance(value, str) and len(value) > 65536:
            raise ValueError('queue_string_too_large')
        return value
    if type(value) in (int, float):
        if not math.isfinite(value):
            raise ValueError('queue_nonfinite_number')
        return value
    if is_dataclass(value) and not isinstance(value, type):
        return _plain({f.name: getattr(value, f.name) for f in fields(value)}, depth + 1)
    if isinstance(value, dict):
        if len(value) > MAX_ROWS:
            raise ValueError('queue_too_many_fields')
        return {str(k): _plain(v, depth + 1) for k, v in value.items()
                if isinstance(k, (str, int)) and str(k).lower() not in _PRIVATE}
    if isinstance(value, (tuple, list)):
        if len(value) > MAX_ROWS:
            raise ValueError('queue_too_many_rows')
        return [_plain(v, depth + 1) for v in value]
    raise ValueError('queue_non_json_value')


def _state(value, restored=False):
    value = value if isinstance(value, str) and value in _STATES else 'pending'
    return 'ready' if restored and value in ('running', 'loading') else value


def _mode(value):
    return value if value in ('task', 'homework', 'both') else 'task'


def _item_key(item):
    course = item.course
    return (_text(course.course_id), _text(course.clazz_id), _text(item.chapter_id or '0'),
            _mode(getattr(item, 'mode', 'task')))


def _chapter_scan_key(chapter):
    # Completion counters can lag behind a successful run. A changed task count
    # or chapter title, however, requires reading the chapter again.
    return [_count(getattr(chapter, 'jobcount', 0)), _text(getattr(chapter, 'name', ''))]


def _task_identity(task):
    extra = getattr(task, 'extra', {}) or {}
    prop = extra.get('property') or {}
    # Persist a non-secret identity, not executable payloads. An array position
    # or a repeated title cannot prove that a reloaded quiz is the same task.
    ids = {prefix + key: _text(source.get(key), 512) for prefix, source, keys in (
        ('extra.', extra, ('job_id', 'work_id', 'workid', 'objectid', 'id')),
        ('property.', prop, ('objectid', 'workid', 'id', '_jobid', 'jobid')))
        for key in keys if isinstance(source, dict) and source.get(key) not in (None, '')}
    if not ids:
        return ''
    value = [_text(getattr(task, 'chapter_id', '')), _text(getattr(task, 'task_type', '')), ids]
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=False).encode('utf-8')).hexdigest()


def _card_passed(kind, flags, finished):
    # An outstanding media job can carry a stale isPassed flag. The parser
    # still schedules it. A new execution receipt is handled separately.
    if kind in ('audio', 'video') and flags.get('is_job') is True and finished is False:
        return False
    return flags.get('isPassed') is True


def _task_row(task, index=None):
    extra = getattr(task, 'extra', {}) or {}
    passed = _card_passed(getattr(task, 'task_type', ''), extra, getattr(task, 'finished', None))
    finished = getattr(task, 'finished', False) is True or passed
    if getattr(task, 'task_type', '') in _VERIFIED_TASKS and extra.get('is_job') is False and not passed:
        finished = False  # Optional parser defaults mean skip, not confirmed completion.
    if getattr(task, 'task_type', '') in _RESOURCES:
        finished = False
    return {'chapter_id': _text(getattr(task, 'chapter_id', '')),
            'name': _text(getattr(task, 'name', '')),
            'task_type': _text(getattr(task, 'task_type', '')),
            # The original parser numbers each card separately. Task events
            # use positions in the combined chapter list instead.
            'index': _count(getattr(task, 'index', 0) if index is None else index),
            'task_id': _task_identity(task),
            'finished': finished,
            'server_done': bool(getattr(task, 'server_done', False) is True or passed or
                                finished and extra.get('is_job') is not False),
            'local_done': getattr(task, 'local_done', False) is True,
            'completion_verified': extra.get('completion_verified') is True or
                                   getattr(task, 'completion_verified', False) is True}


def _row_complete(row, status=None, *, fresh=False):
    if row.get('task_type', row.get('type')) in _RESOURCES:
        return True  # Neutral for chapter readiness; excluded from task progress below.
    # A more recent unsuccessful task event overrides older catalogue/cache flags.
    if status in _INCOMPLETE:
        return False
    quiz = row.get('task_type', row.get('type')) in _VERIFIED_TASKS
    if status == 'server_done' or status == 'ok' and (fresh or not quiz):
        return True
    if (any(row.get(k) is True for k in ('finished', 'server_done', 'completion_verified'))
            or _card_passed(row.get('task_type', row.get('type')), row, row.get('finished'))):
        return True
    # Old quiz done/skipped/ok strings predate submission readback. Video and
    # other non-quiz local completion remain valid; this does not clear history.
    return not quiz and (row.get('done') is True or row.get('local_done') is True or
                         status in ('done', 'skipped', 'local_done'))


def _homework_row(task, index):
    row = _task_row(task)
    row.update(chapter_id='homework', task_type='homework', index=index)
    return row


def _construct(cls, values):
    if not isinstance(values, dict) or not is_dataclass(cls):
        raise ValueError('queue_model_invalid')
    allowed = {f.name for f in fields(cls) if f.init}
    return cls(**{k: v for k, v in values.items() if k in allowed})


def _summary_rows(rows):
    if not isinstance(rows, list) or len(rows) > MAX_ROWS:
        raise ValueError('queue_task_summaries_invalid')
    result = []
    for index, row in enumerate(rows):
        if not isinstance(row, dict) or type(row.get('index', 0)) is not int:
            raise ValueError('queue_task_summary_invalid')
        passed = _card_passed(row.get('task_type', row.get('type')), row, row.get('finished'))
        result.append({'chapter_id': _text(row.get('chapter_id', '')),
                       'name': _text(row.get('name', '')),
                       'task_type': _text(row.get('task_type', '')),
                       'index': index,
                       'task_id': _text(row.get('task_id', ''), 64),
                       'finished': row.get('finished') is True or passed,
                       'server_done': row.get('server_done') is True or passed,
                       'local_done': row.get('local_done') is True,
                       'completion_verified': row.get('completion_verified') is True})
    return result


class IntegrationState:
    def __init__(self, engine, store, *, model_types=None, video_module=None,
                 requests_module=None, instrument_video=True, preferences_path=None):
        self.engine, self.store = engine, store
        self.preferences_path = preferences_path
        self.lock = threading.RLock()
        self.revision = 0
        self.persistence_error = ''
        self._queue_write_blocked = False
        self._queue_save_failed = False
        self.restored_count = 0
        self._restoring = False
        self._needs_load = []
        self._task_states = {}
        self._fresh_task_states = set()
        self._summaries = {}
        self._runner_observation = None
        self._homework_loads = set()
        self._scan_context = threading.local()
        self._media_checkpoint = None
        self._video = {'active': False, 'queue_index': -1, 'chapter_id': '',
                       'task_index': -1, 'name': '', 'current_seconds': None,
                       'furthest_seconds': None, 'duration_seconds': None, 'percent': None, 'source': None,
                       'updated_at': None, 'beisu': None, 'auto_enabled': None, 'completed': False,
                       'decision': 'unknown', 'decision_reason': 'not_started', 'policy_source': None}
        if model_types is None:
            models = importlib.import_module('core.models')
            queue_models = importlib.import_module('engine.models')
            taskpoint = importlib.import_module('core.taskpoint')
            model_types = {'Course': models.Course, 'TaskPoint': models.TaskPoint,
                           'QueueItem': queue_models.QueueItem, 'Chapter': taskpoint.Chapter}
        self.model_types = model_types
        self._original_emit = getattr(engine, '_emit_fn', lambda event: None)

        def emit(event):
            try:
                event = self.observe(event)
            except Exception as exc:
                self.persistence_error = type(exc).__name__
            return self._original_emit(event)
        engine._emit_fn = emit
        # Both engine snapshots and queue.item / queue.changed use this projection.
        original_payload = getattr(engine, 'item_payload', None)
        if callable(original_payload):
            @wraps(original_payload)
            def item_payload(item):
                payload = original_payload(item)
                if getattr(item, 'mode', 'task') in ('homework', 'both'):
                    payload['homework_state'] = self._homework_state(item)
                    if item.mode == 'homework' and payload['homework_state'] == 'stopped':
                        payload.update(status='stopped', error='')
                return payload
            engine.item_payload = item_payload
        engine._fusion_retry_progress = self._retry_progress
        self._wrap_make_runner()
        self._wrap_chapter_cache()
        self._wrap_chapter_scan()
        if callable(getattr(engine, '_run_one', None)) and callable(getattr(engine, '_make_runner', None)):
            from course_metadata import install_execution_guard
            install_execution_guard(engine)
        self._wrap_login()
        if instrument_video:
            self._install_video(video_module or importlib.import_module('core.video'),
                                requests_module or importlib.import_module('requests'))
        self.restore_queue()
        self._wrap_retry_items()

    def playback(self):
        from contextlib import nullcontext
        from integration_controls import playback_revision
        with getattr(self.store, '_lock', nullcontext()):
            value = self.store.get('config.beisu')
            configured = value is not None
            revision = playback_revision(self.store)
        value = value if _number(value) is not None and 1 <= value <= 1000 else 1
        return {'beisu': value, 'applies': 'next_video', 'configured': configured, 'revision': revision}

    def set_playback(self, value, *, expected_revision=None, initialize=False):
        if _number(value) is None or not 1 <= value <= 1000:
            raise ValueError('playback_invalid')
        from integration_controls import save_run_options
        revision = save_run_options(self.store, value, expected_revision=expected_revision, initialize=initialize)
        self._changed()
        return {'beisu': value, 'applies': 'next_video', 'configured': True, 'revision': revision}

    def _retry_progress(self):
        # KeyValueStore atomically writes the entire account on each set().
        # Rebuild the queue under its usual lock, never replay an older value
        # or re-enter a task. This also flushes media, task and chapter writes.
        with self.lock:
            if self._queue_write_blocked:
                self.save_queue()
            return not (self._queue_write_blocked or self._queue_save_failed)

    def _guard_task_progress(self, runner):
        save = getattr(runner, '_save_progress', None)
        if not callable(save) or getattr(runner, 'store', None) is not self.store:
            return

        @wraps(save)
        def save_progress(progress):
            try:
                return save(progress)
            except PermissionError as exc:
                # Only the Windows rename failure *after* the native store
                # accepted this update may be deferred. Preserve other errors.
                if (getattr(exc, 'winerror', None) not in (5, 32, 33)
                        or self.store.get(runner.state_key) != progress):
                    raise
                with self.lock:
                    self.persistence_error = type(exc).__name__
                    self._queue_write_blocked = True

        runner._save_progress = save_progress

    def _wrap_make_runner(self):
        original = getattr(self.engine, '_make_runner', None)
        if not callable(original):
            return
        @wraps(original)
        def make_runner(*args, **kwargs):
            adjusted = []
            points = kwargs.get('points', args[2] if len(args) > 2 else None)
            item = kwargs.get('item', args[0] if args else None)
            executors = kwargs.get('executors', args[4] if len(args) > 4 else {})
            if points and item is not None:
                self._inherit_completion(item, getattr(points[0], 'chapter_id', ''), points)
            if self._force_optional_quizzes() and points:
                prepared = []
                for task in points:
                    extra = getattr(task, 'extra', {}) or {}
                    if (getattr(task, 'task_type', '') in _QUIZ and extra.get('is_job') is False
                            and not extra.get('isPassed') and extra.get('completion_verified') is not True
                            and not getattr(task, 'server_done', False) and getattr(task, 'finished', False)):
                        current = copy(task)
                        current.finished = False
                        adjusted.append((task, current))
                        prepared.append(current)
                    else:
                        prepared.append(task)
                if adjusted:
                    if 'points' in kwargs:
                        kwargs = dict(kwargs, points=prepared)
                    else:
                        args = (*args[:2], prepared, *args[3:])
            runner = original(*args, **kwargs)
            self._guard_task_progress(runner)
            if points:
                original_run = runner.run
                @wraps(original_run)
                def run(*run_args, **run_kwargs):
                    try:
                        self._verify_legacy_completion(item, points, runner, executors)
                        for source, prepared in adjusted:
                            if (getattr(source, 'extra', {}) or {}).get('completion_verified') is True:
                                prepared.extra = dict(getattr(prepared, 'extra', {}) or {}, completion_verified=True)
                                prepared.finished = True
                        return original_run(*run_args, **run_kwargs)
                    finally:
                        # Only confirmed completion travels back to the cache
                        # source. Parser flags and video objects stay unchanged.
                        for source, prepared in adjusted:
                            if (getattr(prepared, 'extra', {}) or {}).get('completion_verified') is True:
                                source.extra = dict(getattr(source, 'extra', {}) or {}, completion_verified=True)
                        # Completion can arrive after the initial chapter cache
                        # write. Save it before a reload or a new runner replaces
                        # these executable task objects.
                        try:
                            self._cache_runner_completion(item, points)
                        except Exception as exc:
                            self.persistence_error = type(exc).__name__
                runner.run = run
            runner._integration_state_adapter = self
            if isinstance(getattr(runner, 'context', None), dict) and getattr(item, 'course', None):
                runner.context['course_name'] = _text(getattr(item.course, 'name', ''), 500)
            index = kwargs.get('index', args[1] if len(args) > 1 else None)
            state_key = kwargs.get('state_key', args[3] if len(args) > 3 else '')
            homework = (_mode(getattr(item, 'mode', 'task')) == 'homework'
                        or isinstance(state_key, str) and state_key.endswith('|homework'))
            self._runner_observation = (runner, item, index, homework, points)
            return runner
        self.engine._make_runner = make_runner

    def _verify_legacy_completion(self, item, points, runner, executors):
        # Old optional quizzes are skipped by the original scheduler before an
        # executor runs. Preserving evidence is insufficient when old releases
        # never stored it: perform a read-only platform check before that skip.
        if item is None or not isinstance(executors, dict):
            return
        key = _item_key(item)
        for index, task in enumerate(points):
            extra = getattr(task, 'extra', {}) or {}
            cid = _text(getattr(task, 'chapter_id', ''))
            if (getattr(task, 'task_type', '') not in _QUIZ or extra.get('is_job') is not False
                    or extra.get('completion_verified') is True or extra.get('isPassed')
                    or not getattr(task, 'finished', False)
                    or self._task_states.get(key, {}).get(cid + ':' + str(index)) in _INCOMPLETE):
                continue
            history = self.store.get('task.progress.' + '.'.join((*key[:2], cid)), {})
            previous = history.get(str(index), {}) if isinstance(history, dict) else {}
            if (not isinstance(previous, dict) or previous.get('state') != 'done'
                    or previous.get('name') != getattr(task, 'name', '')):
                continue
            executor = executors.get(task.task_type)
            if not callable(getattr(executor, '_load_work_page', None)):
                continue
            if callable(getattr(runner, 'wait_if_paused', None)) and not runner.wait_if_paused():
                break
            from answer_confirmation import verify_existing
            if verify_existing(executor, task, runner):
                # Save before the original runner emits its "skipped" event.
                try:
                    self._cache_runner_completion(item, points)
                except Exception as exc:
                    self.persistence_error = type(exc).__name__
                logging.getLogger(__name__).info('旧测验已只读核对平台完成状态：%s', task.name)
            else:
                logging.getLogger(__name__).info('旧测验尚未取得平台完成确认，保留待确认：%s', task.name)

    def _force_optional_quizzes(self):
        policy = self.store.get('config.fusion_answer_policy', {}) or {}
        settings = policy.get('settings') if isinstance(policy, dict) else None
        return isinstance(settings, dict) and bool(settings.get('work-when-no-job'))

    def _retry_chapters(self, item):
        if _mode(getattr(item, 'mode', 'task')) == 'homework':
            return {}
        key = _item_key(item)
        with self.lock:
            states = dict(self._task_states.get(key, {}))
            fresh_states = set(self._fresh_task_states)
            summary = self._summaries.get(key, {})
            groups = dict(summary.get('chapter_points', {}))
            loaded = set(groups)
            for row in summary.get('tasks', []):
                cid = row.get('chapter_id', '')
                if cid and cid not in loaded:
                    groups.setdefault(cid, []).append(row)
        reasons = {}
        for task_key, status in states.items():
            if status in ('partial', 'failed', 'manual'):
                cid = task_key.rsplit(':', 1)[0]
                if cid != 'homework':
                    reasons[cid] = 'failed' if status == 'failed' else reasons.get(cid, status)
        if self._force_optional_quizzes():
            for cid, points in (getattr(item, 'chapter_points', {}) or {}).items():
                rows = []
                for i, task in enumerate(points):
                    row = _task_row(task, i)
                    # The original parser marks optional quizzes finished before
                    # execution. Only explicit platform/confirmation evidence can
                    # exclude these from a user-requested forced quiz run.
                    if (row['task_type'] in _QUIZ and
                            (getattr(task, 'extra', {}) or {}).get('is_job') is False):
                        row['finished'] = False
                    rows.append(row)
                groups[str(cid)] = rows
            cache = self.store.get('engine.chapter_cache.' + key[0] + '.' + key[1], {})
            if isinstance(cache, dict):
                for cid, rows in cache.items():
                    if cid not in groups and isinstance(rows, list):
                        groups[str(cid)] = rows
            for cid, rows in groups.items():
                for i, row in enumerate(rows):
                    if not isinstance(row, dict) or row.get('task_type', row.get('type')) not in _QUIZ:
                        continue
                    task_key = str(cid) + ':' + str(row.get('index', i))
                    if (row.get('completion_verified') is False and not
                            _row_complete(row, states.get(task_key), fresh=(key, task_key) in fresh_states)):
                        reasons.setdefault(str(cid), 'pending')
        return reasons

    def _wrap_retry_items(self):
        for item in self.engine.queue:
            original = getattr(item, 'todo_chapters', None)
            if not callable(original) or getattr(original, '_integration_retry', False):
                continue
            @wraps(original)
            def todo_chapters(*args, _item=item, _original=original, **kwargs):
                normal = _original(*args, **kwargs)
                retry = self._retry_chapters(_item)
                wanted = {_text(getattr(chapter, 'chapter_id', '')) for chapter in normal} | set(retry)
                candidates = [chapter for chapter in _item.chapters if _text(getattr(chapter, 'chapter_id', '')) in wanted]
                if (not getattr(_item, 'lazy', False) or _mode(_item.mode) == 'homework' or
                        getattr(self._scan_context, 'ignore_progress', self.store.get('config.ignore_progress', False))):
                    return candidates
                skipped = self._completed_scan_chapters(_item, candidates) - set(retry)
                if skipped and getattr(self._scan_context, 'report', False):
                    logging.getLogger(__name__).info('启动扫描：跳过 %d 个已确认完成小节，保留 %d 个小节检查',
                                                     len(skipped), len(candidates) - len(skipped))
                    self._scan_context.report = False
                return [chapter for chapter in candidates if _text(chapter.chapter_id) not in skipped]
            todo_chapters._integration_retry = True
            item.todo_chapters = todo_chapters

    def _completed_scan_chapters(self, item, chapters):
        key = _item_key(item)
        with self.lock:
            summary = self._summaries.get(key, {})
            scans = dict(summary.get('chapter_scan', {}))
            groups = dict(summary.get('chapter_points', {}))
            states = dict(self._task_states.get(key, {}))
        groups.update({str(cid): [_task_row(task, i) for i, task in enumerate(points)]
                       for cid, points in (getattr(item, 'chapter_points', {}) or {}).items()})
        completed = set()
        for chapter in chapters:
            cid = _text(chapter.chapter_id)
            rows = groups.get(cid, [])
            if ((getattr(item, 'chapter_state', {}) or {}).get(cid) != 'done' or not rows or
                    scans.get(cid) != _chapter_scan_key(chapter) or
                    any(status in _INCOMPLETE for task_key, status in states.items() if task_key.startswith(cid + ':'))):
                continue
            # Pure resources occupy row positions but cannot cover a missing catalogue job.
            jobs = sum(row.get('task_type', row.get('type')) not in _RESOURCES for row in rows)
            if jobs < _count(chapter.jobcount):
                continue
            # Legacy quiz 'finished' flags may only mean that the parser skipped
            # an optional card. Require actual platform/submission confirmation.
            if all(_row_complete(row, states.get(cid + ':' + str(i))) and
                   (row.get('task_type') not in _VERIFIED_TASKS or row.get('server_done') or
                    row.get('completion_verified') is True or states.get(cid + ':' + str(i)) == 'server_done')
                   for i, row in enumerate(rows)):
                completed.add(cid)
        return completed

    def _wrap_chapter_scan(self):
        start = getattr(self.engine, 'start_run', None)
        if callable(start):
            @wraps(start)
            def start_run(args=None):
                previous = vars(self._scan_context).copy()
                self._scan_context.ignore_progress = bool((args or {}).get('ignore_progress'))
                try:
                    return start(args)
                finally:
                    vars(self._scan_context).clear()
                    vars(self._scan_context).update(previous)
            self.engine.start_run = start_run
        original = getattr(self.engine, '_run_lazy', None)
        if callable(original):
            @wraps(original)
            def run_lazy(item, index, executors, context, ignore_progress):
                # Use this run's argument, not a setting the user may change
                # while it is running. Course-watch resumes explicitly pass False.
                previous = vars(self._scan_context).copy()
                self._scan_context.ignore_progress = bool(ignore_progress)
                self._scan_context.report = True
                try:
                    return original(item, index, executors, context, ignore_progress)
                finally:
                    vars(self._scan_context).clear()
                    vars(self._scan_context).update(previous)
            self.engine._run_lazy = run_lazy
        reload = getattr(self.engine, 'request_load', None)
        if callable(reload):
            @wraps(reload)
            def request_load(item, *, force=False):
                if force:
                    with self.lock:
                        self._summaries.setdefault(_item_key(item), {})['chapter_scan'] = {}
                    self.save_queue()
                return reload(item, force=True) if force else reload(item)
            self.engine.request_load = request_load

    def _reconcile_completion(self, item):
        # A retry supersedes our synthetic worker-exit diagnostic only.
        if item.status in ('running', 'done') and getattr(item, 'error', '') == _INTERRUPTED:
            item.error = ''
        retry = self._retry_chapters(item)
        chapter_states = getattr(item, 'chapter_state', {}) or {}
        for cid, status in retry.items():
            if chapter_states.get(cid) == 'done':
                chapter_states[cid] = status
        with self.lock:
            states = dict(self._task_states.get(_item_key(item), {}))
        negative = any(status in ('partial', 'failed', 'manual') for status in states.values())
        if item.status == 'done' and (negative or retry):
            item.status = 'partial' if negative else 'ready'

    def _wrap_login(self):
        for name in ('login', 'restore'):
            original = getattr(self.engine, name, None)
            if not callable(original):
                continue
            def wrapped(*args, _original=original, **kwargs):
                result = _original(*args, **kwargs)
                self._after_login()
                return result
            setattr(self.engine, name, wraps(original)(wrapped))

    def _wrap_chapter_cache(self):
        original = getattr(self.engine, 'cache_chapter_points', None)
        if not callable(original):
            return
        @wraps(original)
        def cache_points(*args, **kwargs):
            item = kwargs.get('item', args[0] if args else None)
            cid = kwargs.get('cid', kwargs.get('chapter_id', args[1] if len(args) > 1 else None))
            points = kwargs.get('points', args[2] if len(args) > 2 else None)
            self._inherit_completion(item, cid, points or [])
            result = original(*args, **kwargs)
            try:
                key = _item_key(item)
                chapter = next((c for c in item.chapters if str(c.chapter_id) == str(cid)), None)
                if chapter is not None:
                    with self.lock:
                        self._summaries.setdefault(key, {}).setdefault('chapter_scan', {})[str(cid)] = _chapter_scan_key(chapter)
                cache_key = 'engine.chapter_cache.' + key[0] + '.' + key[1]
                saved = self.store.get(cache_key, {})
                if not isinstance(saved, dict) or not isinstance(saved.get(str(cid)), list):
                    return result
                cache = dict(saved)
                rows = [dict(row) for row in saved[str(cid)]]
                states = self._task_states.get(key, {})
                for i, task in enumerate(points or []):
                    if i >= len(rows):
                        break
                    row = _task_row(task, i)
                    rows[i]['index'] = i
                    rows[i]['task_id'] = row['task_id']
                    rows[i]['completion_verified'] = row['completion_verified']
                    rows[i]['server_done'] = row['server_done']
                    status = states.get(str(cid) + ':' + str(row['index']))
                    if status:
                        rows[i]['status'] = status
                cache[str(cid)] = rows
                self.store.set(cache_key, cache)
            except Exception as exc:
                self.persistence_error = type(exc).__name__
            return result
        self.engine.cache_chapter_points = cache_points

    def _inherit_completion(self, item, cid, points):
        key = _item_key(item)
        cache = self.store.get('engine.chapter_cache.' + key[0] + '.' + key[1], {})
        rows = self._summaries.get(key, {}).get('chapter_points', {}).get(str(cid), [])
        cached_rows = cache.get(str(cid), []) if isinstance(cache, dict) else []
        rows = (list(rows) if isinstance(rows, list) else []) + (cached_rows if isinstance(cached_rows, list) else [])
        confirmed = {r.get('task_id') for r in rows if isinstance(r, dict)
                     and r.get('completion_verified') is True and r.get('status') not in _INCOMPLETE}
        confirmed.discard('')
        confirmed.discard(None)
        states = self._task_states.get(key, {})
        for index, task in enumerate(points):
            extra = getattr(task, 'extra', {}) or {}
            if states.get(str(cid) + ':' + str(index)) in _INCOMPLETE:
                continue
            if (extra.get('is_job') is True and getattr(task, 'finished', False) is not True
                    and not _card_passed(getattr(task, 'task_type', ''), extra, getattr(task, 'finished', None))):
                continue  # A fresh negative platform task-point result wins.
            if _task_identity(task) in confirmed:
                task.extra = dict(extra, completion_verified=True)

    def _cache_runner_completion(self, item, points):
        if not points or _mode(getattr(item, 'mode', 'task')) == 'homework' or all(getattr(t, 'task_type', '') == 'homework' for t in points):
            return
        cid = _text(getattr(points[0], 'chapter_id', ''))
        if cid and callable(getattr(self.engine, 'cache_chapter_points', None)):
            self.engine.cache_chapter_points(item, cid, points)
        self.save_queue()

    def task_payload(self, index, payload):
        """Enrich the original HTTP projection, which drops task extra fields."""
        if not isinstance(payload, dict) or not 0 <= index < len(self.engine.queue):
            return payload
        with self.lock:
            item = self.engine.queue[index]
            key = _item_key(item)
            if key[3] == 'homework':
                payload['homework_state'] = self._homework_state(item)
                if payload['homework_state'] != 'ready':
                    payload['tasks'] = []
                if payload['homework_state'] == 'stopped':
                    payload['error'] = ''
                elif payload['homework_state'] == 'failed':
                    payload['error'] = _text(getattr(item, 'error', ''))
            cached = self.store.get('engine.chapter_cache.' + key[0] + '.' + key[1], {})
            summaries = self._summaries.get(key, {}).get('chapter_points', {})
            live = getattr(item, 'chapter_points', {}) or {}
            states = self._task_states.get(key, {})
            def enrich(cid, rows, points=None, *, flat=False, chapter_list=False):
                proof = ([_task_row(t, i) for i, t in enumerate(points)] if points is not None else
                         cached.get(cid, summaries.get(cid, [])) if isinstance(cached, dict) else summaries.get(cid, []))
                rows = rows if isinstance(rows, list) else []
                partial = chapter_list and 0 < len(rows) < len(proof)
                if partial:
                    # Points may be refreshed between the native GET and this
                    # overlay. Only repair a conflicting offset for a unique row.
                    def label(r):
                        return (r.get('name'), r.get('type', r.get('task_type')))
                    positions = {}
                    for j, point in enumerate(proof):
                        signature = label(point)
                        positions[signature] = j if all(signature) and signature not in positions else None
                for i, row in enumerate(rows):
                    if not isinstance(row, dict):
                        continue
                    if partial:
                        offset = row.get('index', i)
                        if type(offset) is int and 0 <= offset < len(proof) and label(proof[offset]) == label(row):
                            i = offset
                        else:
                            row.setdefault('index', i)
                            i = positions.get(label(row))
                    if i is not None:
                        row['index'] = i
                    candidate = proof[i] if i is not None and i < len(proof) else {}
                    status_cid = cid
                    if (candidate.get('name') == row.get('name') and
                            candidate.get('task_type', candidate.get('type')) == row.get('type', row.get('task_type'))):
                        row.update(completion_verified=candidate.get('completion_verified') is True,
                                   server_done=candidate.get('server_done') is True)
                        # A flat runner uses global positions but emits the real
                        # chapter ID even when the HTTP row omits it.
                        if flat:
                            status_cid = _text(candidate.get('chapter_id')) or cid
                    status = states.get(status_cid + ':' + str(i)) if i is not None else None
                    if status:
                        row['status'] = status
                    if row.get('task_type', row.get('type')) in _RESOURCES:
                        row.update(status='resource',done=False,finished=False,server_done=False,completion_verified=False)
            for chapter in payload.get('chapters', []):
                if isinstance(chapter, dict):
                    cid = str(chapter.get('id', chapter.get('chapter_id', '')))
                    enrich(cid, chapter.get('tasks'), live.get(cid), chapter_list=item.lazy and key[3] != 'homework')
            if isinstance(payload.get('tasks'), list):
                points = getattr(item, 'tasks', []) or []
                if key[3] == 'homework':
                    enrich('homework', payload['tasks'], points or None)
                elif item.lazy:
                    # /tasks contains every loaded chapter. Only item.tasks
                    # switches to the current chapter when the runner advances.
                    chapters = {}
                    for row in payload['tasks']:
                        if isinstance(row, dict) and (cid := _text(row.get('chapter_id'))):
                            chapters.setdefault(cid, []).append(row)
                    for cid, rows in chapters.items():
                        enrich(cid, rows, live.get(cid), chapter_list=True)
                else:
                    enrich(key[2], payload['tasks'], points or None, flat=True)
        return payload

    def _after_login(self):
        if not bool(getattr(self.engine, 'logged_in', False)) or getattr(self.engine, '_fusion_catalog_only', False):
            return
        pending, self._needs_load = self._needs_load, []
        for item in pending:
            if item not in self.engine.queue:
                continue
            # Loading prepares data; it never invokes start_run or a runner.
            item.status = 'loading'
            if _item_key(item)[3] != 'task':
                self._homework_loads.add(_item_key(item))
            try:
                self.engine.request_load(item)
            except Exception:
                item.status = 'failed'
                self.persistence_error = 'queue_reload_failed'
        self._changed()

    def _encode_item(self, item):
        key = _item_key(item)
        mode = key[3]
        rows = [(_homework_row(t, i) if mode == 'homework' else _task_row(t, i))
                for i, t in enumerate(getattr(item, 'tasks', []))]
        homeworks = [_homework_row(t, i) for i, t in enumerate(getattr(item, 'homeworks', []) or [])]
        points = dict(self._summaries.get(key, {}).get('chapter_points', {}))
        points.update({str(cid): [_task_row(t, i) for i, t in enumerate(tasks)]
                       for cid, tasks in (getattr(item, 'chapter_points', {}) or {}).items()})
        if not rows and key in self._summaries:
            rows = self._summaries[key].get('tasks', [])
        if not points and key in self._summaries:
            points = self._summaries[key].get('chapter_points', {})
        if not homeworks and key in self._summaries:
            homeworks = self._summaries[key].get('homeworks', [])
        scans = self._summaries.get(key, {}).get('chapter_scan', {})
        self._summaries[key] = {'tasks': rows, 'chapter_points': points, 'homeworks': homeworks, 'chapter_scan': scans}
        return {'course': _plain(item.course), 'chapter_id': key[2],
                'mode': mode, 'lazy': bool(item.lazy), 'status': _state(item.status),
                'chapters': _plain(getattr(item, 'chapters', [])),
                'chapter_state': {str(k): _state(v) for k, v in
                                  (getattr(item, 'chapter_state', {}) or {}).items()},
                'tasks': rows, 'chapter_points': points, 'homeworks': homeworks, 'chapter_scan': scans,
                'task_states': self._task_states.get(key, {}),
                'current_chapter_id': _text(getattr(item, 'current_chapter_id', '')),
                'face_check': bool(getattr(item, 'face_check', False)),
                'face_unlocked': bool(getattr(item, 'face_unlocked', False)),
                'course_ended': bool(getattr(item, 'course_ended', False)),
                'course_note': _text(getattr(item, 'course_note', '')),
                'empty_reason': _text(getattr(item, 'empty_reason', '')),
                'error': _text(getattr(item, 'error', ''))}

    def save_queue(self):
        with self.lock:
            if self._restoring:
                return
            try:
                if len(self.engine.queue) > MAX_QUEUE_ITEMS:
                    raise ValueError('queue_item_limit')
                payload = {'schema': QUEUE_SCHEMA, 'updated_at': int(time.time() * 1000),
                           'items': [self._encode_item(item) for item in self.engine.queue]}
                encoded = json.dumps(payload, ensure_ascii=False, allow_nan=False,
                                     separators=(',', ':')).encode('utf-8')
                if len(encoded) > MAX_QUEUE_BYTES:
                    raise ValueError('queue_byte_limit')
                self.store.set(QUEUE_KEY, payload)
                self._queue_save_failed = False
                self._queue_write_blocked = False
                self.persistence_error = ''
            except Exception as exc:
                self._queue_save_failed = True
                self._queue_write_blocked = isinstance(exc, OSError)
                self.persistence_error = str(exc) if isinstance(exc, ValueError) else type(exc).__name__

    def restore_queue(self):
        with self.lock:
            if self.engine.queue:
                return
            payload = self.store.get(QUEUE_KEY)
            if payload is None:
                return
            try:
                raw = json.dumps(payload, ensure_ascii=False, allow_nan=False,
                                 separators=(',', ':')).encode('utf-8')
                if len(raw) > MAX_QUEUE_BYTES or not isinstance(payload, dict) or payload.get('schema') != QUEUE_SCHEMA:
                    raise ValueError('queue_snapshot_invalid')
                items = payload.get('items')
                if not isinstance(items, list) or len(items) > MAX_QUEUE_ITEMS:
                    raise ValueError('queue_snapshot_invalid')
                restored, states, summaries = [], {}, {}
                seen = set()
                for saved in items:
                    saved = _plain(saved)
                    if not isinstance(saved, dict) or type(saved.get('lazy')) is not bool:
                        raise ValueError('queue_item_invalid')
                    mode = saved.get('mode', 'task')
                    if mode not in ('task', 'homework', 'both'):
                        raise ValueError('queue_mode_invalid')
                    course = _construct(self.model_types['Course'], saved.get('course'))
                    if not _text(course.course_id) or not _text(course.clazz_id):
                        raise ValueError('queue_course_identity_invalid')
                    chapters = saved.get('chapters', [])
                    if not isinstance(chapters, list) or len(chapters) > MAX_ROWS:
                        raise ValueError('queue_chapters_invalid')
                    item = _construct(self.model_types['QueueItem'], dict(
                        course=course, chapter_id=_text(saved.get('chapter_id', '0')) or '0', mode=mode,
                        lazy=saved['lazy'], status=_state(saved.get('status'), restored=True),
                        chapters=[_construct(self.model_types['Chapter'], c) for c in chapters],
                        chapter_state={str(k): _state(v, restored=True) for k, v in
                                       saved.get('chapter_state', {}).items()},
                        face_check=bool(saved.get('face_check')), face_unlocked=bool(saved.get('face_unlocked')),
                        course_ended=bool(saved.get('course_ended')),
                        course_note=_text(saved.get('course_note', '')),
                        empty_reason=_text(saved.get('empty_reason', '')), error=_text(saved.get('error', ''))))
                    key = _item_key(item)
                    if key in seen:
                        raise ValueError('queue_duplicate_identity')
                    seen.add(key)
                    states[key] = {str(k): _state(v, restored=True) for k, v in saved.get('task_states', {}).items()}
                    points = saved.get('chapter_points', {})
                    if not isinstance(points, dict):
                        raise ValueError('queue_chapter_points_invalid')
                    summaries[key] = {'tasks': _summary_rows(saved.get('tasks', [])),
                                      'chapter_points': {str(cid): _summary_rows(rows) for cid, rows in points.items()},
                                      'homeworks': _summary_rows(saved.get('homeworks', [])),
                                      # Older snapshots already contain the catalog
                                      # against which their chapter rows were read.
                                      'chapter_scan': saved.get('chapter_scan', {
                                          str(c.chapter_id): _chapter_scan_key(c) for c in item.chapters
                                          if str(c.chapter_id) in points})}
                    restored.append(item)
                self._restoring = True
                self._task_states, self._summaries = states, summaries
                self.engine.queue[:] = restored
                self.restored_count = len(restored)
                # Cached summaries serve the original chapters endpoint without
                # restoring stale executable protocol payloads or credentials.
                for item in restored:
                    key = _item_key(item)
                    cache = self.store.get('engine.chapter_cache.' + key[0] + '.' + key[1], {})
                    cache = dict(cache) if isinstance(cache, dict) else {}
                    for cid, rows in summaries[key]['chapter_points'].items():
                        cache[str(cid)] = [{'name': _text(r.get('name', '')),
                                           'type': _text(r.get('task_type', '')),
                                           'done': _row_complete(r, states[key].get(str(cid) + ':' + str(r.get('index', 0)))),
                                           'status': states[key].get(str(cid) + ':' + str(r.get('index', 0)), 'pending'),
                                           'index': r['index'], 'task_id': r.get('task_id', ''),
                                           'server_done': bool(r.get('server_done')),
                                           'completion_verified': r.get('completion_verified') is True} for r in rows]
                    if cache:
                        self.store.set('engine.chapter_cache.' + key[0] + '.' + key[1], cache)
                    # A lazy item still needs its chapter catalogue. Restoring
                    # an empty catalogue as ready makes the original run loop
                    # skip the course, then finish with pending items left.
                    # Keep populated catalogues to avoid rescanning completed
                    # chapters; only acquire missing catalogues after login.
                    # An ended course needs an explicit reload before it can run again.
                    if (not getattr(item, 'course_ended', False) and item.status != 'course_ended' and
                            (key[3] != 'task' or item.status != 'done' and (not item.lazy or not item.chapters))):
                        self._needs_load.append(item)
                self.persistence_error = ''
            except Exception as exc:
                self.persistence_error = str(exc) if isinstance(exc, ValueError) else type(exc).__name__
            finally:
                self._restoring = False
            self._after_login()

    def observe(self, event):
        if not isinstance(event, dict):
            return event
        kind, payload = event.get('type'), event.get('payload') or {}
        if kind in ('queue.changed', 'queue.item', 'run.done'):
            self._wrap_retry_items()
        if kind == 'task.event':
            index, task_index = payload.get('queue_index'), payload.get('index')
            if type(index) is int and 0 <= index < len(self.engine.queue) and type(task_index) is int:
                item = self.engine.queue[index]
                points = (getattr(item, 'chapter_points', {}) or {}).get(str(payload.get('chapter_id', '')))
                if points is None:
                    points = getattr(item, 'tasks', []) or []
                if 0 <= task_index < len(points) and getattr(points[task_index], 'task_type', '') in _RESOURCES:
                    payload = dict(payload,status='resource',message='课程资料，无需作为任务点执行')
                    event = dict(event,payload=payload)
            if str(payload.get('message', '')).startswith('待人工处理：'):
                payload = dict(payload, status='manual')
                event = dict(event, payload=payload)
            index = payload.get('queue_index')
            if type(index) is int and 0 <= index < len(self.engine.queue):
                item = self.engine.queue[index]
                key = _item_key(item)
                observed = self._runner_observation
                homework = key[3] == 'homework' or (
                    observed is not None and observed[1] is item and observed[2] == index
                    and observed[0] is getattr(self.engine, '_runner', None) and observed[3])
                if homework:
                    payload = dict(payload, chapter_id='homework', integration_phase='homework')
                    event = dict(event, payload=payload)
                task_index = payload.get('index')
                if type(task_index) is int and task_index >= 0:
                    with self.lock:
                        rows = self._task_states.setdefault(key, {})
                        if len(rows) < MAX_ROWS:
                            task_key = _text(payload.get('chapter_id', '')) + ':' + str(task_index)
                            rows[task_key] = _state(payload.get('status'))
                            self._fresh_task_states.add((key, task_key))
                    points = (getattr(item, 'chapter_points', {}) or {}).get(str(payload.get('chapter_id', '')))
                    if points and task_index < len(points) and payload.get('status') in ('ok', 'server_done', 'skipped', 'partial', 'failed'):
                        if payload.get('status') in ('partial', 'failed'):
                            task = points[task_index]
                            task.extra = dict(getattr(task, 'extra', {}) or {}, completion_verified=False)
                        self._cache_runner_completion(item, points)
        elif kind == 'queue.item':
            index = payload.get('index')
            if type(index) is int and 0 <= index < len(self.engine.queue):
                item = self.engine.queue[index]
                key = _item_key(item)
                if key[3] != 'task' and self._homework_state(item) == 'loading':
                    self._homework_loads.add(key)
                elif key in self._homework_loads:
                    self._homework_loads.discard(key)
                    summary = self._summaries.get(key, {})
                    summary.pop('homeworks', None)
                    if key[3] == 'homework':
                        summary.pop('tasks', None)
                    states = self._task_states.get(key, {})
                    for task_key in list(states):
                        if task_key.startswith('homework:'):
                            del states[task_key]
                            self._fresh_task_states.discard((key, task_key))
                self._reconcile_completion(item)
                status = 'stopped' if (item.mode == 'homework' and self._homework_state(item) == 'stopped') else item.status
                if not getattr(item, 'error', '') and payload.get('error') == _INTERRUPTED:
                    payload = dict(payload, error='')
                if isinstance(payload.get('item'), dict):
                    row = dict(payload['item'], status=status)
                    if not getattr(item, 'error', '') and row.get('error') == _INTERRUPTED:
                        row['error'] = ''
                    event = dict(event, payload=dict(payload, item=row))
                elif 'status' in payload:
                    event = dict(event, payload=dict(payload, status=status))
        if kind in ('queue.changed', 'run.done'):
            for item in self.engine.queue:
                if kind == 'run.done' and item.status == 'running':
                    # An unhandled executor/storage error can exit the native
                    # loop without its usual item transition. Keep it retryable.
                    item.status = 'failed'
                    item.error = item.error or _INTERRUPTED
                    with self.lock:
                        for rows in (item.chapter_state, self._task_states.get(_item_key(item), {})):
                            for key, status in rows.items():
                                if status == 'running':
                                    rows[key] = 'failed'
                    self.engine._emit_item(item)
                self._reconcile_completion(item)
        # The watch loop retries suspension after a storage lock. Refresh only
        # a queue whose own write failed, always from the current engine.
        if kind == 'integration.course-watch' and self._queue_write_blocked:
            self.save_queue()
        if kind in ('queue.changed', 'queue.item', 'task.event', 'run.done'):
            self.save_queue()
            with self.lock:
                self.revision += 1
        return event

    def _homework_state(self, item):
        # The upstream 'loading' status also means queued behind an active run.
        # Only the catalogue loader knows when the read actually starts.
        if getattr(item, '_fusion_homework_loading', False):
            return 'loading'
        if getattr(item, '_fusion_homework_stopped', False):
            return 'stopped'
        only = item.mode == 'homework'
        if only and (item.status == 'loading' or
                     (hasattr(item, '_fusion_homework_request_epoch') and
                      id(item) in getattr(self.engine, '_load_pending', {}))):
            return 'waiting'
        loaded = getattr(item, '_fusion_homework_loaded', None)
        if loaded is False and (not only or item.status == 'failed'):
            return 'failed'
        if loaded is not False and getattr(item, 'tasks' if only else 'homeworks', None):
            return 'ready'
        if loaded:
            return 'empty'
        return 'failed' if only and item.status == 'failed' else 'waiting'

    def _homework_rows(self, item, key):
        field = 'tasks' if key[3] == 'homework' else 'homeworks'
        return [_homework_row(task, i) for i, task in enumerate(getattr(item, field, []) or [])]

    def _homework_counts(self, item, key):
        state = self._homework_state(item)
        if state == 'empty':
            return 0, 0
        if state != 'ready':
            return None
        rows = self._homework_rows(item, key)
        states = self._task_states.get(key, {})
        return len(rows), sum(_row_complete(row, states.get('homework:' + str(i)),
                                           fresh=(key, 'homework:' + str(i)) in self._fresh_task_states)
                              for i, row in enumerate(rows))

    def homework_tasks(self, index):
        if type(index) is not int or not 0 <= index < len(self.engine.queue):
            raise IndexError('queue_item_unavailable')
        with self.lock:
            item = self.engine.queue[index]
            key = _item_key(item)
            if key[3] != 'both':
                return {'mode': key[3], 'tasks': []}
            state = self._homework_state(item)
            tasks = self._homework_rows(item, key) if state == 'ready' else []
            states = self._task_states.get(key, {})
            rows = []
            for i, task in enumerate(tasks):
                status = states.get('homework:' + str(i), 'done' if task.get('finished') else 'pending')
                rows.append({'chapter_id': 'homework', 'index': i, 'name': _text(task.get('name', '')),
                             'task_type': 'homework', 'finished': bool(task.get('finished')),
                             'server_done': bool(task.get('server_done')),
                             'completion_verified': task.get('completion_verified') is True,
                             'status': 'pending' if status in ('ready', 'loading') else _state(status)})
            result = {'mode': key[3], 'tasks': rows, 'homework_state': state}
            if state == 'failed':
                result['error'] = '作业列表读取失败，请重新加载。'
            return result

    def _queue_progress(self):
        total, done, unknown_courses, courses, courses_done = 0, 0, 0, 0, 0
        for item in list(self.engine.queue):
            if getattr(item, '_fusion_pending_removal', False):continue
            courses += 1
            item_total, item_done, item_known = 0, 0, True
            key = _item_key(item)
            states = self._task_states.get(key, {})
            if key[3] == 'homework':
                counts = self._homework_counts(item, key)
                if counts is None:
                    item_known = False
                else:
                    item_total, item_done = counts
            elif getattr(item, 'chapters', None):
                chapters = item.chapters
                for chapter in chapters:
                    jobcount = getattr(chapter, 'jobcount', None)
                    if _number(jobcount) is None:
                        item_known = False
                        continue
                    count = _count(jobcount)
                    cid = _text(getattr(chapter, 'chapter_id', ''))
                    finished = min(count, _count(getattr(chapter, 'finishcount', 0)))
                    rows = (getattr(item, 'chapter_points', {}) or {}).get(cid)
                    if rows is None:
                        rows = self._summaries.get(key, {}).get('chapter_points', {}).get(cid)
                    observed, resources = {}, set()
                    if rows is not None:
                        for i, task in enumerate(rows):
                            row = dict(task, index=i) if isinstance(task, dict) else _task_row(task, i)
                            task_key = cid + ':' + str(row.get('index', i))
                            if row.get('task_type', row.get('type')) in _RESOURCES:
                                resources.add(task_key)
                                continue
                            observed[task_key] = _row_complete(row, states.get(task_key),
                                                               fresh=(key, task_key) in self._fresh_task_states)
                    for task_key, status in states.items():
                        if task_key.startswith(cid + ':') and task_key not in observed and task_key not in resources and status != 'resource':
                            observed[task_key] = status == 'server_done' or status == 'ok' and (key, task_key) in self._fresh_task_states
                    known = sum(observed.values())
                    # Optional/forced attachments can outnumber catalogue jobs.
                    # Keep every observed child in the denominator so a partial
                    # child cannot disappear behind a smaller catalogue total.
                    count = max(count, len(observed))
                    # Catalogue totals can cover unloaded tasks, but cannot
                    # overwrite a loaded child or an explicit partial/failed event.
                    finished = min(count, max(known, min(finished, max(0, count - (len(observed) - known)))))
                    item_total += count
                    item_done += finished
            elif not item.lazy and getattr(item, 'tasks', None):
                tasks = item.tasks
                for i, task in enumerate(tasks):
                    row = _task_row(task, i)
                    if row['task_type'] in _RESOURCES:
                        continue
                    item_total += 1
                    task_key = row['chapter_id'] + ':' + str(row.get('index', i))
                    item_done += _row_complete(row, states.get(task_key), fresh=(key, task_key) in self._fresh_task_states)
            else:
                item_known = False
            if key[3] == 'both':
                counts = self._homework_counts(item, key)
                if counts is None:
                    item_known = False
                else:
                    item_total += counts[0]
                    item_done += counts[1]
            total += item_total
            done += item_done
            if not item_known:
                unknown_courses += 1
            if item_known and item_total == item_done:
                courses_done += 1
        course_counts_complete = complete = unknown_courses == 0
        ready = not self._needs_load and not any(
            item.status == 'loading' for item in self.engine.queue if not getattr(item, '_fusion_pending_removal', False))
        return {'course_total': courses, 'course_done': courses_done if course_counts_complete else None,
                'course_counts_complete': course_counts_complete,
                'course_percent': (round(courses_done * 100 / courses, 2) if courses else 0)
                                  if course_counts_complete else None,
                'task_total': total if complete else None, 'task_done': done,
                'known_task_total': total, 'unknown_course_count': unknown_courses,
                'task_percent': round(done * 100 / total, 2) if complete and total else None,
                'task_counts_complete': complete, 'task_progress_source': 'chapter_catalog_and_homework_events',
                'restore_ready': ready, 'restored_count': self.restored_count,
                'persistence_error': self.persistence_error}

    def monitor_progress(self):
        with self.lock:
            return {'revision': self.revision, 'video': dict(self._video),
                    'queue': self._queue_progress(), 'playback': self.playback()}

    def _changed(self):
        with self.lock:
            self.revision += 1
            payload = self.monitor_progress()
        try:
            self._original_emit({'type': 'integration.progress', 'payload': payload})
        except Exception:
            pass

    def _duration(self, duration):
        duration = _number(duration)
        if duration is None or duration <= 0:
            return
        with self.lock:
            self._video['duration_seconds'] = duration
            if self._video['current_seconds'] is None:
                self._video['source'] = 'video_metadata'
        self._changed()

    def _report(self, request, response):
        checkpoint = self._media_checkpoint
        position = accepted_report(request, response, checkpoint=checkpoint)
        if position is None or checkpoint is None or not checkpoint.matches_report(position):
            return
        seconds, duration = position['current_seconds'], position['duration_seconds']
        with self.lock:
            if checkpoint is not self._media_checkpoint or self._video['duration_seconds'] not in (None, duration):
                return
            completed = checkpoint.passed_this_run or position['completed']
            checkpoint.passed_this_run = completed
            self._video.update(current_seconds=seconds, furthest_seconds=seconds, duration_seconds=duration,
                               percent=100 if completed else round(min(100, seconds * 100 / duration), 2),
                               completed=completed,
                               source='video_report_response', updated_at=int(time.time() * 1000))
            try:
                if checkpoint.key:
                    self._video['furthest_seconds'] = checkpoint.save(dict(position, completed=completed))
            except Exception as exc:
                if isinstance(exc, PermissionError) and getattr(exc, 'winerror', None) in (5, 32, 33):
                    self._queue_write_blocked = True
                self.persistence_error = type(exc).__name__
        self._changed()

    @staticmethod
    def _install_video(video, requests):
        if not getattr(video.VideoExecutor.execute, '_integration_observer', False):
            original = video.VideoExecutor.execute
            @wraps(original)
            def execute(executor, task, runner, _execute=original):
                adapter = getattr(runner, '_integration_state_adapter', None)
                if adapter is None:
                    return _execute(executor, task, runner)
                beisu = adapter.playback()['beisu']
                selection = {'beisu': beisu, 'auto_enabled': False, 'decision': 'manual',
                             'decision_reason': 'legacy_manual', 'policy_source': None}
                if adapter.preferences_path is not None:
                    try:
                        from video_speed_policy import select_speed, log_message
                        selection = select_speed(task, beisu, adapter.preferences_path)
                        message = log_message(selection)
                    except Exception:
                        selection = {'beisu': 1, 'auto_enabled': True, 'decision': 'unknown',
                                     'decision_reason': 'policy_unavailable', 'policy_source': None}
                        message = '自动倍速：无法确认平台倍速许可，本视频保守使用 1x。'
                    logger = getattr(video, 'log', logging.getLogger(__name__))
                    try:
                        logger.info(message)
                    except Exception:
                        pass
                media = (getattr(task, 'extra', {}) or {}).get('_fusion_video_permission') or {}
                selection.setdefault('media_kind', media.get('media_kind', 'audio' if getattr(task, 'task_type', '') == 'audio' else 'video'))
                beisu = selection['beisu']
                runner.context['beisu'] = beisu
                previous = getattr(_LOCAL, 'video', None)
                checkpoint = MediaCheckpoint(adapter.store, task, runner.context,
                    ignore_progress=bool(getattr(adapter._scan_context, 'ignore_progress',
                                                 adapter.store.get('config.ignore_progress', False))))
                # The native executor requires the nested ID. Keep the original
                # parser result, cached task and speed permission metadata intact.
                if checkpoint.key and not (task.extra.get('property') or {}).get('objectid'):
                    task = copy(task)
                    task.extra = {**task.extra, 'property': {**(task.extra.get('property') or {}),
                                                            'objectid': checkpoint.object_id}}
                adapter._media_checkpoint = checkpoint
                _LOCAL.video = adapter
                with adapter.lock:
                    adapter._video.update(active=True, queue_index=getattr(adapter.engine, '_active_index', -1),
                                          chapter_id=_text(getattr(task, 'chapter_id', '') or getattr(adapter.engine, '_active_chapter', '')),
                                          task_index=getattr(runner, 'current_index', getattr(task, 'index', -1)),
                                          name=_text(getattr(task, 'name', '')), current_seconds=None,
                                          furthest_seconds=None, duration_seconds=None, percent=None, source=None,
                                          completed=False, resumed_from_seconds=None,
                                          updated_at=int(time.time() * 1000), **selection)
                adapter._changed()
                try:
                    try:
                        result = _execute(executor, task, runner)
                    except AttributeError as error:
                        # 1.3.1 calls .get on the decoded report. Preserve other
                        # exceptions, including unrelated parser/program errors.
                        if error.name != 'get' or type(error.obj) is not checkpoint.invalid_body_type:
                            raise
                        from core.scheduler import TaskResult
                        return TaskResult(success=False, finished=False,
                                          message='媒体进度回执格式异常，未确认完成，请稍后重试')
                    # A decoded JSON null yields a failed result with an
                    # empty reason after native retries. Keep their count and
                    # never replace a more specific transport or server error.
                    if not result.success and checkpoint.invalid_body_type is type(None):
                        message = (result.message or '').rstrip()
                        if message.startswith('进度上报失败') and message.endswith((':', '：')):
                            return replace(result, message=message + ' 媒体进度回执为空，未确认完成，请稍后重试')
                    # The native executor also treats nonempty strings as passes.
                    # Reject its unconfirmed result before the scheduler records it.
                    if result.success and result.finished and not checkpoint.passed_this_run:
                        return replace(result, success=False, finished=False,
                                       message='未收到有效的媒体完成回执，任务仍待确认')
                    return result
                finally:
                    with adapter.lock:
                        adapter._video['active'] = False
                        adapter._media_checkpoint = None
                    _LOCAL.video = previous
                    adapter._changed()
            execute._integration_observer = True
            video.VideoExecutor.execute = execute
        for name in ('get_video_info', 'build_progress_urls'):
            original = getattr(video, name, None)
            if not callable(original) or getattr(original, '_integration_observer', False):
                continue
            def observed(*args, _original=original, _name=name, **kwargs):
                result = _original(*args, **kwargs)
                adapter = getattr(_LOCAL, 'video', None)
                if adapter is not None:
                    try:
                        adapter._duration(getattr(result, 'duration', None) if _name == 'get_video_info' else kwargs.get('duration'))
                        if _name == 'build_progress_urls' and adapter._media_checkpoint is not None:
                            result, resumed = adapter._media_checkpoint.resume_urls(result, kwargs.get('duration'))
                            if resumed is not None:
                                with adapter.lock:
                                    # The executor periodically renews its URL list. Only the
                                    # initial selection is a resume, never a later renewal.
                                    if adapter._video['current_seconds'] is not None:
                                        return result
                                    duration = adapter._video['duration_seconds']
                                    adapter._video.update(current_seconds=resumed, resumed_from_seconds=resumed,
                                                          percent=round(resumed * 100 / duration, 2), source='saved_media_report')
                                adapter._changed()
                    except Exception:
                        pass
                return result
            observed = wraps(original)(observed)
            observed._integration_observer = True
            setattr(video, name, observed)
        session_type = requests.sessions.Session
        if not getattr(session_type.send, '_integration_observer', False):
            original_send = session_type.send
            @wraps(original_send)
            def send(session, request, **kwargs):
                response = original_send(session, request, **kwargs)
                adapter = getattr(_LOCAL, 'video', None)
                if adapter is not None:
                    try:
                        adapter._report(request, response)
                    except Exception:
                        pass
                return response
            send._integration_observer = True
            session_type.send = send


class TaskEvidence:
    """Keep upstream routes/auth intact; enrich only successful task JSON reads."""
    def __init__(self, app, state):
        self.app, self.state = app, state

    async def __call__(self, scope, receive, send):
        match = re.fullmatch(r'/api/queue/(\d+)/(?:chapters|tasks)', scope.get('path', ''))
        if scope['type'] != 'http' or scope.get('method') != 'GET' or not match:
            return await self.app(scope, receive, send)
        start, chunks, size, buffering = None, [], 0, False
        async def capture(message):
            nonlocal start, size, buffering
            if message['type'] == 'http.response.start':
                headers = dict(message.get('headers', []))
                buffering = message['status'] == 200 and b'application/json' in headers.get(b'content-type', b'')
                if buffering:
                    start = message
                    return
            elif message['type'] == 'http.response.body' and buffering:
                chunks.append(message)
                size += len(message.get('body', b''))
                if size > MAX_QUEUE_BYTES * 2:
                    buffering = False
                    await send(start)
                    for chunk in chunks:
                        await send(chunk)
                    chunks.clear()
                elif not message.get('more_body', False):
                    raw = b''.join(chunk.get('body', b'') for chunk in chunks)
                    try:
                        value = self.state.task_payload(int(match[1]), json.loads(raw))
                        raw = json.dumps(value, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
                    except Exception as exc:
                        self.state.persistence_error = 'task_projection_' + type(exc).__name__
                    headers = [(k, v) for k, v in start.get('headers', []) if k.lower() not in (b'content-length', b'etag')]
                    await send(dict(start, headers=headers + [(b'content-length', str(len(raw)).encode())]))
                    await send({'type': 'http.response.body', 'body': raw})
                return
            await send(message)
        await self.app(scope, receive, capture)


def install(engine, store, *, model_types=None, video_module=None,
            requests_module=None, instrument_video=True, preferences_path=None):
    existing = getattr(engine, '_integration_state_adapter', None)
    if existing is not None:
        if preferences_path is not None:
            existing.preferences_path = preferences_path
        return existing
    state = IntegrationState(engine, store, model_types=model_types,
                             video_module=video_module, requests_module=requests_module,
                             instrument_video=instrument_video, preferences_path=preferences_path)
    engine._integration_state_adapter = state
    return state
