"""Offline protection tests using shipped protected executors and model types.

Acquisition/parser results and HTTP are synthetic. Real executors, enhanced
wrappers, SearchBatch, form field builder and task results run unchanged.
"""
from pathlib import Path
from types import SimpleNamespace as NS
import copy, html.parser, json, os, socket, sys, tempfile, unittest
from unittest.mock import patch

SOURCE=Path(__file__).resolve().parents[1]
RUNTIME=Path(os.environ['XBT_RUNTIME_ROOT'])/'star-runtime'
RECORD=Path(tempfile.mkdtemp(prefix='manual-star-runtime-',dir=os.environ['XBT_QA_ROOT']))
os.chdir(RECORD)
sys.path[:0]=[str(SOURCE/'src/fusion'),str(RUNTIME)]
DLLS=[os.add_dll_directory(str(p)) for p in {RUNTIME,*[f.parent for f in RUNTIME.rglob('*.pyd')]}]
def blocked(*a,**kw):raise AssertionError('Offline fixture forbids external network')
socket.socket.connect=socket.socket.connect_ex=socket.create_connection=blocked
import core.paths
core.paths.user_data_dir=lambda:RECORD
import requests
from core import work,homework
from core.models import TaskPoint
from core.scheduler import TaskResult
from core.question_bank.models import Question,QuestionType
from manual_materials import reason
import answer_policy as policy
import supplemental_tasks as extra

TITLE='请同学们确认每页实验报告页脚处均已签好姓名和学号，并且授课教师已经盖章。然后将写好的实验报告扫描，上传到答案栏中。'
SETTINGS={'thread':3,'period':1,'stopSecondWhenFinish':3,'answerWrapperHandlerTimeout':30,
          'randomWork-choice':True,'randomWork-complete':True,
          'randomWork-completeTexts-textarea':'RANDOM MUST NOT REPLACE','upload':'force'}
FORM=None
PARSED=[]
SUBMITTED=[]
class Store:
    def __init__(self):self.values={policy.KEY:{'baseUrl':'http://127.0.0.1:12345/v1','apiKey':'fixture'*8,'settings':copy.deepcopy(SETTINGS)}}
    def get(self,key,default=None):return self.values.get(key,default)
    def set(self,key,value):self.values[key]=value
    def keys(self):return list(self.values)
STORE=Store()
def parse(*args,**kwargs):
    PARSED.append(True)
    return FORM
def submit(*args,**kwargs):
    SUBMITTED.append((args,kwargs))
    return work.WorkSubmitResult(ok=True,message='Synthetic accepted')
# Only site acquisition contracts are replaced; the shipped execute functions
# are captured unchanged by install() and exercised below.
work.parse_work_page=homework.parse_dowork_page=parse
work.submit_work=homework.submit_work=submit
policy.install(STORE)

HTML='<form id="form1" action="https://mooc1.chaoxing.com/submit"></form><form id="submitForm" action="https://mooc1.chaoxing.com/submit"></form>'
class Session(requests.Session):
    def __init__(self):super().__init__();self.calls=[]
    def request(self,method,url,**kwargs):
        self.calls.append((method,url));assert method=='GET','No platform write permitted'
        response=requests.Response();response.status_code=200;response.url=url;response.encoding='utf8';response._content=HTML.encode();return response

