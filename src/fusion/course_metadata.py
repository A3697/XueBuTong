"""Preserve date fields discarded by the original course-list serializer.

Reads responses of existing course-list requests; makes no additional requests.
Missing dates stay unknown, never inferred from course names or completion flags.
"""
from datetime import datetime, date, timezone, timedelta
from functools import wraps
from copy import copy
import logging
import threading

CARD_STATUS_KEY = '_fusion_course_status'


class CourseUnavailable(Exception):
    """An explicit course restriction ends this course, not the account queue."""
    def __init__(self, reason, points):
        super().__init__(reason)
        self.points = points


def install_card_status(taskpoint):
    original = taskpoint.parse_task_points
    if getattr(original, '_fusion_course_status', False):
        return

    @wraps(original)
    def parse(data, chapter_id=''):
        points = original(data, chapter_id)
        defaults = data.get('defaults', {}) if isinstance(data, dict) else {}
        if isinstance(defaults, dict):
            # The official player's sendLog returns immediately for either flag.
            # Course date fields and the older GAS status helper can miss this.
            reason = ('课程已归档，平台不再接受任务进度' if defaults.get('isFiled') in (1, '1') else
                      '课程已结课，平台不再接受任务进度' if defaults.get('state') in (1, '1') else '')
            if reason:
                status = {'course_id': str(defaults.get('courseid', '')),
                          'clazz_id': str(defaults.get('clazzId', '')), 'reason': reason}
                for point in points:
                    point.extra = {**(point.extra or {}), CARD_STATUS_KEY: status}
        return points
    parse._fusion_course_status = True
    taskpoint.parse_task_points = parse


