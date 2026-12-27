"""Name-only discovery and scoped continuation of explicitly added courses."""
import hmac
import re
import threading
from functools import wraps


def _active_task(item):
    return (str(item.chapter_id) == '0' and item.mode == 'task'
            and not getattr(item, '_fusion_pending_removal', False)
            and not getattr(item, 'course_ended', False))


def _course_key(item):
    return str(item.course.course_id), str(item.course.clazz_id)


def _has_work(engine, row):
    # Flat queues have no chapter counters, even with unfinished task points.
    if not row.lazy and row.tasks:
        return any(not task.finished for task in row.tasks)
    return engine.item_payload(row).get('todo_chapters') != 0


def prepare(engine, catalog_only=False):
    engine._fusion_catalog_only = bool(catalog_only)
    original = engine._after_courses_loaded

    @wraps(original)
    def after_loaded():
        if not engine._fusion_catalog_only:
            return original()
    engine._after_courses_loaded = after_loaded

    # The upstream worker snapshots runnable indices at start. A second normal
    # start would revisit earlier rows, including failed courses. Restrict only
    # this continuation's own snapshot, without modifying the shared queue.
    original_loop = engine._run_loop
    engine._fusion_batch_options = None
    engine._fusion_batch_gate = threading.Lock()

    @wraps(original_loop)
    def run_loop(args, runnable):
        args = dict(args)
        targets = args.pop('_fusion_batch_targets', None)
        if targets is not None:
            runnable = [i for i in runnable if 0 <= i < len(engine.queue)
                        and id(engine.queue[i]) in targets and _active_task(engine.queue[i])
                        and engine.queue[i].status == 'ready']
        engine._fusion_batch_options = {k: args[k] for k in ('beisu', 'vgqtlv', 'auto_submit') if k in args}
        return original_loop(args, runnable)
    engine._run_loop = run_loop


def continue_added(engine, items):
    watcher = getattr(engine, '_fusion_course_watch', None)
    with watcher.gate if watcher else engine._fusion_batch_gate:
        worker = getattr(engine, '_run_worker', None)
        if engine.is_running or (worker and worker.is_alive()):
            return {'state': 'busy'}
        if (not engine.logged_in or getattr(engine, '_stop_requested', False)
                or engine._fusion_catalog_only or engine._fusion_batch_options is None):
            return {'state': 'cancelled'}
        # Homework loads deferred until the old worker exits must drain first.
        rows = [q for q in engine.queue if not getattr(q, '_fusion_pending_removal', False)]
        pending = getattr(engine, '_load_pending', ())
        if any(q.status == 'loading' or id(q) in pending for q in rows):
            return {'state': 'loading'}
        targets = [id(q) for q in rows if _active_task(q) and _course_key(q) in items
                   and q.status == 'ready' and _has_work(engine, q)]
        if not targets:
            return {'state': 'empty'}
        engine.start_run({**engine._fusion_batch_options, 'ignore_progress': False,
                          '_fusion_batch_targets': targets})
        return {'state': 'started'}


def names(engine):
    if not engine.logged_in:
        raise ValueError('账号尚未登录')
    from core.course import fetch_courses
    # Do not call load_courses: its post-load hook probes every course.
    courses = fetch_courses(engine.session, timeout=20)
    if not isinstance(courses, list):
        raise ValueError('课程列表格式无效')
    engine.courses = courses
    return {'courses': [{'name': c.name, 'course_id': str(c.course_id),
                         'clazz_id': str(c.clazz_id)} for c in courses]}


def activate(engine, state=None):
    was_deferred = engine._fusion_catalog_only
    engine._fusion_catalog_only = False
    if was_deferred and state is not None:
        state._after_login()
    return {'ready': True}


def install_routes(application, *, engine, token, host, port, state=None):
    from starlette.requests import Request
    from starlette.responses import JSONResponse
    from starlette.concurrency import run_in_threadpool

    async def handle(request: Request):
        headers = request.headers
        values = headers.getlist('x-token')
        if not (len(values) == 1 and hmac.compare_digest(values[0].encode(), token.encode())
                and headers.getlist('host') == [f'{host}:{port}']
                and headers.getlist('origin') in ([], [f'http://{host}:{port}'])):
            return JSONResponse({'error': 'local_auth_failed'}, status_code=403)
        try:
            if request.url.path.endswith('/names'):
                result = await run_in_threadpool(names, engine)
            elif request.url.path.endswith('/activate'):
                result = await run_in_threadpool(activate, engine, state)
            elif request.url.path.endswith('/continue'):
                try:
                    body = await request.json()
                    if (not isinstance(body, dict) or set(body) != {'items'}
                            or not isinstance(body['items'], list) or not 1 <= len(body['items']) <= 2000):
                        raise ValueError()
                    items = set()
                    for row in body['items']:
                        if (not isinstance(row, dict) or set(row) != {'course_id', 'clazz_id'}
                                or any(not isinstance(v, str) or not re.fullmatch('[0-9]{1,32}', v)
                                       for v in row.values())):
                            raise ValueError()
                        items.add((row['course_id'], row['clazz_id']))
                except (ValueError, TypeError):
                    return JSONResponse({'error': 'invalid_batch_courses'}, status_code=400)
                result = await run_in_threadpool(continue_added, engine, items)
            else:
                # Reuse the same completion policy as the single-account panel.
                # Only the chosen course catalogue is read; no all-course totals.
                from course_completion import read_completion
                result = await run_in_threadpool(read_completion, engine,
                    request.query_params.get('course_id', ''),
                    request.query_params.get('clazz_id', ''), False, use_list_progress=False)
            return JSONResponse(result, headers={'Cache-Control': 'no-store'})
        except KeyError:
            return JSONResponse({'error': 'course_unavailable'}, status_code=404)
        except Exception:
            return JSONResponse({'error': 'course_read_failed'}, status_code=502)

    for action, methods in (('names', ['GET']), ('completion', ['GET']), ('activate', ['POST']),
                            ('continue', ['POST'])):
        application.add_api_route('/api/batch-courses/' + action, handle,
                                  methods=methods, include_in_schema=False)
        application.router.routes.insert(0, application.router.routes.pop())
