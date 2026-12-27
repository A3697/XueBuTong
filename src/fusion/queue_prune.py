"""Remove queued items without shifting the live runner's indices."""
from functools import wraps
from contextlib import nullcontext
import logging
import threading

KEY = 'integration.pending_queue_removals'


def identity(item):
    return [str(item.course.course_id), str(item.course.clazz_id), str(item.chapter_id), str(item.mode)]


def install(engine, store, state, blacklist=()):
    lock = threading.RLock()
    saved = store.get(KEY) or []
    pending = {tuple(value) for value in saved if isinstance(value, list) and len(value) == 4 and all(isinstance(v, str) for v in value)}
    active = None
    in_loop = False
    original_one, original_loop, original_payload = engine._run_one, engine._run_loop, engine.item_payload

    def persist(*, committed=False):
        snapshot = [list(value) for value in sorted(pending)]
        with getattr(store, '_lock', nullcontext()):
            data = getattr(store, '_data', store)
            existed = isinstance(data, dict) and KEY in data
            previous = store.get(KEY)
            try:
                store.set(KEY, snapshot)
                return
            except OSError as exc:
                transient = isinstance(exc, PermissionError) and getattr(exc, 'winerror', None) in (5, 32, 33)
                # Once a deletion marker was committed the removal is accepted.
                # A failure compacting the queue must retry the latest snapshot.
                if not (committed or transient) or store.get(KEY) != snapshot:
                    if isinstance(data, dict):
                        if existed:
                            data[KEY] = previous
                        else:
                            data.pop(KEY, None)
                    raise
                error = type(exc).__name__
        with state.lock:
            state.persistence_error = error
            state._queue_write_blocked = True
        logging.getLogger(__name__).warning('待移除列表尚未保存，将重试写入')

    def marked(item):return tuple(identity(item)) in pending
    def running():return in_loop or bool(engine._run_worker and engine._run_worker.is_alive())
    def cleanup():
        with lock:
            for index in range(len(engine.queue)-1, -1, -1):
                if marked(engine.queue[index]):engine.queue_remove(index)
            pending.clear()
            persist(committed=True)

    @wraps(original_one)
    def run_one(item, index, args):
        nonlocal active
        with lock:
            if marked(item):return
            active = item
        try:return original_one(item, index, args)
        finally:
            with lock:active = None

    @wraps(original_loop)
    def run_loop(*args, **kwargs):
        nonlocal in_loop
        with lock:in_loop = True
        try:return original_loop(*args, **kwargs)
        finally:
            with lock:
                in_loop = False
                # Stopping a worker with no removals must not require a writable store.
                if pending:
                    cleanup()

    @wraps(original_payload)
    def payload(item):
        value = original_payload(item)
        value['pending_removal'] = marked(item)
        return value

    def finish_removal(removed, previous):
        try:
            persist()
        except Exception:
            pending.clear()
            pending.update(previous)
            for item in engine.queue:
                if getattr(item, '_fusion_pending_removal', False) and not marked(item):
                    item._fusion_pending_removal = False
            raise
        deferred = running()
        if not deferred:cleanup()
        # Keep API indices stable until the worker exits; the panel hides marks.
        engine._emit_queue()
        result = {'removed': removed, 'deferred': deferred and removed > 0}
        if getattr(state, '_queue_write_blocked', False):
            result['save_pending'] = True
        return result

    def prune_completed():
        with lock:
            previous = pending.copy()
            removed = 0
            for index, item in enumerate(engine.queue):
                eligible = item.status in ('done', 'course_ended') or getattr(item, 'course_ended', False) is True
                if not eligible or marked(item):continue
                if item is active or (running() and index == getattr(engine, '_active_index', -1)):continue
                pending.add(tuple(identity(item)))
                item._fusion_pending_removal = True
                removed += 1
            return finish_removal(removed, previous)

    def readd_removed(course_id, clazz_id, mode):
        # Reuse a removed slot instead of shifting the worker's captured indices.
        # A fresh item also applies the currently selected task/homework mode.
        with lock:
            for index, item in enumerate(engine.queue):
                if identity(item)[:3] != [course_id, clazz_id, '0']:continue
                if not marked(item):
                    if item.mode == mode:return {'restored': True, 'index': index, 'already_queued': True}
                    continue
                if item is active or (running() and index == getattr(engine, '_active_index', -1)):continue
                key = tuple(identity(item))
                fresh = state.model_types['QueueItem'](course=item.course, chapter_id='0',
                    mode=mode, lazy=mode != 'homework' and engine.lazy_enabled())
                engine.queue[index] = fresh
                pending.discard(key)
                try:
                    persist();engine._emit_queue();engine.request_load(fresh)
                except Exception:
                    engine.queue[index] = item;pending.add(key)
                    persist();engine._emit_queue()
                    raise
                return {'restored': True, 'index': index}
            return {'restored': False}

    def prune(course_id, clazz_id):
        with lock:
            previous = pending.copy()
            removed = 0
            for index, item in enumerate(engine.queue):
                if str(item.course.course_id) != course_id or str(item.course.clazz_id) != clazz_id:continue
                if item is active or index == getattr(engine, '_active_index', -1):continue
                if item.status not in ('pending', 'ready', 'loading') or item.current_chapter_id or item.report is not None or item.lazy_report is not None:continue
                if any(v not in ('pending', 'ready', 'loading', 'empty') for v in item.chapter_state.values()):continue
                key = tuple(identity(item))
                if key not in pending:pending.add(key);removed += 1
                item._fusion_pending_removal = True
            return finish_removal(removed, previous)

    engine._run_one, engine._run_loop, engine.item_payload = run_one, run_loop, payload
    engine.prune_unstarted = prune
    engine.prune_completed = prune_completed
    engine.readd_removed = readd_removed
    # IntegrationState.restore_queue has already finished at this point.
    # Restored removals are applied before login or automatic run plans.
    with state.lock:
        cleanup()
        # A saved blacklist is authoritative even if the previous panel closed
        # between saving preferences and completing its HTTP prune request.
        for value in blacklist:
            if isinstance(value, str) and value.count(':') == 1:
                course_id, clazz_id = value.split(':')
                prune(course_id, clazz_id)
    return prune
