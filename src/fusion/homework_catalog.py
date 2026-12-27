"""Read the official homework catalogue completely, without submitting work.

The protected engine's single-page parser remains in use. Course summaries and
queue loading share this adapter, including response validation and pagination.
"""
import hashlib
import re
import sys
import threading
import time
from html.parser import HTMLParser
from functools import wraps
from contextlib import contextmanager
from copy import copy
from urllib.parse import urlencode, urlsplit

_STATE_LOCK = threading.Lock()
_CONTEXT = threading.local()
_INTERVAL = 0.35
_COOLDOWN = 120
_MAX_PAGES = 1000
_DONE = ('已完成', '已交', '已提交', '已批阅', '已作答', '待批阅', '待批改')


def _superseded():
    active = getattr(_CONTEXT, 'catalogue', None)
    return active is not None and active[0]._fusion_homework_generation != active[1]


def _acquisition_cancelled(engine):
    return (getattr(_CONTEXT, 'engine', None) is engine and
            (getattr(_CONTEXT, 'epoch', None) != engine._fusion_homework_epoch
             or getattr(_CONTEXT, 'session', None) is not engine.session or _superseded()))


def _engine_gate(engine):
    with _STATE_LOCK:
        if not hasattr(engine, '_fusion_homework_gate'):
            engine._fusion_homework_gate = threading.RLock()
            engine._fusion_homework_epoch = 0
            engine._fusion_homework_active = 0
            engine._fusion_homework_context = lambda: getattr(_CONTEXT, 'engine', None) is engine
            engine._fusion_homework_cancelled = lambda: _acquisition_cancelled(engine)
        return engine._fusion_homework_gate


@contextmanager
def _acquiring(engine, epoch=None):
    previous = tuple(getattr(_CONTEXT, key, None) for key in ('engine', 'epoch', 'session'))
    if previous[0] is engine:
        yield
        return
    with _engine_gate(engine):
        engine._fusion_homework_active += 1
        _CONTEXT.engine = engine
        _CONTEXT.epoch = engine._fusion_homework_epoch if epoch is None else epoch
        _CONTEXT.session = engine.session
    try:
        yield
    finally:
        with _engine_gate(engine):
            engine._fusion_homework_active -= 1
        if previous[0] is None:
            del _CONTEXT.engine, _CONTEXT.epoch, _CONTEXT.session
        else:
            _CONTEXT.engine, _CONTEXT.epoch, _CONTEXT.session = previous


class _LoadStopped(BaseException):
    # A private control signal, caught at the immediate engine adapter boundary.
    # The upstream loader reports every Exception as a failed catalogue read.
    pass


class HomeworkListError(RuntimeError):
    def __init__(self, code, message, *, challenge=None):
        super().__init__(message)
        self.code = code
        self.challenge = challenge


class _Inputs(HTMLParser):
    def __init__(self, text):
        super().__init__()
        self.values = {}
        self.feed(text)

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == 'input':
            for key in ('id', 'name'):
                if attrs.get(key):
                    self.values[attrs[key]] = attrs.get('value', '')


def _state(session):
    with _STATE_LOCK:
        if not hasattr(session, '_fusion_homework_catalog'):
            session._fusion_homework_catalog = {'lock': threading.RLock(), 'last': 0,
                                               'blocked': 0, 'cookies': ''}
        return session._fusion_homework_catalog


def _cookie_identity(session):
    rows = sorted((c.domain, c.path, c.name, c.value) for c in session.cookies)
    return hashlib.sha256(repr(rows).encode('utf-8')).hexdigest()


def _checked(response):
    from core.antispider import parse_challenge
    parts = urlsplit(response.url)
    text = response.text
    challenge = parse_challenge(response)
    if challenge is not None or 'antispider' in parts.path.lower() or 'antispiderShowVerify.ac' in text:
        raise HomeworkListError('verification_required', '平台要求安全验证，作业列表尚未读取；请在浏览器完成验证或重新登录，再刷新。', challenge=challenge)
    if parts.hostname in ('passport2.chaoxing.com', 'passport2-api.chaoxing.com') or re.search(r'/(?:login|loginpage)(?:[./]|$)', parts.path, re.I):
        raise HomeworkListError('login_required', '登录状态已失效，作业列表尚未读取；请重新登录后刷新。')
    if response.status_code != 200:
        raise HomeworkListError('http_error', '作业列表请求失败（HTTP %s），请稍后刷新。' % response.status_code)
    return text


