"""Offline tests against the shipped parser, form builder and AI provider.

No network and no user data: fake HTTP responses exercise the actual protected
public API, including failure/ambiguous-write paths.
"""
import copy
from datetime import date
import html.parser  # Same stdlib-first resolution as the packaged backend host.
import json
import os
from pathlib import Path
import socket
import sys
import tempfile
from types import SimpleNamespace as NS
import unittest
from unittest.mock import patch

SOURCE = Path(__file__).resolve().parents[1]
RUNTIME = Path(os.environ['XBT_RUNTIME_ROOT']) / 'star-runtime'
RECORD = Path(os.environ['XBT_QA_ROOT'])
DATA = Path(tempfile.mkdtemp(prefix='extra-task-', dir=RECORD))
sys.dont_write_bytecode = True
sys.path[:0] = [str(SOURCE / 'src/fusion'), str(RUNTIME)]
DLLS = [os.add_dll_directory(str(p)) for p in {RUNTIME, *[p.parent for p in RUNTIME.rglob('*.pyd')]}]
os.chdir(DATA)

def blocked(*args, **kwargs):
    raise RuntimeError('Offline fixture: network is disabled')

socket.socket.connect = socket.socket.connect_ex = socket.create_connection = blocked
import core.paths
core.paths.user_data_dir = lambda: DATA
import requests
from core import taskpoint, work
from core.models import TaskPoint
from core.question_bank.models import Answer, QueryResult, Question, QuestionType
import supplemental_tasks as extra
import original_search_bridge as bridge
from answer_policy import KEY, SearchBatch, SearchFailure

POLICY = {'baseUrl':'http://127.0.0.1:12345/v1', 'apiKey':'fixture' * 8,
          'settings':{'thread':1, 'period':1, 'stopSecondWhenFinish':3,
          'answerWrapperHandlerTimeout':30, 'randomWork-choice':True,
          'randomWork-complete':True, 'randomWork-completeTexts-textarea':'fixture',
          'upload':80}}
TOPIC = 'a' * 32
CARD = '<input id="isFinished" value=""><div id="topicMainDiv" data="https://groupweb.chaoxing.com/course/topic/v3/bbs/'+ 'b'*32 + '/'+TOPIC+'/replysList"></div>'

class Store:
    def __init__(self): self.values = {KEY:copy.deepcopy(POLICY)}
    def get(self, key, default=None): return self.values.get(key, default)
    def set(self, key, value): self.values[key] = value

class Session(requests.Session):
    def __init__(self):
        super().__init__(); self.calls=[]; self.confirmed=False; self.fail_post=False; self.token=True
    def request(self, method, url, **kwargs):
        self.calls.append((method, url, kwargs))
        if method == 'POST' and self.fail_post: raise requests.Timeout('fixture')
        body = CARD
        if '/getTopic?' in url:
            body = json.dumps({'status':True,'datas':{'title':'我眼中的思想家','text_content':'请结合课程回答', 'userAuth':{'operationAuth':{'reply':1}}}}, ensure_ascii=False)
        if url.endswith('/replysList'):
            body = '<script>window.obj = {urlToken:"fixture-page-token-261114"};</script>' if self.token else '<p>页面已过期</p>'
        if method == 'POST': body = '{"status":true,"datas":{"reply":{"id":"fixture"}}}'
        response=requests.Response(); response.status_code=200; response.url=url
        response.encoding='utf-8'; response._content=body.encode('utf-8'); return response

def result(answer='从课程学习的角度，这位思想家重视理论与实际相结合，并对相关时代问题进行了深入研究。'):
    return QueryResult(success=True, answer=Answer(raw=answer, normalized=answer, parts=[answer]))

