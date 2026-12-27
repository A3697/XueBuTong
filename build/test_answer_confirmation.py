import copy
from pathlib import Path
import sys
from types import SimpleNamespace as NS
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'src/fusion'))
import answer_confirmation as confirmation


class Store:
    def __init__(self, values): self.values = copy.deepcopy(values)
    def get(self, key, default=None): return self.values.get(key, default)
    def set(self, key, value): self.values[key] = value
    def keys(self): return list(self.values)


class ConfirmationTests(unittest.TestCase):
    def setUp(self):
        self.task = NS(task_type='workid', extra={})
        self.executor = NS(session=object())
        self.runner = NS(wait_if_paused=lambda: True)
        self.state = {'answer_fields': {'answer1': 'A'}, 'did_submit': True,
                      'submit_kwargs': {'submit': True, 'timeout': 20}}
        self.saved = NS(fields=[('answer1', 'A')])
        self.blank = NS(fields=[('answer1', '')])
        self.calls = []

    def submit(self, *args, **kwargs):
        self.calls.append(kwargs)
        return NS(ok=True)

    def confirm(self):
        return confirmation.confirm(self.executor, self.task, self.runner, None,
                                    self.state, self.submit)

    def test_success_ack_with_editable_saved_form_is_not_completion(self):
        with patch.object(confirmation, '_read', return_value=(self.saved, False)):
            finished, message = self.confirm()
        self.assertFalse(finished)
        self.assertIn('仍可作答', message)
        self.assertFalse(self.calls)

    def test_missing_answers_retry_save_only_once_and_verify_readback(self):
        with patch.object(confirmation, '_read', side_effect=[(self.blank, False), (self.saved, False)]):
            finished, message = self.confirm()
        self.assertFalse(finished)
        self.assertIn('已保存', message)
        self.assertEqual(len(self.calls), 1)
        self.assertIs(self.calls[0]['submit'], False)

    def test_failed_save_does_not_claim_saved_or_completed(self):
        with patch.object(confirmation, '_read', return_value=(self.blank, False)):
            finished, message = self.confirm()
        self.assertFalse(finished)
        self.assertIn('未确认答案保存', message)
        self.assertEqual(len(self.calls), 1)

    def test_network_failure_does_not_resubmit(self):
        with patch.object(confirmation, '_read', side_effect=TimeoutError):
            finished, message = self.confirm()
        self.assertFalse(finished)
        self.assertIn('暂不标记完成', message)
        self.assertFalse(self.calls)

    def test_graded_but_platform_job_pending_stays_pending(self):
        with patch.object(confirmation, '_read', return_value=(None, True)), \
                patch.object(confirmation, '_job_complete', return_value=False):
            finished, message = self.confirm()
        self.assertFalse(finished)
        self.assertIn('任务点仍未完成', message)

    def test_platform_confirmed_completion_sets_evidence_marker(self):
        with patch.object(confirmation, '_read', return_value=(None, True)), \
                patch.object(confirmation, '_job_complete', return_value=True):
            finished, _ = self.confirm()
        self.assertTrue(finished)
        self.assertTrue(self.task.extra['completion_verified'])

    def test_new_question_ids_never_receive_old_answers(self):
        with patch.object(confirmation, '_read', return_value=(NS(fields=[('answer2', '')]), False)):
            finished, _ = self.confirm()
        self.assertFalse(finished)
        self.assertFalse(self.calls)

    def test_reordered_composite_keys_and_escaped_unicode_are_already_saved(self):
        self.state['answer_fields'] = {'answer1': '[{"x":{"answer":"对","type":3},"y":{"answer":false,"type":3}}]'}
        saved = NS(fields=[('answer1', r'[ { "y":{"type":3,"answer":false}, "x":{"type":3,"answer":"\u5bf9"} } ]')])
        with patch.object(confirmation, '_read', return_value=(saved, False)):
            finished, message = self.confirm()
        self.assertFalse(finished)
        self.assertIn('答案已保存', message)
        self.assertFalse(self.calls)

    def test_match_order_and_boolean_values_are_significant(self):
        for current, expected in [('[{"content":"B"},{"content":"A"}]', '[{"content":"A"},{"content":"B"}]'),
                                  ('[{"answer":0}]', '[{"answer":false}]'),
                                  ('[{"answer":""}]', '[{"answer":false}]')]:
            with self.subTest(current=current):
                self.assertFalse(confirmation._saved(NS(fields=[('answer1', current)]), {'answer1': expected}))

    def test_changed_work_or_child_does_not_receive_same_named_fields(self):
        question = NS(question_id='answer1__child-a', qtype=0, option_values=['A', 'B'],
                      options=['north', 'south'])
        original = NS(action='/work/save?_classId=2&token=old',
                      fields=[('courseId', '1'), ('workRelationId', '3'), ('workAnswerId', '4'),
                              ('answertype1', '15'), ('answer1', '')], questions=[question])
        self.state['submitted_form'] = original
        for field in ('courseId', 'workRelationId', 'workAnswerId', 'answertype1',
                      'action', 'child', 'option', 'shuffled', 'extra'):
            changed = copy.deepcopy(original)
            if field == 'action':
                changed.action = '/work/save?_classId=8&token=new'
            elif field == 'child':
                changed.questions[0].question_id = 'answer1__child-b'
            elif field == 'option':
                changed.questions[0].option_values.reverse()
            elif field == 'shuffled':
                changed.questions[0].options.reverse()
            elif field == 'extra':
                changed.fields.append(('answer2', ''))
            else:
                changed.fields = [(k, '99' if k == field else v) for k, v in original.fields]
            # The native executor may parse a newer form before confirmation.
            self.state['form'] = changed
            with self.subTest(field=field), patch.object(confirmation, '_read', return_value=(changed, False)):
                finished, message = self.confirm()
                self.assertFalse(finished)
                self.assertIn('变化', message)
                self.assertFalse(self.calls)

    def test_newer_draft_or_deliberate_clear_never_overwritten(self):
        for before, current, requested in [
                ('', 'C', 'A'), ('A', '', 'A'), ('A', 'B', ''),
                ('[{"content":""}]', '[{"content":"C"}]', '[{"content":"A"}]')]:
            self.state['submitted_form'] = NS(fields=[('answer1', before), ('answer2', '')])
            self.state['answer_fields'] = {'answer1': requested, 'answer2': 'B'}
            newer = NS(fields=[('answer1', current), ('answer2', '')])
            with self.subTest(current=current), patch.object(confirmation, '_read', return_value=(newer, False)):
                self.assertFalse(self.confirm()[0])
                self.assertFalse(self.calls)

    def test_same_assignment_reuses_fresh_hidden_fields_and_keeps_saved_choice(self):
        def form(token, answer):
            return NS(action='/save?courseId=4&token=' + token, fields=[
                ('csrf', token), ('workRelationId', '100'), ('answer1', 'D'), ('answer2', answer)])
        self.state.update(submitted_form=form('stale', ''), answer_fields={'answer1': 'D', 'answer2': 'B'})
        fresh = form('new', '')
        with patch.object(confirmation, '_read', side_effect=[(fresh, False), (form('later', 'B'), False)]), \
                patch.object(self, 'submit', wraps=self.submit) as submit:
            finished, message = self.confirm()
        self.assertFalse(finished)
        self.assertIn('答案已保存', message)
        submit.assert_called_once_with(self.executor.session, fresh, {'answer1': 'D', 'answer2': 'B'},
                                       submit=False, timeout=20)
        self.assertEqual(dict(fresh.fields)['csrf'], 'new')

    def test_changed_visible_child_overrides_stale_empty_parent_field(self):
        self.state.update(submitted_form=self.blank, answer_fields={'answer1': '[{"2":{"type":0,"answer":"A"}}]'})
        newer = NS(fields=[('answer1', '')], _fusion_saved={'answer1__2': 'B'})
        with patch.object(confirmation, '_read', return_value=(newer, False)):
            self.assertFalse(self.confirm()[0])
        self.assertFalse(self.calls)

    def test_retry_requires_same_work_on_second_read(self):
        other = NS(fields=[('answer1', 'A'), ('workRelationId', '99')])
        with patch.object(confirmation, '_read', side_effect=[(self.blank, False), (other, False)]):
            finished, message = self.confirm()
        self.assertFalse(finished)
        self.assertIn('未确认答案保存', message)
        self.assertEqual(self.calls, [{'submit': False, 'timeout': 20}])

    # Reduced, anonymized PC prompt/detail layouts. Neither has the original
    # chapter parser's exact <title>已批阅</title> marker.
    task_url = 'https://mooc1.chaoxing.com/mooc-ans/mooc2/work/task?courseId=1&classId=2&cpi=3&workId=4&answerId=0&enc=old'
    prompt_url = task_url.replace('/task?', '/prompt?').replace('answerId=0', 'answerId=5').replace('old', 'fresh')
    view_url = prompt_url.replace('/prompt?', '/view?')
    prompt = '<h1>作业</h1><div class="subSucess">100分</div><p>提交时间：12-12 10:20</p><a>查看详情</a>'
    view = ('<h1>作业详情</h1><span class="mark_score">100分</span><div class="questionLi">'
            '<i class="marking_dui"></i><div class="rightAnswerContent">正确答案：B</div></div>')

    def receipt(self, url, text, task_url=None):
        self.task = NS(task_type='homework', extra={'task_url': task_url or self.task_url})
        response = NS(url=url, text=text, raise_for_status=lambda: None)
        self.executor = NS(session=NS(get=lambda u, timeout: response), timeout=10)
        work = NS(page_is_graded=lambda source: '<title>已批阅</title>' in source)
        modules = {'core': NS(work=work), 'core.scheduler': NS(TaskResult=object)}
        with patch.dict(sys.modules, modules):
            finished, message = self.confirm()
        self.assertEqual(bool(self.task.extra.get('completion_verified')), finished)
        self.assertFalse(self.calls)
        return finished, message

    def test_receipt_same_work_prompt_and_graded_details(self):
        for url, source in [(self.prompt_url, self.prompt), (self.view_url, self.view),
                            (self.view_url, self.view.replace('marking_dui', 'marking_cuo')
                             .replace('rightAnswerContent', 'stuAnswerContent')),
                            (self.prompt_url.replace('/prompt?', '/task?'), '<title>已批阅</title>')]:
            with self.subTest(url=url, source=source):
                finished, message = self.receipt(url, source)
                self.assertTrue(finished, message)

    def test_receipt_requires_unambiguous_matching_course_work_learner_and_attempt(self):
        for key in ('courseId=1', 'classId=2', 'cpi=3', 'workId=4', 'answerId=5'):
            for url in [self.prompt_url.replace(key, ''), self.prompt_url + '&' + key,
                        self.prompt_url.replace(key, key[:-1] + '9')]:
                with self.subTest(url=url):
                    self.assertFalse(self.receipt(url, self.prompt, self.task_url.replace('answerId=0', 'answerId=5'))[0])
        for url in [self.prompt_url.replace('answerId=5', 'answerId=0'),
                    self.prompt_url.replace('https:', 'http:'), self.prompt_url.replace('mooc1.', 'other.'),
                    self.prompt_url.replace('chaoxing.com', 'chaoxing.com.example'),
                    self.prompt_url.replace('/prompt?', '/list?')]:
            with self.subTest(url=url):
                self.assertFalse(self.receipt(url, self.prompt + '<title>已批阅</title>')[0])
        self.assertFalse(self.receipt(self.prompt_url, self.prompt, self.task_url.replace('workId=4', ''))[0])
        self.assertFalse(self.receipt(self.prompt_url + '&_clazzId=9', self.prompt)[0])
        self.assertFalse(self.receipt(self.prompt_url.replace('/prompt?', '/task?'),
                                      '<script>var s="<title>已批阅</title>"</script>')[0])

    def test_receipt_rejects_editable_hidden_ambiguous_and_ungraded_pages(self):
        for source in [self.prompt.replace('12-12 10:20', '未知'), self.prompt.replace('查看详情', ''),
                       self.prompt.replace('subSucess', 'other'), '<script>' + self.prompt + '</script>',
                       '<div style="display: none">' + self.prompt + '</div>',
                       self.prompt + '<form id="submitForm"></form>', self.prompt + '<button class="completeBtn"></button>',
                       self.prompt + '<input type="hidden" name="workId" value="88">',
                       self.prompt + '<input type="hidden" name="answer123" value="">',
                       self.prompt + '<p>退回重做</p>']:
            with self.subTest(source=source):
                self.assertFalse(self.receipt(self.prompt_url, source)[0])
        for source in [self.view + '<textarea></textarea>', self.view.replace('questionLi', 'other'),
                       self.view.replace('mark_score', 'other').replace('marking_dui', 'other'),
                       self.view.replace('rightAnswerContent', 'other'), self.prompt]:
            with self.subTest(source=source):
                self.assertFalse(self.receipt(self.view_url, source)[0])

    def test_migration_preserves_queue_video_credentials_and_progress(self):
        original = {
            'auth.session': 'fixture-session',
            'task.progress.c.g.h': {'0': {'state': 'done'}},
            'engine.chapter_cache.c.g': {'h': [
                {'type': 'video', 'done': True}, {'type': 'workid', 'done': True},
                {'type': 'workid', 'done': True, 'completion_verified': True}]},
            'integration.queue': {'schema': 1, 'items': [{
                'status': 'done', 'chapter_state': {'h': 'done'},
                'task_states': {'h:0': 'ok', 'h:1': 'ok'},
                'chapter_points': {'h': [
                    {'index': 0, 'task_type': 'video', 'finished': True},
                    {'index': 1, 'task_type': 'workid', 'finished': True}]}}]}}
        store = Store(original)
        confirmation.migrate_unverified_cache(store)
        cached = store.get('engine.chapter_cache.c.g')['h']
        self.assertEqual([row['done'] for row in cached], [True, False, True])
        item = store.get('integration.queue')['items'][0]
        self.assertEqual(item['status'], 'ready')
        self.assertEqual(item['task_states'], {'h:0': 'ok', 'h:1': 'pending'})
        self.assertEqual(store.get('auth.session'), original['auth.session'])
        self.assertEqual(store.get('task.progress.c.g.h'), original['task.progress.c.g.h'])
        snapshot = copy.deepcopy(store.values)
        confirmation.migrate_unverified_cache(store)
        self.assertEqual(snapshot, store.values)


if __name__ == '__main__': unittest.main()