def _get(session, state, url, timeout, headers, cancelled=None):
    def check():
        if cancelled is not None and cancelled():
            raise HomeworkListError('cancelled', '作业列表读取已停止；请确认账号状态后重新加载。')
    check()
    delay = _INTERVAL - (time.monotonic() - state['last'])
    if delay > 0:
        time.sleep(delay)
    check()
    try:
        response = session.get(url, timeout=timeout, headers=headers)
        check()
        return response
    finally:
        state['last'] = time.monotonic()


def _page(text, course_id, clazz_id, expected_page):
    values = _Inputs(text).values
    if values.get('courseId') != str(course_id) or values.get('classId') != str(clazz_id) or values.get('status') != '0':
        raise HomeworkListError('unexpected_page', '平台未返回当前课程的完整作业列表，请刷新重试。')
    counts = re.search(r'<span\b[^>]*>\s*(\d+)\s*/\s*(\d+)\s*</span>', text, re.I)
    if not counts:
        raise HomeworkListError('missing_total', '平台未返回作业总数，暂不能确认完整列表，请刷新重试。')
    done, total = map(int, counts.groups())
    paging = re.search(r'\$\(["\x27]#page["\x27]\)\.paging\(\s*\{\s*nowPage\s*:\s*(\d+)\s*,\s*pageNum\s*:\s*(\d+)', text)
    current, pages = map(int, paging.groups()) if paging else (1, 1)
    if done > total or current != expected_page or not 1 <= pages <= _MAX_PAGES or current > pages:
        raise HomeworkListError('invalid_pagination', '作业分页信息不一致，请刷新重试。')
    return values, (done, total), pages


def _read_pages(session, state, course_id, clazz_id, cpi, timeout, cancelled):
    from core import homework
    headers = {'User-Agent': homework.PC_UA}
    query = urlencode({'courseid': course_id, 'clazzid': clazz_id, 'cpi': cpi, 'ismooc2': 1, 'v': 2})
    response = _get(session, state, homework.MOOC1_HOST + homework.STU_MIDDLE_PATH + '?' + query, timeout, headers, cancelled)
    text = _checked(response)
    enc = _Inputs(text).values.get('workEnc')
    if not enc:
        raise HomeworkListError('missing_entry', '当前课程页未提供作业入口（workEnc），请重新登录后刷新；未将其视为无作业。')
    query = {'courseId': course_id, 'classId': clazz_id, 'cpi': cpi, 'enc': enc, 'status': 0}
    found, expected, pages, number = {}, None, 1, 1
    while number <= pages:
        query['pageNum'] = number
        url = homework.MOOC1_HOST + '/mooc-ans/mooc2/work/list?' + urlencode(query)
        text = _checked(_get(session, state, url, timeout, headers, cancelled))
        values, counts, page_count = _page(text, course_id, clazz_id, number)
        if expected is None:
            expected, pages = counts, page_count
        elif counts != expected or page_count != pages:
            raise HomeworkListError('catalogue_changed', '作业列表在读取期间发生变化，请刷新重试。')
        rows = homework.parse_homework_list(text)
        if not rows and (expected[1] != 0 or '暂无作业' not in text):
            raise HomeworkListError('incomplete_page', '作业分页内容不完整，请刷新重试。')
        for source in rows:
            row = dict(source)
            key = str(row.get('work_id') or '')
            if not key or key in found:
                raise HomeworkListError('duplicate_page', '作业分页重复或缺少标识，未使用不完整列表，请刷新重试。')
            row['done'] = any(word in str(row.get('status', '')) for word in _DONE)
            found[key] = row
        number += 1
    result = list(found.values())
    if len(result) != expected[1] or sum(row['done'] for row in result) != expected[0]:
        raise HomeworkListError('count_mismatch', '作业条目与平台总数或完成数不一致，请刷新重试。')
    return result