class ExtraTests(unittest.TestCase):
    def setUp(self):
        self.store=Store(); self.session=Session(); self.executor=extra.Executor(self.session,self.store)
        self.task=TaskPoint(chapter_id='300',name='主观讨论',task_type='discussion',extra={'job_id':'600','is_job':True,'property':{'module':'insertbbs','mid':'700','title':'我眼中的思想家','replywordnum':20}})
        self.runner=NS(context={'course_id':'100','clazz_id':'200','cpi':'400','course_name':'思想理论课'},wait_if_paused=lambda:True,sleep=lambda _:True)
    def execute(self, query=None, confirmed=False):
        point=TaskPoint(finished=confirmed,extra={'job_id':'600'})
        with patch.object(SearchBatch,'query',query or (lambda *_:result())), patch.object(taskpoint,'fetch_task_points',return_value=[point]):
            return self.executor.execute(self.task,self.runner)
    def posts(self): return [call for call in self.session.calls if call[0]=='POST']
    def test_subjective_discussion_uses_answer_and_requires_platform_completion(self):
        value=self.execute(); self.assertTrue(value.success); self.assertFalse(value.finished)
        self.assertEqual(len(self.posts()),1); self.assertIn('%',self.posts()[0][2]['data']['topic_content'])
        payload=self.posts()[0][2]['data'];self.assertEqual(payload['urlToken'],'fixture-page-token-261114');self.assertEqual(payload['classId'],'200');self.assertEqual(payload['bbsid'],'b'*32)
        self.assertEqual(self.posts()[0][2]['headers']['X-Requested-With'],'XMLHttpRequest')
        self.assertFalse(self.task.extra['completion_verified'])
    def test_discussion_extracts_title_and_body_before_ordered_bank_query(self):
        seen=[]
        def query(batch, question, context):
            seen.append(question)
            return result()
        value=self.execute(query)
        self.assertTrue(value.success)
        self.assertEqual(len(seen),1)
        self.assertEqual(seen[0].stem,'我眼中的思想家 请结合课程回答')
        self.assertEqual(int(seen[0].qtype),4)
        self.assertEqual(seen[0].options,[])
        self.assertEqual(seen[0].extra['fusion_task_kind'],'discussion')
    def test_missing_page_token_never_posts(self):
        self.session.token=False
        with patch.object(SearchBatch,'query',side_effect=AssertionError('No lookup without a usable page')):
            value=self.executor.execute(self.task,self.runner)
        self.assertFalse(value.finished);self.assertFalse(self.posts());self.assertIn('提交凭据',value.message)
    def test_desktop_discussion_headers_do_not_mutate_mobile_session(self):
        from core.auth import PC_USER_AGENT
        self.session.headers['User-Agent']='Dalvik/Android fixture'
        value=self.execute();self.assertTrue(value.success)
        page_calls=[c for c in self.session.calls if c[1].endswith('/replysList') or c[0]=='POST']
        self.assertEqual(len(page_calls),3)
        self.assertTrue(all(c[2]['headers']['User-Agent']==PC_USER_AGENT for c in page_calls))
        self.assertEqual(self.session.headers['User-Agent'],'Dalvik/Android fixture')
    def test_native_runner_does_not_retry_or_complete_manual_task(self):
        from core.scheduler import TaskRunner
        from integration_state import IntegrationState
        self.session.token=False;events=[]
        runner=TaskRunner([self.task],{'discussion':self.executor},store=self.store,max_retry=3,
                          context=self.runner.context,on_task_event=events.append)
        with patch.object(SearchBatch,'query',side_effect=AssertionError('Manual task never queries')):
            report=runner.run()
        self.assertEqual(report.failed,0);self.assertFalse(self.task.finished)
        self.assertNotIn('task.progress',self.store.values)
        self.assertEqual(len([c for c in self.session.calls if c[1].endswith('/replysList')]),1)
        self.assertEqual(events[-1]['status'],'partial')
        import threading
        adapter=object.__new__(IntegrationState);adapter.engine=NS(queue=[])
        adapter.save_queue=lambda:None;adapter.lock=threading.RLock();adapter.revision=0
        observed=adapter.observe({'type':'task.event','payload':events[-1]})
        self.assertEqual(observed['payload']['status'],'manual')
    def test_confirmed_completion_is_explicit_and_retries_do_not_duplicate_reply(self):
        value=self.execute(confirmed=True); self.assertTrue(value.finished)
        self.assertTrue(self.task.extra['completion_verified']); self.execute(confirmed=True)
        self.assertEqual(len(self.posts()),1)
    def test_timeout_after_post_never_causes_blind_retry(self):
        self.session.fail_post=True; value=self.execute(); self.assertFalse(value.finished)
        self.session.fail_post=False; self.execute(); self.assertEqual(len(self.posts()),1)
    def test_miss_error_and_short_answer_never_publish(self):
        for query in (lambda *_:QueryResult(success=False),lambda *_:result('太短'),lambda *_:(_ for _ in ()).throw(SearchFailure())):
            with self.subTest(query=query):
                value=self.execute(query); self.assertFalse(value.finished); self.assertTrue(self.task.extra['manual_required'])
        self.assertFalse(self.posts())
    def test_save_or_nomove_never_publish_discussion(self):
        for upload in ('save','nomove'):
            self.store.values[KEY]['settings']['upload']=upload
            value=self.execute(); self.assertFalse(value.finished); self.assertFalse(self.posts())
    def test_random_answer_settings_are_disabled_for_supplemental_tasks(self):
        def query(batch,*_):
            self.assertFalse(batch.state['settings']['randomWork-choice'])
            self.assertFalse(batch.state['settings']['randomWork-complete'])
            return QueryResult(success=False)
        self.execute(query); self.assertTrue(self.store.values[KEY]['settings']['randomWork-choice'])
    def test_unknown_insertbbs_is_mapped_without_changing_video(self):
        extra.install(self.store)
        data={'defaults':{'courseid':'100','clazzId':'200'},'attachments':[
            {'type':'unknown','job':True,'jobid':'1','property':{'module':'insertbbs','title':'Discussion'}},
            {'type':'video','job':True,'jobid':'2','property':{'module':'insertvideo','title':'Video'}}]}
        points=taskpoint.parse_task_points(data,'300')
        self.assertEqual([point.task_type for point in points],['discussion','video'])
        self.assertEqual(points[0].extra[extra.DEFAULTS_KEY]['courseid'],'100')
    def test_independent_questionnaire_is_manual_not_falsely_complete(self):
        self.task.task_type='survey'; self.task.extra['property']['module']='questionnaire'
        value=self.execute(); self.assertFalse(value.finished); self.assertFalse(self.session.calls)
    def test_questionnaire_uses_original_answer_fields_and_does_not_mark_save_complete(self):
        self.task.task_type='survey'; self.task.extra['property'].update(module='insertvote',id='900')
        form=work.WorkForm(action='https://mooc1.chaoxing.com/submit',fields=[('answerwqbid','q1'),('typeq1','4')],questions=[work.WorkQuestion(stem='你的理解',qtype=4,question_id='q1')])
        self.store.values[KEY]['settings']['upload']='save'
        with patch.object(work,'parse_work_page',return_value=form),patch.object(work,'page_is_graded',return_value=False),patch.object(work,'submit_work',return_value=work.WorkSubmitResult(ok=True,message='Saved')) as submit:
            value=self.execute(); self.assertTrue(value.success); self.assertFalse(value.finished)
            self.assertFalse(submit.call_args.kwargs['submit'])
            fields=submit.call_args.args[2]; self.assertTrue(any('课程学习' in str(v) for v in fields.values()),fields)
    def test_course_name_reaches_gateway_without_changing_title(self):
        captured=[]
        class Gateway(Session):
            def request(_,method,url,**kwargs):
                captured.append(kwargs['json']); response=requests.Response();response.status_code=200;response._content=b'{"kind":"hit","answer":"Answer"}';return response
        state={**copy.deepcopy(POLICY),'runner':self.runner,'queried':0,'found':0}
        batch=SearchBatch(state)
        try:
            with patch.object(requests,'Session',Gateway):
                for task in ('question','discussion'):
                    batch.query(Question(stem='raw title',qtype=QuestionType.SHORT_ANSWER,extra={'fusion_task_kind':task}),None)
        finally:batch.close()
        self.assertEqual(captured[0]['courseName'],'思想理论课');self.assertEqual(captured[0]['title'],'raw title')
        self.assertEqual([q['taskKind'] for q in captured],['question','discussion'])
    def test_questionnaire_completion_callback_requires_confirmed_submission(self):
        self.task.task_type='survey';self.task.extra.update(jtoken='fixture-token');self.task.extra['property'].update(module='insertvote',id='900')
        form=work.WorkForm(action='https://mooc1.chaoxing.com/submit',fields=[('answerwqbid','q1'),('typeq1','4')],questions=[work.WorkQuestion(stem='你的理解',qtype=4,question_id='q1')])
        original_get=self.session.get
        def get(url,**kwargs):
            if '/job/vote?' in url:
                self.session.calls.append(('GET',url,kwargs));response=requests.Response();response.status_code=200;response.url=url;response._content=b'{"status":true}';return response
            return original_get(url,**kwargs)
        for graded in (False,True):
            self.session.calls.clear()
            with patch.object(self.session,'get',side_effect=get),patch.object(work,'parse_work_page',return_value=form),patch.object(work,'page_is_graded',side_effect=[False,graded]),patch.object(work,'submit_work',return_value=work.WorkSubmitResult(ok=True,message='Accepted')):
                value=self.execute(confirmed=True)
                callbacks=[call for call in self.session.calls if '/job/vote?' in call[1]]
                self.assertEqual(len(callbacks),int(graded));self.assertEqual(value.finished,graded)
    def test_untrusted_task_url_is_rejected(self):
        for url in ('http://groupweb.chaoxing.com/a','https://chaoxing.com.evil.example/a','https://user@groupweb.chaoxing.com/a'):
            with self.assertRaises(ValueError):extra.checked_url(url)

