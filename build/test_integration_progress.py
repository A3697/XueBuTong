"""Offline evidence aggregation tests. No engine login, HTTP, or real user data."""
import copy
from dataclasses import dataclass, field
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'src' / 'fusion'))
from integration_state import IntegrationState, QUEUE_KEY, _item_key


@dataclass
class Course:
    course_id: str = 'course'
    clazz_id: str = 'class'
    name: str = 'Synthetic course'


@dataclass
class Chapter:
    chapter_id: str = 'c'
    jobcount: int = 2
    finishcount: int = 0


@dataclass
class Task:
    name: str = 'Synthetic task'
    chapter_id: str = 'c'
    index: int = 0
    task_type: str = 'video'
    finished: bool = False
    extra: dict = field(default_factory=dict)


@dataclass
class Item:
    course: Course = field(default_factory=Course)
    chapter_id: str = '0'
    mode: str = 'task'
    lazy: bool = True
    status: str = 'done'
    chapters: list = field(default_factory=list)
    chapter_state: dict = field(default_factory=lambda: {'c': 'done'})
    chapter_points: dict = field(default_factory=dict)
    tasks: list = field(default_factory=list)
    homeworks: list = field(default_factory=list)


class Store:
    def __init__(self):
        self.data = {}

    def get(self, key, default=None):
        return copy.deepcopy(self.data.get(key, default))

    def set(self, key, value):
        self.data[key] = copy.deepcopy(value)


class Engine:
    def __init__(self, items, store):
        self.queue, self.store = items, store
        self.logged_in = False
        self._emit_fn = lambda event: None

    def cache_chapter_points(self, item, cid, points):
        self.store.set('engine.chapter_cache.course.class', {
            str(cid): [{'name': task.name, 'type': task.task_type, 'done': task.finished} for task in points]
        })
        return 'original-result'


MODELS = {'Course': Course, 'TaskPoint': Task, 'QueueItem': Item, 'Chapter': Chapter}


def adapter(items, store=None):
    store = store or Store()
    engine = Engine(items, store)
    return IntegrationState(engine, store, model_types=MODELS, instrument_video=False)


def event(state, status, index=1, chapter='c'):
    state.observe({'type': 'task.event', 'payload': {
        'queue_index': 0, 'chapter_id': chapter, 'index': index, 'status': status
    }})