def fetch_homework_list(session, course_id, clazz_id, cpi, *, timeout=30, recovery=True):
    # Only an explicit original-engine homework load supplies this context.
    # Completion badges and batch discovery never start verification themselves.
    from requests.exceptions import RequestException
    engine = getattr(_CONTEXT, 'engine', None) if recovery else None
    service = getattr(engine, 'unlock', None)
    epoch = getattr(_CONTEXT, 'epoch', None)
    def was_cancelled():
        return (bool(getattr(engine, '_stop_requested', False)) or engine.session is not session
                or epoch != engine._fusion_homework_epoch or _superseded())
    cancelled = was_cancelled if engine is not None else None
    state = _state(session)
    with state['lock']:
        if engine is not None and _stop_requested(engine):
            raise _LoadStopped()
        identity = _cookie_identity(session)
        if state['blocked'] > time.monotonic() and identity == state['cookies']:
            raise HomeworkListError('verification_required', '作业读取仍在等待安全验证；两分钟内暂停重复请求，完成验证或重新登录后可刷新。')
        try:
            def fetch_once(fresh=False):
                try:
                    return _read_pages(session, state, course_id, clazz_id, cpi, timeout, cancelled)
                except HomeworkListError as error:
                    if service is not None and error.challenge is not None:
                        from core.antispider import AntispiderError
                        raise AntispiderError(error.challenge) from None
                    raise
            if service is not None:
                # Reuse the shipped service's auto flag, stop checker, serial
                # verification gate, retry rounds and authoritative resource probe.
                from antispider_recovery import OCRCancelled
                try:
                    result, challenge = service.with_retry(fetch_once, subject='课程作业列表')
                except OCRCancelled:
                    raise HomeworkListError('cancelled', '作业列表读取已停止；请确认账号状态后重新加载。') from None
                if cancelled():
                    raise HomeworkListError('cancelled', '作业列表读取已停止；请确认账号状态后重新加载。')
                if challenge is not None:
                    raise HomeworkListError('verification_required', '作业列表验证尚未通过；两分钟内暂停重复请求，请完成验证或重新登录后刷新。')
                if result is None:
                    raise HomeworkListError('incomplete_page', '作业列表尚未读取完成，请重新加载。')
            else:
                result = fetch_once()
            state['blocked'] = 0
            mixed = getattr(_CONTEXT, 'mixed_item', None)
            if mixed is not None and engine is not None:
                # The mixed loader swallows list failures and leaves its chapter
                # status unchanged. Only a validated catalogue can prove zero.
                mixed._fusion_homework_pending = sum(not row['done'] for row in result)
            return result
        except (HomeworkListError, RequestException) as error:
            # A failing GET bypasses the post-response cancellation check.
            # Session changes alone and current network failures still surface.
            if engine is not None and _stop_requested(engine):
                raise _LoadStopped() from None
            if isinstance(error, HomeworkListError) and error.code == 'verification_required':
                state['cookies'] = _cookie_identity(session)
                state['blocked'] = time.monotonic() + _COOLDOWN
            raise


def _stop_requested(engine):
    return (getattr(_CONTEXT, 'engine', None) is engine and
            (bool(getattr(engine, '_stop_requested', False)) or
             _CONTEXT.epoch != engine._fusion_homework_epoch or _superseded()))


@contextmanager
def _catalogue_item(engine, item):
    # The upstream loader mutates its argument even on failure. Stage only
    # catalogue fields so an older response cannot overwrite a newer load
    # or change the chapter status of a mixed queue item.
    only = item.mode == 'homework'
    with _engine_gate(engine):
        generation = getattr(item, '_fusion_homework_generation', 0) + 1
        item._fusion_homework_generation = generation
        item._fusion_homework_loading = True
        item._fusion_homework_loaded = item._fusion_homework_stopped = False
        if only:
            item.status, item.error, item.empty_reason = 'loading', '', ''
            item.tasks = []
        staged = copy(item)
        staged._fusion_homework_pending = None
        staged.tasks, staged.homeworks = [], []
    previous = getattr(_CONTEXT, 'catalogue', None)
    _CONTEXT.catalogue = item, generation
    try:
        _publish_item(engine, item)
        yield staged
    finally:
        with _engine_gate(engine):
            current = not _superseded()
            _CONTEXT.catalogue = previous
            if current:
                if only:
                    item.status, item.error = staged.status, staged.error
                    item.empty_reason, item.tasks = staged.empty_reason, staged.tasks
                else:
                    item.homeworks = staged.homeworks
                    item._fusion_homework_pending = staged._fusion_homework_pending
                item._fusion_homework_loaded = staged._fusion_homework_loaded
                item._fusion_homework_stopped = staged._fusion_homework_stopped
                item._fusion_homework_loading = False
        if current:
            _publish_item(engine, item)


def _publish_item(engine, item):
    # A removed slot may be retained while a run is active. A newly appended
    # course with equal fields is a different request and must not receive it.
    if not getattr(item, '_fusion_pending_removal', False):
        for index, current in enumerate(engine.queue):
            if current is item:
                engine._emit_fn({'type': 'queue.item', 'payload': {
                    'index': index, 'item': engine.item_payload(item)}})
                break