class AIPromptTests(unittest.TestCase):
    def test_actual_provider_gets_course_prompt_and_parses_short_answers(self):
        bridge.install_short_answer_prompt(); payloads=[]
        class AI(Session):
            answer='这是课程概念的回答。'
            def request(self,method,url,**kwargs):
                payloads.append(kwargs.get('json'));response=requests.Response();response.status_code=200
                response._content=json.dumps({'choices':[{'message':{'content':json.dumps({'answer':self.answer},ensure_ascii=False)}}]},ensure_ascii=False).encode('utf-8');return response
        payload={'title':'我的理解','type':'short','options':[],'key':'fixture-key','courseName':'思想理论课','enrollmentYear':date.today().year-(date.today().month<9)-1,'ai':{'model':'fixture','baseUrl':'https://example.invalid/v1','type':'openai'}}
        service=bridge.OriginalSearchService(session_factory=AI)
        value=service.query('ai',payload);self.assertEqual(value,{'kind':'hit','answer':'这是课程概念的回答。'})
        self.assertIn('我是一名大二学生，这是[思想理论课]课上的题目。',json.dumps(payloads,ensure_ascii=False))
        for answer in (None,'无法解答','抱歉，我无法回答这个问题'):
            AI.answer=answer
            self.assertEqual(service.query('ai',payload),{'kind':'miss','explicitMiss':True})