class ManualTests(unittest.TestCase):
    def setUp(self):
        global FORM
        FORM=work.WorkForm(action='https://mooc1.chaoxing.com/submit',fields=[('answerwqbid','1'),('type1','4'),('answer1','MY EXISTING ANSWER')],questions=[work.WorkQuestion(stem=TITLE,qtype=4,question_id='1')])
        PARSED.clear();SUBMITTED.clear();STORE.values[policy.KEY]['settings']=copy.deepcopy(SETTINGS)
        self.runner=NS(context={'course_id':'100','clazz_id':'200','cpi':'400','course_name':'Synthetic Physics'},wait_if_paused=lambda:True,sleep=lambda _:True,emit=lambda *a,**k:None,log=lambda *a,**k:None)
    def task(self,kind='workid'):
        return TaskPoint(chapter_id='300',name='Synthetic materials',task_type=kind,extra={'property':{'workid':'700'},'workid':'700','job_id':'600','task_url':'https://mooc1.chaoxing.com/mooc-ans/work/dowork?workId=700&courseId=100&classId=200'})
    def state(self):return {**STORE.values[policy.KEY],'runner':self.runner,'form':FORM,'queried':0,'found':0}
    def test_original_chapter_executor_returns_manual_before_search_or_write(self):
        task=self.task();session=Session();executor=work.WorkExecutor(session=session)
        fields=copy.deepcopy(FORM.fields)
        with patch.object(executor,'_load_work_page',return_value=('https://mooc1.chaoxing.com/work',HTML,False)),patch.object(requests.Session,'post',side_effect=AssertionError('Search/write forbidden')):
            result=executor.execute(task,self.runner)
        self.assertTrue(PARSED);self.assertFalse(result.finished);self.assertFalse(result.success);self.assertTrue(task.extra['manual_required']);self.assertTrue(result.message.startswith('待人工处理'))
        self.assertFalse(SUBMITTED);self.assertEqual(fields,FORM.fields);self.assertFalse(task.extra['completion_verified'])
    def test_original_homework_executor_returns_manual_before_search_or_write(self):
        task=self.task('homework');session=Session();executor=homework.HomeworkExecutor(session=session)
        with patch.object(requests.Session,'post',side_effect=AssertionError('Search/write forbidden')):
            result=executor.execute(task,self.runner)
        self.assertTrue(PARSED);self.assertTrue(task.extra.get('manual_required'),result);self.assertFalse(result.finished);self.assertFalse(SUBMITTED)
    def test_whole_mixed_form_is_checked_before_parallel_pool_creation(self):
        FORM.questions.insert(0,work.WorkQuestion(stem='简述霍尔效应的原理',qtype=4,question_id='2'))
        batch=policy.SearchBatch(self.state())
        q=Question(stem='简述霍尔效应的原理',qtype=QuestionType(4))
        with patch.object(requests.Session,'post',side_effect=AssertionError('No prefetch allowed')):
            with self.assertRaises(policy.ManualRequired):batch.query(q,None)
        self.assertIsNone(batch.pool);self.assertEqual(batch.pending,{});self.assertNotIn('search_error',batch.state)
    def test_direct_lookup_also_blocks_before_gateway_or_random_fallback(self):
        for qtype in (2,4):
            with self.subTest(qtype=qtype),patch.object(requests.Session,'post',side_effect=AssertionError('No gateway read allowed')):
                batch=policy.SearchBatch(self.state())
                with self.assertRaises(policy.ManualRequired):batch.lookup(Question(stem=TITLE,qtype=QuestionType(qtype)))
    def test_submit_guard_blocks_force_save_nomove_and_thresholds_preserving_fields(self):
        for upload in ('force','save','nomove',0,100):
            for module in (work,homework):
                with self.subTest(upload=upload,module=module.__name__):
                    state=self.state();state['settings']=dict(SETTINGS,upload=upload);policy.LOCAL.state=state
                    try:
                        with self.assertRaises(policy.ManualRequired):module.submit_work(Session(),FORM,{'answer1':'MY EXISTING ANSWER'},submit=True)
                    finally:policy.LOCAL.state=None
        self.assertFalse(SUBMITTED);self.assertEqual(dict(FORM.fields)['answer1'],'MY EXISTING ANSWER')
    def test_ordinary_short_and_upload_knowledge_questions_still_query(self):
        for title in ('简述霍尔效应的原理','如何上传实验报告？','请说明上传个人作品的流程','请说明将实验报告扫描，上传到答案栏的步骤','如何将实验报告扫描，上传到答案栏？','请问将实验报告扫描，上传到答案栏需要什么步骤？','请估算实验报告扫描后上传到答案栏需要的时间。'):
            with self.subTest(title=title):
                state=self.state();state.pop('form');batch=policy.SearchBatch(state)
                response=NS(status_code=200,json=lambda:{'kind':'hit','answer':'A valid knowledge answer'})
                with patch.object(requests.Session,'post',return_value=response) as request:
                    answer=batch.lookup(Question(stem=title,qtype=QuestionType(4)))
                self.assertTrue(answer.success);self.assertEqual(request.call_count,1)
    def test_choice_types_never_inherit_personal_material_rule(self):
        for qtype in (0,1,3):self.assertEqual(reason(TITLE,qtype),'')
    def test_question_word_and_directive_in_separate_sentences(self):
        self.assertTrue(reason('霍尔效应是什么？请上传实验报告。',4))
        for text in ('上传实验报告的格式是（ ）','实验报告是否必须上传？','无需上传实验报告，请回答原理','请结合本人经历谈谈课程收获'):
            self.assertEqual(reason(text,4),'',text)
    def test_clause_local_instructions_do_not_confuse_uploads_with_knowledge_questions(self):
        for text in ('请上传本人实验报告并说明如何计算误差','请上传实验报告，并回答为什么存在实验误差',
                     '请上传本人实验报告，填写空白项（ ）','无需上传证件，但请上传签字后的实验报告','请计算结果并上传实验报告',
                     '请简述结果并上传本人实验报告','请将计算机实验报告上传答案栏'):
            self.assertTrue(reason(text,4),text)
        for text in ('上传一份实验报告耗时60秒，求传输速度','上传100MB实验报告用了20秒，计算平均速率',
                     '简述签名并上传实验报告的流程','为什么要签名并上传实验报告？',
                     '请计算上传100MB实验报告所需时间','请写出上传实验报告的操作流程'):
            self.assertEqual(reason(text,4),'',text)
    def test_negation_and_referenced_uploaded_materials(self):
        for text,expected in [('请将签好的实验报告扫描，并上传到答案栏中。', True), ('请将签好的实验报告扫描，请上传到答案栏中。', True), ('请不要上传实验报告，请回答霍尔效应的原理', False), ('请勿上传实验报告，请回答霍尔效应的原理', False), ('请阅读老师上传的实验报告，分析实验误差', False), ('请根据已经上传的实验报告分析实验误差', False), ('请说明老师上传的实验报告包含哪些内容', False)]:
            self.assertEqual(bool(reason(text,4)),expected,text)
    def test_supplemental_tasks_share_manual_reason_without_rejecting_knowledge(self):
        self.assertTrue(extra.manual_reason(TITLE));self.assertEqual(extra.manual_reason('如何上传实验报告？'),'')
    def test_enhancement_disabled_keeps_original_executor_contract(self):
        saved=STORE.values.pop(policy.KEY)
        try:
            # Native execution parses the same synthetic form without our manual flag.
            task=self.task();executor=work.WorkExecutor(session=Session())
            with patch.object(executor,'_load_work_page',return_value=TaskResult(success=False,message='Native fixture path')):
                result=executor.execute(task,self.runner)
            self.assertEqual(result.message,'Native fixture path');self.assertNotIn('manual_required',task.extra)
        finally:STORE.values[policy.KEY]=saved

if __name__=='__main__':
    suite=unittest.defaultTestLoader.loadTestsFromTestCase(ManualTests)
    result=unittest.TextTestRunner(verbosity=2).run(suite)
    record={'passed':result.wasSuccessful(),'tests':result.testsRun,'failures':len(result.failures),'errors':len(result.errors),'record':str(RECORD),'actualProtectedExecutors':True,'syntheticAcquisitionAndParser':True,'network':'blocked'}
    (RECORD/'result.json').write_text(json.dumps(record,ensure_ascii=False,indent=2),encoding='utf8');print(json.dumps(record,ensure_ascii=False));sys.exit(0 if result.wasSuccessful() else 1)