def install():
    from core import homework
    original = homework.fetch_homework_list
    if original is fetch_homework_list:
        return
    # Some engine modules import the function before the host installs adapters.
    # Replace only bindings to this exact function, retaining the original parser
    # and homework executor, question answering, save and submit behavior.
    for name, module in tuple(sys.modules.items()):
        if name.startswith(('core.', 'engine.', 'server.')) and module is not None:
            for key, value in tuple(vars(module).items()):
                if value is original:
                    setattr(module, key, fetch_homework_list)
    homework.fetch_homework_list = fetch_homework_list
    from engine.app import AppEngine
    original_stop = AppEngine.stop
    original_request_load = AppEngine.request_load

    @wraps(original_stop)
    def stop(engine, *args, **kwargs):
        # No network, event emission or worker join while holding this gate.
        # A new start_run may clear upstream's flag; the epoch still cancels
        # an older queued/active acquisition.
        with _engine_gate(engine):
            engine._fusion_homework_epoch += 1
            engine._stop_requested = True
        return original_stop(engine, *args, **kwargs)

    @wraps(original_request_load)
    def request_load(engine, item, *, force=False):
        if getattr(item, 'mode', 'task') == 'homework':
            released = False
            with _engine_gate(engine):
                worker = getattr(engine, '_run_worker', None)
                if (getattr(engine, '_stop_requested', False) and not engine.is_running
                        and not (worker is not None and worker.is_alive())
                        and not engine._fusion_homework_active):
                    engine._stop_requested = False
                    released = True
                # The upstream loader coalesces duplicate pending requests for
                # the same item. Its eventual callback adopts the latest
                # explicit request; an already active callback retains its epoch.
                item._fusion_homework_request_epoch = engine._fusion_homework_epoch
                item._fusion_homework_stopped = False
            if released:
                engine.emit({'type': 'run.state', 'payload': engine.snapshot()['run']})
        return original_request_load(engine, item, force=force)

    AppEngine.stop = stop
    AppEngine.request_load = request_load
    original_homework_load = AppEngine._load_homework_into

    def read_catalogue(engine, item):
        item._fusion_homework_stopped = False
        try:
            return original_homework_load(engine, item)
        except _LoadStopped:
            item._fusion_homework_stopped = True
            if item.mode == 'homework':
                # Keep the scheduler non-runnable. The integration exposes
                # stopped, not failed or a successful empty catalogue.
                item.status, item.error = 'failed', ''
                item.tasks = []
            else:
                item.homeworks = []

    @wraps(original_homework_load)
    def load_homework(engine, item):
        with _acquiring(engine):
            if getattr(item, 'mode', 'task') != 'both':
                return read_catalogue(engine, item)
            with _catalogue_item(engine, item) as staged:
                previous = getattr(_CONTEXT, 'mixed_item', None)
                _CONTEXT.mixed_item = staged
                try:
                    result = read_catalogue(engine, staged)
                    staged._fusion_homework_loaded = staged._fusion_homework_pending == len(staged.homeworks or [])
                    return result
                finally:
                    _CONTEXT.mixed_item = previous

    AppEngine._load_homework_into = load_homework
    original_load = AppEngine._load_item

    @wraps(original_load)
    def load_item(engine, item, *, force=False):
        if getattr(item, 'mode', 'task') != 'homework':
            return original_load(engine, item, force=force)
        if getattr(item, '_fusion_pending_removal', False) or not any(row is item for row in engine.queue):
            return
        # The upstream route first loads chapter attachments even in homework
        # mode. A course with no chapters then carries a failed status into an
        # otherwise successful homework load. Use its existing homework loader
        # directly; retain its task conversion, completed-work filter and runner.
        with _engine_gate(engine):
            request_epoch = getattr(item, '_fusion_homework_request_epoch', None)
            if hasattr(item, '_fusion_homework_request_epoch'):
                del item._fusion_homework_request_epoch
        # The pending request token is single-use. A later original runner load
        # belongs to its current generation, not a previously consumed callback.
        with _acquiring(engine, request_epoch), _catalogue_item(engine, item) as staged:
            try:
                result = engine._load_homework_into(staged)
                staged._fusion_homework_loaded = staged.status in ('ready', 'done') and not staged.error
                return result
            except Exception as error:
                staged.status, staged.error = 'failed', str(error)
                raise

    AppEngine._load_item = load_item
