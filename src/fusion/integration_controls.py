"""Per-account run preferences shared by the local panel and OCS monitor."""
import hmac
import math
from contextlib import nullcontext

DEFAULTS={'beisu':1,'vgqtlv':85,'auto_submit':True,'ignore_progress':False}


class RunOptionsWriteError(RuntimeError):
    pass


class PlaybackConflict(RuntimeError):
    pass


SPEED_REVISION = 'integration.playback_revision'


def playback_revision(store):
    revision = store.get(SPEED_REVISION, 0)
    return revision if type(revision) is int and revision >= 0 else 0


def save_run_options(store, beisu, ignore_progress=None, *, expected_revision=None,
                     edit_speed=True, initialize=False):
    # KeyValueStore.set mutates _data before replacing the whole file. Stage
    # both settings under its RLock and commit via a single native write.
    keys = ('config.beisu', 'config.ignore_progress', SPEED_REVISION)
    with store._lock:
        revision = playback_revision(store)
        if (expected_revision is not None and
                (type(expected_revision) is not int or expected_revision != revision)):
            raise PlaybackConflict()
        if initialize and 'config.beisu' in store._data:
            raise PlaybackConflict()
        previous = {k: store._data[k] for k in keys if k in store._data}
        try:
            # Count explicit writes, including equal values. A delayed
            # compensating write must not mistake an ABA edit for its own.
            if edit_speed:
                revision += 1
                store._data[SPEED_REVISION] = revision
            if ignore_progress is None:
                store.set('config.beisu', beisu)
            else:
                if edit_speed:
                    store._data['config.beisu'] = beisu
                store.set('config.ignore_progress', ignore_progress)
            return revision
        except Exception as exc:
            # Restore only these keys. Other pending progress may not yet
            # exist on disk, so reloading the account would lose it.
            for key in keys:
                store._data.pop(key, None)
            store._data.update(previous)
            raise RunOptionsWriteError from exc


def run_options(store):
    with getattr(store, '_lock', nullcontext()):
        result={key:store.get('config.'+key,default) for key,default in DEFAULTS.items()}
        policy=store.get('config.fusion_answer_policy') or {}
    upload=policy.get('settings',{}).get('upload')
    if upload is not None:
        result['vgqtlv']=upload if type(upload) is int else 0 if upload=='force' else 100
        result['auto_submit']=type(upload) is int or upload=='force'
    return result

def submission_summary(store):
    policy=store.get('config.fusion_answer_policy') or {}
    upload=policy.get('settings',{}).get('upload')
    return {'managed':upload is not None,'upload':upload,
            'applies':'next_test','source':'main_window'}

def _offload_course_progress(application, engine):
    """Keep the native GET route and its authentication, validation and response model."""
    import asyncio
    from functools import wraps
    from starlette.concurrency import run_in_threadpool

    if not callable(getattr(engine, 'course_progress', None)):
        return
    for entry in application.router.routes:
        # The bundled FastAPI includes the native router through a route context.
        contexts = getattr(entry, 'effective_route_contexts', None)
        for route in contexts() if callable(contexts) else (entry,):
            if getattr(route, 'path', '') != '/api/progress' or route.methods != {'GET'}:
                continue
            dependency = route.dependant
            if getattr(dependency.call, '_fusion_progress_worker', False):
                return
            gate = asyncio.Lock()

            @wraps(dependency.call)
            async def progress(refresh=False):
                # Keep this engine's reads in order, including after a cancelled
                # request. A synchronous Session call cannot be forcibly stopped.
                async with gate:
                    work = asyncio.create_task(run_in_threadpool(engine.course_progress, refresh=refresh))
                    try:
                        courses = await asyncio.shield(work)
                    except asyncio.CancelledError:
                        await asyncio.gather(work, return_exceptions=True)
                        raise
                    except Exception as exc:
                        return {'courses': {}, 'error': f'{type(exc).__name__}: {exc}'}
                    return {'courses': courses, 'error': ''}

            progress._fusion_progress_worker = True
            dependency.call = progress
            return