class ProgressTests(unittest.TestCase):
    def test_multi_chapter_projection_keeps_evidence_and_status_scoped_to_each_chapter(self):
        first = [Task(chapter_id='a', name='Repeated', finished=True, extra={'completion_verified': True})]
        second = [Task(chapter_id='b', name='Repeated'), Task(chapter_id='b', name='Second')]
        item = Item(chapters=[Chapter('a', 1), Chapter('b', 2)], tasks=second, chapter_points={'a': first, 'b': second})
        state = adapter([item])
        event(state, 'server_done', 0, 'a')
        event(state, 'running', 0, 'b')
        event(state, 'failed', 1, 'b')
        def row(cid, index, name='Repeated'):
            return {'chapter_id': cid, 'index': index, 'name': name, 'type': 'video'}
        for instance in (state, adapter([], state.store)):
            response = instance.task_payload(0, {'tasks': [row('a', 0), row('b', 1), row('b', 2, 'Second')]})
            tasks = response['tasks']
            self.assertEqual([r['index'] for r in tasks], [0, 0, 1])
            self.assertEqual([r['completion_verified'] for r in tasks], [True, False, False])
            self.assertEqual([r['server_done'] for r in tasks], [True, False, False])
            self.assertEqual([r['status'] for r in tasks], ['server_done', 'running' if instance is state else 'ready', 'failed'])
            sparse = instance.task_payload(0, {'tasks': [row('b', 1, 'Second')]})['tasks'][0]
            self.assertEqual((sparse['index'], sparse['status']), (1, 'failed'))

    def test_partial_chapter_offsets_match_only_the_corresponding_task(self):
        first = [Task(chapter_id='a', name='Prior', finished=True)]
        second = [Task(chapter_id='b', name='B'+str(i), finished=i == 1) for i in range(3)]
        item = Item(chapters=[Chapter('a', 1), Chapter('b', 3)], tasks=second, chapter_points={'a': first, 'b': second})
        state = adapter([item])
        event(state, 'server_done', 0, 'a')
        for i, status in enumerate(('running', 'server_done', 'failed')):
            event(state, status, i, 'b')
        for instance in (state, adapter([], state.store)):
            statuses = ['running' if instance is state else 'ready', 'server_done', 'failed']
            for selected, offsets in [([0,1], [1,2]), ([1,2], [2,3]), ([1,2], [1,2]), ([0,2], [0,1])]:
                with self.subTest(selected=selected, offsets=offsets, restored=instance is not state):
                    rows = [{'chapter_id': 'a', 'index': 0, 'name': 'Prior', 'type': 'video'}]
                    rows.extend({'chapter_id': 'b', 'index': j, 'name': 'B'+str(i), 'type': 'video'}
                                for i, j in zip(selected, offsets))
                    result = instance.task_payload(0, {'tasks': rows})['tasks']
                    self.assertEqual((result[0]['index'], result[0]['status']), (0, 'server_done'))
                    self.assertEqual([(r['index'], r['status'], r['server_done']) for r in result[1:]],
                                     [(i, statuses[i], i == 1) for i in selected])

    def test_unmatched_partial_rows_do_not_borrow_completion_from_other_tasks(self):
        points = [Task(name='Done', finished=True), Task(name='Same'), Task(name='Same')]
        state = adapter([Item(tasks=points, chapter_points={'c': points})])
        event(state, 'server_done', 0)
        for name in ('Missing', 'Same'):
            row = {'chapter_id': 'c', 'index': 0, 'name': name, 'type': 'video', 'status': 'pending'}
            result = state.task_payload(0, {'tasks': [row]})['tasks'][0]
            self.assertEqual(result['status'], 'pending')
            self.assertNotIn('completion_verified', result)
            self.assertNotIn('server_done', result)

    def test_flat_queue_keeps_global_indices_and_uses_event_chapter(self):
        points = [Task(chapter_id=cid, name='Repeated') for cid in ('a','b')]
        state = adapter([Item(lazy=False, tasks=points)])
        event(state, 'server_done', 0, 'a')
        event(state, 'running', 1, 'b')
        rows = [{'index': i, 'chapter_id': '', 'name': 'Repeated', 'type': 'video'} for i in range(2)]
        result = state.task_payload(0, {'tasks': rows})['tasks']
        self.assertEqual([(r['index'], r['status']) for r in result], [(0, 'server_done'), (1, 'running')])

    def test_resources_keep_positions_but_do_not_inflate_task_progress(self):
        tasks=[Task(task_type='image_resource',finished=True,extra={'is_job':False}),
               Task(name='Video',index=1,finished=True),
               Task(task_type='attachment_resource',index=2,finished=True,extra={'is_job':False})]
        item=Item(chapters=[Chapter(jobcount=1)],chapter_points={'c':tasks})
        state=adapter([item])
        event(state,'server_done',0);event(state,'server_done',1);event(state,'server_done',2)
        self.assertEqual(state._queue_progress()['task_total'],1)
        self.assertEqual(state._queue_progress()['task_done'],1)
        self.assertEqual(state._task_states[_item_key(item)]['c:0'],'resource')
        payload=state.task_payload(0,{'chapters':[{'id':'c','tasks':[{'name':t.name,'type':t.task_type,'done':True} for t in tasks]}]})
        rows=payload['chapters'][0]['tasks']
        self.assertEqual([r['index'] for r in rows],[0,1,2]);self.assertEqual(rows[0]['status'],'resource')
        self.assertFalse(rows[0]['done']);self.assertFalse(rows[0]['server_done'])
        restored=adapter([],state.store)
        self.assertEqual(restored._queue_progress()['task_total'],1)
        self.assertEqual(restored._queue_progress()['task_done'],1)
        self.assertEqual(state._completed_scan_chapters(item,item.chapters),{'c'})

    def test_scan_skip_requires_enough_actual_jobs_before_and_after_restore(self):
        for kind in ('image_resource', 'attachment_resource', 'document', 'image', 'attachment'):
            jobs = 3 if kind.endswith('_resource') else 4
            for count in (3, 4):
                with self.subTest(kind=kind, catalogue=count):
                    tasks = [Task(finished=True) for _ in range(3)] + [Task(task_type=kind, finished=True)]
                    item = Item(chapters=[Chapter(jobcount=count)], chapter_points={'c': tasks})
                    state = adapter([item])
                    for i in range(len(tasks)):
                        event(state, 'server_done', i)
                    for current in (state, adapter([], state.store)):
                        course = current.engine.queue[0]
                        progress = current._queue_progress()
                        self.assertEqual((progress['task_done'], progress['task_total']), (jobs, max(count, jobs)))
                        self.assertEqual(current._completed_scan_chapters(course, course.chapters),
                                         {'c'} if jobs >= count else set())

    def test_resources_in_direct_task_lists_do_not_count_as_completed_tasks(self):
        item=Item(lazy=False,tasks=[Task(task_type='image_resource',finished=True),Task()])
        state=adapter([item]);progress=state._queue_progress()
        self.assertEqual(progress['task_total'],1);self.assertEqual(progress['task_done'],0)

    def test_manual_result_stays_unfinished_across_reconcile_and_restart(self):
        for kind in ('discussion','survey','workid','homework','image','attachment'):
            with self.subTest(kind=kind):
                task=Task(task_type=kind,extra={'is_job':True,'job_id':'manual-task'})
                item=Item(chapters=[Chapter(jobcount=1)],chapter_points={'c':[task]})
                state=adapter([item])
                state.observe({'type':'task.event','payload':{'queue_index':0,'chapter_id':'c',
                    'index':0,'status':'partial','message':'待人工处理：需要音频或本人材料'}})
                state.observe({'type':'queue.item','payload':{'index':0}})
                self.assertEqual(item.chapter_state['c'],'manual')
                self.assertNotEqual(item.status,'done')
                self.assertEqual(state._queue_progress()['task_done'],0)
                restored=adapter([],state.store)
                self.assertEqual(restored._queue_progress()['task_done'],0)
                cache=state.store.get('engine.chapter_cache.course.class')['c'][0]
                self.assertEqual(cache['status'],'manual');self.assertFalse(cache['done'])

    def test_multiple_cards_use_scheduler_positions_not_repeated_card_indexes(self):
        tasks = [Task(finished=True), Task(index=0, task_type='work', extra={'is_job': False})]
        state = adapter([Item(chapters=[Chapter()], chapter_points={'c': tasks})])
        event(state, 'skipped', index=0)
        event(state, 'partial', index=1)
        saved = state.store.get(QUEUE_KEY)['items'][0]['chapter_points']['c']
        self.assertEqual([r['index'] for r in saved], [0, 1])
        self.assertEqual(state._queue_progress()['task_done'], 1)
        restored = adapter([], state.store)
        rows = state.store.get('engine.chapter_cache.course.class')['c']
        self.assertEqual([r['status'] for r in rows], ['skipped', 'partial'])
        self.assertFalse(rows[1]['done'])
        self.assertEqual(restored._queue_progress()['task_done'], 1)

    def test_confirmed_quiz_survives_reparse_skip_save_and_restart(self):
        quiz = Task(task_type='work', finished=True, extra={'is_job': False, 'job_id': 'quiz-1', 'completion_verified': True})
        item = Item(chapters=[Chapter(jobcount=1)], chapter_points={'c': [quiz]})
        state = adapter([item])
        event(state, 'ok', index=0)
        fresh = Task(task_type='work', finished=True, extra={'is_job': False, 'job_id': 'quiz-1'})
        item.chapter_points['c'] = [fresh]
        state.engine.cache_chapter_points(item, 'c', [fresh])
        event(state, 'skipped', index=0)
        self.assertTrue(fresh.extra['completion_verified'])
        restored = adapter([], state.store)
        cache = state.store.get('engine.chapter_cache.course.class')['c'][0]
        self.assertTrue(cache['completion_verified'])
        self.assertTrue(cache['done'])
        self.assertEqual(restored._queue_progress()['task_done'], 1)

    def test_confirmation_never_transfers_to_replaced_same_title_quiz(self):
        old = Task(task_type='work', extra={'is_job': False, 'job_id': 'old', 'completion_verified': True})
        item = Item(chapters=[Chapter(jobcount=1)], chapter_points={'c': [old]})
        state = adapter([item])
        event(state, 'ok', index=0)
        fresh = Task(task_type='work', extra={'is_job': False, 'job_id': 'replacement'})
        item.chapter_points['c'] = [fresh]
        state.engine.cache_chapter_points(item, 'c', [fresh])
        event(state, 'skipped', index=0)
        self.assertFalse(fresh.extra.get('completion_verified', False))
        self.assertFalse(state.store.get('engine.chapter_cache.course.class')['c'][0]['completion_verified'])

    def test_negative_result_clears_old_confirmation_in_cache_and_snapshot(self):
        quiz = Task(task_type='work', extra={'is_job': False, 'job_id': 'quiz', 'completion_verified': True})
        item = Item(chapters=[Chapter(jobcount=1)], chapter_points={'c': [quiz]})
        state = adapter([item])
        event(state, 'ok', index=0)
        event(state, 'partial', index=0)
        restored = adapter([], state.store)
        row = state.store.get('engine.chapter_cache.course.class')['c'][0]
        self.assertFalse(row['completion_verified'])
        self.assertFalse(row['done'])
        self.assertEqual(restored._queue_progress()['task_done'], 0)

    def test_loading_one_chapter_preserves_other_restored_summaries(self):
        item = Item(chapter_points={'c': [Task(extra={'completion_verified': True})],
                                   'other': [Task(chapter_id='other', extra={'completion_verified': True})]})
        state = adapter([item])
        state.save_queue()
        restored = adapter([], state.store)
        restored.engine.queue[0].chapter_points = {'other': [Task(chapter_id='other')]}
        restored.save_queue()
        self.assertIn('c', state.store.get(QUEUE_KEY)['items'][0]['chapter_points'])
        self.assertTrue(state.store.get(QUEUE_KEY)['items'][0]['chapter_points']['c'][0]['completion_verified'])

    def test_legacy_duplicate_indexes_are_migrated_by_list_order(self):
        state = adapter([Item(chapter_points={'c': [Task(finished=True), Task(task_type='work')]})])
        event(state, 'skipped', index=0)
        event(state, 'partial', index=1)
        saved = state.store.get(QUEUE_KEY)
        saved['items'][0]['chapter_points']['c'][1]['index'] = 0
        state.store.set(QUEUE_KEY, saved)
        restored = adapter([], state.store)
        self.assertEqual([r['index'] for r in restored._summaries[_item_key(restored.engine.queue[0])]['chapter_points']['c']], [0, 1])
        self.assertEqual(state.store.get('engine.chapter_cache.course.class')['c'][1]['status'], 'partial')

    def test_homework_only_does_not_retry_unrelated_chapter_quiz_cache(self):
        item=Item(mode='homework',status='done',tasks=[])
        item._fusion_homework_loaded=True
        store=Store()
        store.set('config.fusion_answer_policy',{'settings':{'work-when-no-job':True}})
        store.set('engine.chapter_cache.course.class',{'c':[{'type':'work','index':0,'done':False,'completion_verified':False}]})
        state=adapter([item],store)
        state._reconcile_completion(item)
        self.assertEqual(state._retry_chapters(item),{})
        self.assertEqual(item.status,'done')

    def test_explicit_empty_homework_is_complete_but_unloaded_is_unknown(self):
        item=Item(mode='homework',tasks=[])
        state=adapter([item])
        self.assertFalse(state._queue_progress()['task_counts_complete'])
        item._fusion_homework_loaded=True
        state._summaries[_item_key(item)]={'tasks':[{'finished':True,'server_done':True}]}
        self.assertTrue(state._queue_progress()['task_counts_complete'])
        self.assertEqual(state._queue_progress()['course_done'],1)
        self.assertEqual(state._queue_progress()['task_total'],0)
        item._fusion_homework_loaded=False
        self.assertFalse(state._queue_progress()['task_counts_complete'])

    def test_deferred_homework_keeps_known_progress_until_its_catalogue_is_read(self):
        current = Item(chapters=[Chapter(jobcount=778, finishcount=96)])
        added = Item(mode='homework', status='loading')
        removed = Item(mode='homework', status='loading')
        removed._fusion_pending_removal = True
        state = adapter([current, added, removed])
        state._summaries[_item_key(added)] = {'tasks': [{'finished': True, 'server_done': True}]}
        for label, status, reading in [('waiting', 'loading', False), ('loading', 'loading', True),
                                       ('failed', 'failed', False)]:
            with self.subTest(state=label):
                added.status = status
                added._fusion_homework_loading = reading
                added.error = 'fixture'
                response = state.task_payload(1, {'tasks': [{'name': 'obsolete'}]})
                self.assertEqual((response['homework_state'], response['tasks']), (label, []))
                if label == 'failed':
                    self.assertEqual(response['error'], 'fixture')
                p = state.monitor_progress()['queue']
                self.assertEqual((p['course_total'], p['unknown_course_count']), (2, 1))
                self.assertEqual((p['task_done'], p['known_task_total']), (96, 778))
                self.assertFalse(p['task_counts_complete'])
                self.assertIsNone(p['task_total'])
                self.assertIsNone(p['task_percent'])
        added._fusion_homework_loaded = True
        added.status, added.error = 'ready', ''
        added.tasks = [Task(task_type='homework', chapter_id='homework')]
        response = state.task_payload(1, {'tasks': [{'name': 'Synthetic task', 'type': 'homework'}]})
        self.assertEqual((response['homework_state'], len(response['tasks'])), ('ready', 1))
        p = state.monitor_progress()['queue']
        self.assertEqual((p['task_done'], p['task_total'], p['unknown_course_count']), (96, 779, 0))
        self.assertTrue(p['restore_ready'])

    def test_mixed_course_waiting_for_homework_retains_chapter_evidence(self):
        item = Item(mode='both', chapters=[Chapter(jobcount=2, finishcount=2)])
        state = adapter([item])
        state._summaries[_item_key(item)] = {'homeworks': [{'finished': True}]}
        self.assertEqual(state.homework_tasks(0), {'mode': 'both', 'tasks': [], 'homework_state': 'waiting'})
        p = state._queue_progress()
        self.assertEqual((p['task_done'], p['known_task_total'], p['unknown_course_count']), (2, 2, 1))
        self.assertIsNone(p['task_total'])
        item._fusion_homework_loaded = True
        self.assertEqual(state.homework_tasks(0)['homework_state'], 'empty')
        self.assertEqual(state._queue_progress()['task_total'], 2)

    def test_pending_reload_does_not_report_previous_empty_or_old_answers(self):
        item = Item(mode='homework', status='done')
        item._fusion_homework_loaded = True
        state = adapter([item])
        self.assertEqual(state.task_payload(0, {})['homework_state'], 'empty')
        item._fusion_homework_request_epoch = 0
        state.engine._load_pending = {id(item): True}
        self.assertEqual(state.task_payload(0, {})['homework_state'], 'waiting')
        self.assertFalse(state._queue_progress()['task_counts_complete'])
        key = _item_key(item)
        state._task_states[key] = {'homework:0': 'ok'}
        state._fresh_task_states.add((key, 'homework:0'))
        item._fusion_homework_loading = True
        state.observe({'type': 'queue.item', 'payload': {'index': 0}})
        item._fusion_homework_loading = False
        state.engine._load_pending.clear()
        item.tasks = [Task(task_type='homework', chapter_id='homework')]
        item.status = 'ready'
        state.observe({'type': 'queue.item', 'payload': {'index': 0}})
        self.assertNotIn((key, 'homework:0'), state._fresh_task_states)
        self.assertEqual(state._queue_progress()['task_done'], 0)

    def test_partial_event_overrides_full_item_chapter_and_old_platform_snapshot(self):
        tasks = [Task(finished=True), Task(index=1, task_type='work', finished=True,
                                         extra={'completion_verified': True})]
        state = adapter([Item(chapters=[Chapter(finishcount=2)], chapter_points={'c': tasks})])
        event(state, 'partial')
        self.assertEqual(state._queue_progress()['task_done'], 1)
        self.assertEqual(state._queue_progress()['task_total'], 2)
        self.assertEqual(state._queue_progress()['task_percent'], 50)
        self.assertEqual(state._queue_progress()['course_done'], 0)
        event(state, 'failed')
        self.assertEqual(state._queue_progress()['task_done'], 1)

    def test_successful_run_and_chapter_flags_are_not_completion_evidence(self):
        item = Item(chapters=[Chapter()], chapter_points={'c': [Task(), Task(index=1, task_type='work')]})
        state = adapter([item])
        self.assertEqual(state._queue_progress()['task_done'], 0)
        self.assertEqual(state._queue_progress()['course_done'], 0)
        item.chapter_points = {}
        self.assertEqual(state._queue_progress()['task_done'], 0)

    def test_events_for_unloaded_child_still_override_catalogue_totals(self):
        state = adapter([Item(chapters=[Chapter(finishcount=2)], chapter_points={'c': [Task(finished=True)]})])
        event(state, 'partial')
        self.assertEqual(state._queue_progress()['task_done'], 1)

    def test_smaller_catalogue_jobcount_cannot_hide_a_partial_child(self):
        tasks = [Task(finished=True), Task(index=1, task_type='work')]
        state = adapter([Item(chapters=[Chapter(jobcount=1, finishcount=1)], chapter_points={'c': tasks})])
        event(state, 'partial')
        progress = state._queue_progress()
        self.assertEqual(progress['task_total'], 2)
        self.assertEqual(progress['task_done'], 1)
        self.assertEqual(progress['task_percent'], 50)
        self.assertEqual(progress['course_done'], 0)

    def test_flat_and_homework_progress_do_not_use_item_done(self):
        for mode in ('task', 'homework'):
            with self.subTest(mode=mode):
                state = adapter([Item(mode=mode, lazy=False, tasks=[Task(task_type='work')])])
                event(state, 'partial', index=0, chapter='homework' if mode == 'homework' else 'c')
                self.assertEqual(state._queue_progress()['task_done'], 0)
                self.assertEqual(state._queue_progress()['course_done'], 0)

    def test_both_mode_requires_confirmed_homework_too(self):
        homework = Task(task_type='homework')
        state = adapter([Item(mode='both', chapters=[Chapter(jobcount=1, finishcount=1)],
                              chapter_points={'c': [Task(finished=True)]}, homeworks=[homework])])
        event(state, 'partial', index=0, chapter='homework')
        self.assertEqual(state._queue_progress()['task_done'], 1)
        self.assertEqual(state._queue_progress()['task_total'], 2)
        self.assertEqual(state._queue_progress()['course_done'], 0)
        homework.extra['completion_verified'] = True
        event(state, 'ok', index=0, chapter='homework')
        self.assertEqual(state._queue_progress()['course_done'], 1)
        self.assertTrue(state.homework_tasks(0)['tasks'][0]['completion_verified'])

    def test_video_local_skip_survives_but_old_quiz_ok_needs_proof(self):
        quiz = Task(index=1, task_type='work')
        state = adapter([Item(chapters=[Chapter()], chapter_points={'c': [Task(), quiz]})])
        key = _item_key(state.engine.queue[0])
        state._task_states[key] = {'c:0': 'skipped', 'c:1': 'ok'}
        self.assertEqual(state._queue_progress()['task_done'], 1)
        quiz.finished = True
        self.assertEqual(state._queue_progress()['task_done'], 2, 'Real platform finished remains authoritative')
        quiz.finished = False
        quiz.extra['isPassed'] = True
        self.assertEqual(state._queue_progress()['task_done'], 2)
        quiz.extra = {'completion_verified': True}
        self.assertEqual(state._queue_progress()['task_done'], 2)

    def test_current_ok_is_evidence_but_legacy_restored_ok_is_not(self):
        state = adapter([Item(chapters=[Chapter(jobcount=1)], chapter_points={'c': [Task(task_type='work')]})])
        event(state, 'ok', index=0)
        self.assertEqual(state._queue_progress()['task_done'], 1)
        restored = adapter([], state.store)
        self.assertEqual(restored._queue_progress()['task_done'], 0)
        cache = state.store.get('engine.chapter_cache.course.class')['c'][0]
        self.assertFalse(cache['done'])

    def test_summary_and_standard_cache_keep_verified_marker_without_erasing_history(self):
        tasks = [Task(), Task(index=1, task_type='work', extra={'completion_verified': True})]
        store = Store()
        history = {'video': {'done': True}, 'old-quiz': {'done': True}}
        store.set('task.progress', history)
        state = adapter([Item(chapters=[Chapter()], chapter_points={'c': tasks})], store)
        event(state, 'skipped', index=0)
        event(state, 'ok', index=1)
        result = state.engine.cache_chapter_points(state.engine.queue[0], 'c', tasks)
        self.assertEqual(result, 'original-result')
        self.assertTrue(store.get('engine.chapter_cache.course.class')['c'][1]['completion_verified'])
        self.assertTrue(store.get(QUEUE_KEY)['items'][0]['chapter_points']['c'][1]['completion_verified'])
        restored = adapter([], store)
        self.assertEqual(restored._queue_progress()['task_done'], 2)
        cache = store.get('engine.chapter_cache.course.class')['c']
        self.assertTrue(cache[0]['done'])
        self.assertTrue(cache[1]['done'])
        self.assertTrue(cache[1]['completion_verified'])
        self.assertEqual(store.get('task.progress'), history)

    def test_unknown_counts_do_not_become_full_course_progress(self):
        state = adapter([Item(status='done')])
        progress = state._queue_progress()
        self.assertIsNone(progress['task_total'])
        self.assertIsNone(progress['course_done'])
        self.assertFalse(progress['course_counts_complete'])

    def test_optional_parser_finished_is_not_relabelled_as_server_confirmation(self):
        task = Task(task_type='work', finished=True, extra={'is_job': False})
        state = adapter([Item(chapters=[Chapter(jobcount=1)], chapter_points={'c': [task]})])
        state.engine.cache_chapter_points(state.engine.queue[0], 'c', [task])
        cache = state.store.get('engine.chapter_cache.course.class')['c'][0]
        self.assertFalse(cache['server_done'])
        task.extra['isPassed'] = True
        state.engine.cache_chapter_points(state.engine.queue[0], 'c', [task])
        self.assertTrue(state.store.get('engine.chapter_cache.course.class')['c'][0]['server_done'])


if __name__ == '__main__':
    unittest.main()