def install_execution_guard(engine):
    if getattr(engine, '_fusion_course_guard', False):
        return
    original_run, original_runner = engine._run_one, engine._make_runner
    # A stop can arrive while a lazy chapter is loading, before the
    # scheduler has a TaskRunner to cancel. Unwind only this worker.
    class ChapterStopped(Exception):
        pass

    active = threading.local()

    def check_stop(item, cid):
        if getattr(active, 'item', None) is item and getattr(engine, '_stop_requested', False):
            raise ChapterStopped(cid)

    acquire = getattr(engine, 'ensure_chapter_points', None)
    if callable(acquire):
        @wraps(acquire)
        def ensure_chapter_points(item, chapter):
            cid = str(chapter.chapter_id)
            check_stop(item, cid)
            try:
                points = acquire(item, chapter)
            except Exception:
                check_stop(item, cid)
                raise
            check_stop(item, cid)
            return points
        engine.ensure_chapter_points = ensure_chapter_points

    original_indexes = getattr(engine, 'runnable_indexes', None)
    if callable(original_indexes):
        # An ended course can retain unfinished chapter counts. The native
        # loader clears its marker when an explicit reload reopens the course.
        @wraps(original_indexes)
        def runnable_indexes():
            return [i for i in original_indexes() if not engine.queue[i].course_ended
                    and engine.queue[i].status != 'course_ended']
        engine.runnable_indexes = runnable_indexes

    @wraps(original_runner)
    def make_runner(item, index, points, *args, **kwargs):
        if points:
            check_stop(item, str(getattr(points[0], 'chapter_id', '')))
        for point in points:
            status = (getattr(point, 'extra', {}) or {}).get(CARD_STATUS_KEY, {})
            if (isinstance(status, dict) and status.get('reason') and status.get('course_id') == str(item.course.course_id)
                    and status.get('clazz_id') == str(item.course.clazz_id)):
                raise CourseUnavailable(status['reason'], points)
        runner = original_runner(item, index, points, *args, **kwargs)
        if points and getattr(active, 'item', None) is item:
            # Stop can arrive after construction but before the engine assigns
            # _runner. Recheck at entry, once native cancellation can reach it.
            run = runner.run
            cid = str(getattr(points[0], 'chapter_id', ''))

            @wraps(run)
            def guarded_run(*run_args, **run_kwargs):
                check_stop(item, cid)
                report = run(*run_args, **run_kwargs)
                # A stop before the first task or between tasks returns a
                # partial report with no cancellation. Do not let _run_lazy
                # commit it as done. A trailing, already finished resource
                # needs no event, and the runner may have adjusted the tasks.
                if (getattr(engine, '_stop_requested', False) and item.lazy
                        and not (report.cancelled or report.failed or report.face_required
                                 or report.blocked or report.course_ended)):
                    visited = {detail[0] for detail in report.details}
                    if any(i not in visited and not task.finished for i, task in enumerate(runner.tasks)):
                        logging.getLogger('执行').info('章节已中断，仍有待执行任务：成功 %s / 跳过 %s',
                                                     report.succeeded, report.skipped)
                        raise ChapterStopped(cid)
                return report

            runner.run = guarded_run
        return runner

    # Native lazy runs emit the same completion summary after a cancellation.
    # Change only this worker's summary, preserving counts and completed chapters.
    def chapter_summary(record):
        item = getattr(active, 'item', None)
        if (item is not None and record.funcName == '_run_lazy'
                and isinstance(record.msg, str) and record.msg.startswith('章节「')
                and getattr(item, 'chapter_state', {}).get(getattr(item, 'current_chapter_id', None)) == 'stopped'):
            title, marker, counts = record.msg.rpartition('」完成：成功 ')
            if marker:
                record.msg = title + '」已中断，本轮成功 ' + counts
        return True

    @wraps(original_run)
    def run_one(item, index, args):
        active.item = item
        logger = logging.getLogger('执行')
        logger.addFilter(chapter_summary)
        try:
            return original_run(item, index, args)
        except ChapterStopped as cancelled:
            # Session displacement also requests a stop. Keep the platform
            # failure visible and never let an outstanding task run.
            session = getattr(engine, '_session_payload', lambda: None)()
            displaced = isinstance(session, dict) and session.get('session_guard')
            cid = cancelled.args[0]
            if item.chapter_state.get(cid) in ('running', 'failed'):
                item.chapter_state[cid] = 'failed' if displaced else 'pending'
            if displaced:
                item.status = 'failed'
            else:
                item.status, item.error = 'stopped', ''
            engine._emit_item(item)
        except CourseUnavailable as unavailable:
            item.course_ended = True
            item.status = 'course_ended'
            item.course_note = str(unavailable) + '；已跳过本轮，继续后续课程'
            item.error = ''
            for position, point in enumerate(unavailable.points):
                cid = str(getattr(point, 'chapter_id', ''))
                item.chapter_state[cid] = 'course_ended'
                if not point.finished:
                    engine.emit({'type': 'task.event', 'payload': {
                        'queue_index': index, 'chapter_id': cid, 'index': position,
                        'name': point.name, 'status': 'course_ended', 'message': item.course_note}})
            logging.getLogger(__name__).warning('「%s」%s', item.label, item.course_note)
            engine._emit_item(item)
        finally:
            logger.removeFilter(chapter_summary)
            active.item = None
    engine._make_runner = make_runner
    engine._run_one = run_one
    engine._fusion_course_guard = True


def course_date(value):
    if type(value) in (int, float):
        try:
            return datetime.fromtimestamp(value / (1000 if value > 100000000000 else 1), timezone(timedelta(hours=8))).date().isoformat() if value > 0 else ''
        except (ValueError, OverflowError, OSError):
            return ''
    if not isinstance(value, str):
        return ''
    value = value.strip().replace('/', '-').replace('年', '-').replace('月', '-').replace('日', '')
    if value.isdigit() and len(value) in (10, 13):
        return course_date(int(value))
    try:
        parts = value[:10].split('-')
        return date(*[int(p) for p in parts]).isoformat() if len(parts) == 3 else ''
    except ValueError:
        return ''


def dates(raw):
    if not isinstance(raw, dict):
        return {'start_date': '', 'end_date': ''}
    start = ('start_date', 'begindate', 'begintime', 'startDate', 'startTime', 'starttime', 'startdate', 'courseStartTime', 'coursestarttime', 'beginTime')
    end = ('end_date', 'endDate', 'endTime', 'endtime', 'enddate', 'courseEndTime', 'courseendtime', 'expireTime')
    return {name: next((value for key in keys if (value := course_date(raw.get(key)))), '') for name, keys in (('start_date', start), ('end_date', end))}