def install_routes(application, *, token, host, port, store, state=None):
    from starlette.requests import Request
    from starlette.responses import JSONResponse
    canonical=f'http://{host}:{port}'
    def options_response(status=200):
        with store._lock:
            result = run_options(store)
            revision = playback_revision(store)
        if status == 503:
            result = {'error':'run_options_save_failed',
                'detail':'执行设置未保存，仍使用原设置，请稍后重试。','options':result}
        elif status == 409:
            result = {'error':'playback_conflict',
                'detail':'其他窗口已更新倍速，请核对当前设置。','options':result}
        return JSONResponse(result, status_code=status, headers={
            'Cache-Control':'no-store', 'X-Playback-Revision':str(revision)})

    def authorized(request):
        values=request.headers.getlist('x-token')
        hosts=request.headers.getlist('host')
        origins=request.headers.getlist('origin')
        return (len(values)==1 and hmac.compare_digest(values[0].encode(),token.encode())
                and hosts==[f'{host}:{port}']
                and (not origins or origins==[canonical]))
    async def handle(request: Request):
        if not authorized(request):
            return JSONResponse({'error':'local_auth_failed'},status_code=403)
        if request.method=='PUT':
            try:
                raw=await request.body()
                if len(raw)>4096:raise ValueError()
                import json
                body=json.loads(raw)
                if not isinstance(body,dict):raise ValueError()
                result={}
                for key,default in DEFAULTS.items():
                    value=body.get(key,store.get('config.'+key,default))
                    if isinstance(default,bool):
                        if type(value) is not bool:raise ValueError()
                    elif type(value) not in (int,float) or not math.isfinite(value) or not (1<=value<=1000 if key=='beisu' else 0<=value<=100):raise ValueError()
                    result[key]=value
                save_run_options(store, result['beisu'], result['ignore_progress'],
                    edit_speed='beisu' in body, expected_revision=body.get('expected_revision'))
            except PlaybackConflict:
                return options_response(409)
            except RunOptionsWriteError:
                return options_response(503)
            except (ValueError,TypeError,KeyError,UnicodeError,OverflowError):
                return JSONResponse({'error':'run_options_invalid'},status_code=400)
            if state is not None and 'beisu' in body:
                # The main monitor ignores repeated progress revisions.
                state._changed()
        return options_response()
    application.add_api_route('/api/integration/run-options',handle,methods=['GET','PUT'],include_in_schema=False)
    route=application.router.routes.pop();application.router.routes.insert(0,route)

    async def playback(request: Request):
        if not authorized(request):
            return JSONResponse({'error':'local_auth_failed'},status_code=403)
        if state is None:
            return JSONResponse({'error':'integration_state_unavailable'},status_code=503)
        if request.method=='PUT':
            try:
                raw=await request.body()
                if len(raw)>4096:raise ValueError()
                import json
                body=json.loads(raw)
                if (not isinstance(body,dict) or set(body)-{'beisu','expected_revision','initialize'}
                        or type(body.get('initialize', False)) is not bool):
                    raise ValueError()
                result=state.set_playback(body['beisu'], expected_revision=body.get('expected_revision'),
                    initialize=body.get('initialize',False))
            except PlaybackConflict:
                return options_response(409)
            except RunOptionsWriteError:
                return options_response(503)
            except (ValueError,TypeError,KeyError,UnicodeError):
                return JSONResponse({'error':'playback_invalid'},status_code=400)
        else:
            result=state.playback()
        return JSONResponse(result,headers={'Cache-Control':'no-store'})

    async def monitor_progress(request: Request):
        if not authorized(request):
            return JSONResponse({'error':'local_auth_failed'},status_code=403)
        if state is None:
            return JSONResponse({'error':'integration_state_unavailable'},status_code=503)
        return JSONResponse(state.monitor_progress(),headers={'Cache-Control':'no-store'})

    async def homeworks(request: Request):
        if not authorized(request):
            return JSONResponse({'error':'local_auth_failed'},status_code=403)
        if state is None:
            return JSONResponse({'error':'integration_state_unavailable'},status_code=503)
        try:
            index=int(request.path_params['index'])
        except (KeyError,ValueError,TypeError):
            return JSONResponse({'error':'queue_index_invalid'},status_code=400)
        try:
            result=state.homework_tasks(index)
        except IndexError:
            return JSONResponse({'error':'queue_item_unavailable'},status_code=404)
        return JSONResponse(result,headers={'Cache-Control':'no-store'})

    async def completion(request: Request):
        if not authorized(request):
            return JSONResponse({'error':'local_auth_failed'},status_code=403)
        if state is None:
            return JSONResponse({'error':'integration_state_unavailable'},status_code=503)
        from starlette.concurrency import run_in_threadpool
        from course_completion import read_completion
        try:
            result = await run_in_threadpool(read_completion, state.engine,
                request.query_params.get('course_id',''), request.query_params.get('clazz_id',''),
                request.query_params.get('homework') == '1')
        except KeyError:
            return JSONResponse({'error':'course_unavailable'},status_code=404)
        except Exception:
            return JSONResponse({'error':'course_progress_unavailable'},status_code=502)
        return JSONResponse(result,headers={'Cache-Control':'no-store'})

    def removal_failed():
        return JSONResponse({'error':'queue_save_failed',
            'detail':'队列修改未保存，已保留原状态。请检查可用空间和文件占用。'},status_code=503)

    async def prune_pending(request: Request):
        if not authorized(request):
            return JSONResponse({'error':'local_auth_failed'},status_code=403)
        if state is None:
            return JSONResponse({'error':'integration_state_unavailable'},status_code=503)
        try:
            body=await request.json()
            if not isinstance(body,dict) or set(body)!={'course_id','clazz_id'} or any(not isinstance(v,str) or len(v)>128 for v in body.values()):
                raise ValueError()
        except (ValueError,TypeError):
            return JSONResponse({'error':'course_invalid'},status_code=400)
        try:
            result=state.engine.prune_unstarted(body['course_id'],body['clazz_id'])
        except OSError:
            return removal_failed()
        return JSONResponse(result,headers={'Cache-Control':'no-store'})

    async def answer_policy(request: Request):
        if not authorized(request):
            return JSONResponse({'error':'local_auth_failed'},status_code=403)
        from answer_policy import KEY, validate
        try:
            raw = await request.body()
            if len(raw) > 131072:
                raise ValueError('too_large')
            import json
            policy = validate(json.loads(raw))
            store.set(KEY, policy)
            if state is not None:
                state.engine._emit_fn({'type':'integration.submission-settings',
                                      'payload':submission_summary(store)})
        except (ValueError, TypeError, KeyError, UnicodeError):
            return JSONResponse({'error':'answer_policy_invalid'},status_code=400)
        return JSONResponse({'saved':True},headers={'Cache-Control':'no-store'})

    async def prune_completed(request: Request):
        if not authorized(request):
            return JSONResponse({'error':'local_auth_failed'},status_code=403)
        if state is None:
            return JSONResponse({'error':'integration_state_unavailable'},status_code=503)
        try:
            result=state.engine.prune_completed()
        except OSError:
            return removal_failed()
        return JSONResponse(result,headers={'Cache-Control':'no-store'})

    async def readd_removed(request: Request):
        if not authorized(request):
            return JSONResponse({'error':'local_auth_failed'},status_code=403)
        if state is None:
            return JSONResponse({'error':'integration_state_unavailable'},status_code=503)
        try:
            body=await request.json()
            if (not isinstance(body,dict) or set(body)!={'course_id','clazz_id','mode'} or
                    any(not isinstance(body[k],str) or not body[k] or len(body[k])>128 for k in ('course_id','clazz_id')) or
                    body['mode'] not in ('task','homework','both')):
                raise ValueError()
        except (ValueError,TypeError):
            return JSONResponse({'error':'course_invalid'},status_code=400)
        try:
            result=state.engine.readd_removed(body['course_id'],body['clazz_id'],body['mode'])
        except OSError:
            return removal_failed()
        return JSONResponse(result,headers={'Cache-Control':'no-store'})

    async def cancel_recovery(request: Request):
        if not authorized(request):
            return JSONResponse({'error':'local_auth_failed'},status_code=403)
        if state is not None:
            cancel = getattr(state.engine, '_fusion_cancel_recovery', None)
            if cancel:
                cancel()
            state.engine._emit_fn({'type':'integration.recovery-cancel','payload':{}})
        return JSONResponse({'cancelled':True},headers={'Cache-Control':'no-store'})

    async def submission(request: Request):
        if not authorized(request):
            return JSONResponse({'error':'local_auth_failed'},status_code=403)
        return JSONResponse(submission_summary(store),headers={'Cache-Control':'no-store'})

    async def resume_recovery(request: Request):
        if not authorized(request):
            return JSONResponse({'error':'local_auth_failed'},status_code=403)
        if state is not None:
            state.engine._emit_fn({'type':'integration.recovery-resume','payload':{}})
        return JSONResponse({'resumed':True},headers={'Cache-Control':'no-store'})

    for path,handler,methods in (
            ('/api/integration/recovery/resume',resume_recovery,['POST']),
            ('/api/integration/recovery/cancel',cancel_recovery,['POST']),
            ('/api/integration/queue/prune-pending',prune_pending,['POST']),
            ('/api/integration/queue/prune-completed',prune_completed,['POST']),
            ('/api/integration/queue/readd-removed',readd_removed,['POST']),
            ('/api/integration/answer-policy',answer_policy,['PUT']),
            ('/api/integration/submission-settings',submission,['GET']),
            ('/api/integration/course-completion',completion,['GET']),
            ('/api/integration/playback',playback,['GET','PUT']),
            ('/api/integration/monitor-progress',monitor_progress,['GET']),
            ('/api/integration/queue/{index}/homeworks',homeworks,['GET'])):
        application.add_api_route(path,handler,methods=methods,include_in_schema=False)
        route=application.router.routes.pop();application.router.routes.insert(0,route)
    _offload_course_progress(application, getattr(state, 'engine', None))