class ResourceTests(unittest.TestCase):
    def setUp(self):
        extra.install(Store())

    def resource(self,module='insertimage',**fields):
        return {**fields,'property':{'module':module,'objectid':'resource-id','_jobid':'resource-id-not-a-job'}}

    def parse(self,*attachments):
        return taskpoint.parse_task_points({'attachments':list(attachments)},'300')

    def test_illustrations_and_downloads_with_ids_are_resources_without_warnings(self):
        for module,kind in [('insertimage','image'),('downloadfile','attachment')]:
            with self.subTest(module=module),patch.object(taskpoint.log,'warning') as warning:
                points=self.parse(self.resource(module));self.assertEqual(len(points),1)
                self.assertEqual(points[0].task_type,kind+'_resource')
                self.assertFalse(points[0].extra['is_job']);self.assertFalse(points[0].extra['completion_verified'])
                warning.assert_not_called()

    def test_resource_positions_do_not_shift_other_tasks_or_mutate_the_response(self):
        data={'attachments':[self.resource(),{'job':True,'type':'video','jobid':'video-1','property':{'name':'same video'}},self.resource('downloadfile')]}
        before=copy.deepcopy(data);points=taskpoint.parse_task_points(data,'300')
        self.assertEqual(data,before);self.assertEqual([p.index for p in points],[0,1,2])
        self.assertEqual(points[1].task_type,'video');self.assertEqual(points[1].extra['job_id'],'video-1')
        from core.scheduler import TaskRunner,TaskResult
        calls=[];events=[]
        class Video:
            def execute(_,task,runner):calls.append(task.name);return TaskResult(success=True,finished=True)
        report=TaskRunner(points,{'video':Video()},store=Store(),on_task_event=events.append).run()
        self.assertEqual(calls,['same video']);self.assertEqual(report.failed,0)
        self.assertEqual([e['index'] for e in events if e['status']=='running'],[1])

    def test_explicit_required_resources_remain_manual_and_do_not_write_progress(self):
        from core.scheduler import TaskRunner
        from answer_confirmation import install_local_progress_guard
        for module in ('insertimage','downloadfile'):
            for flags in ({'job':True},{'job':'true'},{'job':False,'isPassed':False}):
                with self.subTest(module=module,flags=flags):
                    task=self.parse(self.resource(module,**flags))[0]
                    self.assertFalse(task.finished);self.assertFalse(task.task_type.endswith('_resource'))
                    store=Store();install_local_progress_guard(store);events=[]
                    runner=TaskRunner([task],{task.task_type:extra.ResourceExecutor()},store=store,on_task_event=events.append)
                    self.assertFalse(runner._is_done({'0':{'state':'done','name':task.name}},'0',task))
                    report=runner.run();self.assertEqual(report.failed,0);self.assertFalse(task.finished)
                    self.assertTrue(task.extra['manual_required']);self.assertNotIn('task.progress',store.values)
                    self.assertTrue(events[-1]['message'].startswith('待人工处理：'))

    def test_only_explicit_platform_pass_confirms_a_resource_task(self):
        task=self.parse(self.resource(isPassed=True))[0]
        self.assertEqual(task.task_type,'image');self.assertTrue(task.finished)
        self.assertTrue(task.extra['completion_verified'])
        result=extra.ResourceExecutor().execute(task,NS(wait_if_paused=lambda:True))
        self.assertTrue(result.finished)

    def test_unknown_modules_still_warn_and_are_not_silently_reclassified(self):
        with patch.object(taskpoint.log,'warning') as warning:
            task=self.parse(self.resource('new-future-module',job=True))[0]
        self.assertEqual(task.task_type,'unknown');warning.assert_called_once()

    def test_resource_executor_honors_stop_and_factory_registers_it(self):
        from core import pipeline
        task=self.parse(self.resource(job=True))[0]
        executors=pipeline.default_executors(Session())
        self.assertIsInstance(executors['image'],extra.ResourceExecutor)
        self.assertIsInstance(executors['attachment'],extra.ResourceExecutor)
        result=executors['image'].execute(task,NS(wait_if_paused=lambda:False))
        self.assertTrue(result.cancelled);self.assertFalse(result.finished)