def install():
    import core.course as courses
    import core.taskpoint as taskpoint
    import engine.app as app
    install_card_status(taskpoint)
    if getattr(app.AppEngine.course_payload, '_fusion_dates', False):
        return
    original_fetch, original_payload = app.fetch_courses, app.AppEngine.course_payload
    original_probe, original_known = app.AppEngine.probe_course_face, app.AppEngine.course_face_known
    original_after = app.AppEngine._after_courses_loaded
    def storage_key(course):
        return 'integration.course_dates.' + str(course.course_id) + '.' + str(course.clazz_id)

    @wraps(original_known)
    def known(engine, course):
        # Reuse the original background probe once when upgrading from a cache
        # that contains only the face-check flag, without requesting on every load.
        return original_known(engine, course) and (engine.store.get(storage_key(course)) or {}).get('checked') is True

    @wraps(original_probe)
    def probe(engine, course):
        metadata = None
        class SessionView:
            def __getattr__(self, name):return getattr(engine.session, name)
            def get(self, url, *args, **kwargs):
                nonlocal metadata
                if '/gas/clazz' in url:
                    kwargs = dict(kwargs);params = dict(kwargs.get('params') or {})
                    if isinstance(params.get('fields'), str):
                        params['fields'] += ',enddate,endDate,endtime'
                    kwargs['params'] = params
                response = engine.session.get(url, *args, **kwargs)
                if '/gas/clazz' in url and response.status_code == 200:
                    try:
                        data = response.json()
                        if isinstance(data.get('data'), list) and data['data']:
                            from core.course_status import parse_course_status
                            status = parse_course_status(data)
                            metadata = {'start_date': course_date(status.start_date),
                                        'end_date': course_date(status.end_date), 'checked': True}
                    except (ValueError, TypeError, AttributeError):pass
                return response
        view = copy(engine);view.session = SessionView()
        result = original_probe(view, course)
        if metadata is not None:
            engine.store.set(storage_key(course), metadata)
            course.extra = {**(course.extra or {}), 'fusion_dates': metadata}
        return result

    @wraps(original_fetch)
    def fetch(session, **kwargs):
        metadata = {}
        class SessionView:
            def __getattr__(self, name):
                return getattr(session, name)
            def get(self, url, *args, **kw):
                response = session.get(url, *args, **kw)
                if '/mycourse/backclazzdata' in url:
                    try:
                        for item in response.json().get('channelList', []):
                            content = item.get('content') or {}
                            detail = ((content.get('course') or {}).get('data') or [{}])[0]
                            value = dates({**detail, **content, **item})
                            metadata[(str(detail.get('id', '')), str(item.get('key') or content.get('id') or ''))] = value
                    except (ValueError, TypeError, AttributeError, IndexError):
                        pass
                return response
        result = original_fetch(SessionView(), **kwargs)
        for course in result:
            value = metadata.get((str(course.course_id), str(course.clazz_id)), dates(course.extra))
            course.extra = {**(course.extra or {}), 'fusion_dates': value}
        return result

    @wraps(original_payload)
    def payload(engine, course):
        value = original_payload(engine, course)
        value.update({key: item for key, item in (engine.store.get(storage_key(course)) or (course.extra or {}).get('fusion_dates') or dates(course.extra)).items() if key in ('start_date', 'end_date')})
        value['finished'] = course.finished is True
        return value
    payload._fusion_dates = True
    @wraps(original_after)
    def after_loaded(engine):
        result = original_after(engine)
        # The initial course event precedes the background date probes. Publish
        # one completed snapshot so the first panel load needs no manual reload.
        engine.emit({'type': 'courses.changed', 'payload': {
            'courses': [engine.course_payload(course) for course in engine.courses]}})
        return result
    courses.fetch_courses = app.fetch_courses = fetch
    app.AppEngine.course_payload = payload
    app.AppEngine.probe_course_face = probe
    app.AppEngine.course_face_known = known
    app.AppEngine._after_courses_loaded = after_loaded