class ReadingContractTests(unittest.TestCase):
    def test_original_reader_matches_the_official_readv2_request_and_requires_success(self):
        from core.other_tasks import ReadExecutor
        from urllib.parse import urlsplit, parse_qs
        calls=[]
        class Reading(Session):
            success=True
            def request(self,method,url,**kwargs):
                calls.append((method,url));response=requests.Response();response.status_code=200;response.url=url
                response._content=json.dumps({'status':self.success}).encode();return response
        task=TaskPoint(chapter_id='300',name='阅读样本',task_type='read',extra={'job_id':'600','is_job':True,'jtoken':'fixture'})
        runner=NS(context={'course_id':'100','clazz_id':'200'},wait_if_paused=lambda:True,sleep=lambda _:True)
        reader=ReadExecutor(session=Reading())
        for success in (True,False):
            Reading.success=success;value=reader.execute(task,runner)
            self.assertEqual(value.finished,success)
        method,url=calls[0];self.assertEqual(method,'GET');self.assertEqual(urlsplit(url).path,'/mooc-ans/job/readv2')
        params=parse_qs(urlsplit(url).query);self.assertEqual(params['courseid'],['100']);self.assertEqual(params['clazzid'],['200']);self.assertEqual(params['knowledgeid'],['300']);self.assertEqual(params['jtoken'],['fixture'])

if __name__=='__main__':unittest.main()
