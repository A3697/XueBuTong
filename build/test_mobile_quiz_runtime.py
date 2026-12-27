"""Offline regression for real mobile field structures with synthetic content."""
import html.parser, json, logging, os, socket, sys, tempfile, unittest
from types import SimpleNamespace as NS
from unittest.mock import patch
from pathlib import Path
SOURCE=Path(__file__).resolve().parents[1]
RUNTIME=Path(os.environ['XBT_RUNTIME_ROOT'])/'star-runtime'
DATA=Path(tempfile.mkdtemp(prefix='mobile-quiz-',dir=os.environ['XBT_QA_ROOT']))
sys.path[:0]=[str(SOURCE/'src/fusion'),str(RUNTIME)]
DLLS=[os.add_dll_directory(str(p)) for p in {RUNTIME,*[p.parent for p in RUNTIME.rglob('*.pyd')]}]
os.chdir(DATA)
def blocked(*a,**k):raise AssertionError('Offline fixture forbids network')
socket.socket.connect=socket.socket.connect_ex=socket.create_connection=blocked
import core.paths
core.paths.user_data_dir=lambda:DATA
logging.disable(logging.CRITICAL)
from core import work
from core.question_bank.models import Answer
from quiz_extraction import compatible_parse, ExtractionRequired
from mobile_quiz_forms import install
install(work)

def page(content):return '<form id="form1" action="/work/addStudentWorkNew"><input type="hidden" name="token" value="fixture">'+content+'</form>'
def block(kind,content):return '<div class="Py-mian1 singleQuesId" data="100"><div class="Py-m1-title fs16 fontLabel"><span class="quesType">['+kind+']</span><div class="workTextWrap">Shared passage with enough context.</div></div>'+content+'</div>'
def parse(source):return compatible_parse(source,work.parse_work_page,state={})
def reading(kind='15'):
    children=''
    for number in range(1,4):
        children+='<input name="readCompreHension-childType" value="0"><input name="readCompreHension-childId" value="child-'+str(number)+'"><ul class="answerList"><li class="ignoreli"><div class="ans-cc">Question '+str(number)+'?</div></li>'
        for label,text in [('A','First choice'),('B','Second choice')]:
            children+='<li data="answer" class="single workTextWrap"><em id-param="'+label+'">'+label+'</em><p class="type14"><cc><p>'+text+'</p></cc></p></li>'
        children+='</ul>'
    return page(block('阅读理解','<div class="readComprehension">'+children+'<input id="answertype100" name="answertype100" value="'+kind+'"><input class="answerInput" name="answer100" value=""></div>'))


def pc_form(qid, kind, children, prior=''):
    return (f'<div class="questionLi" id="question{qid}" data="{qid}">'
            f'<h3 class="mark_name">Passage {qid} first.<p>Last line of {qid}.</p></h3>'
            f'<input type="hidden" id="answertype{qid}" name="answertype{qid}" value="{kind}">'
            f'<input type="hidden" id="answer{qid}" name="answer{qid}" value="{html.escape(prior)}">'
            + children + '</div>')


def pc_reading(qid):
    rows = ''
    for n in range(1, 6):
        kind, badge = {4: (1, '多选题'), 5: (3, '判断题')}.get(n, (0, '单选题'))
        selected = 'false' if n == 5 else ''
        rows += (f'<div class="reading_answer readingItem{qid}" data="{qid}dom-{n}" itemId="item-{n}" qtype="{kind}">'
                 f'<div class="reader_answer_tit"><span class="read_type">({badge})</span>Question {n}?</div>'
                 f'<input id="answer{qid}dom-{n}" value="{selected}">')
        for label in 'AB':
            rows += (f'<div class="hoverDiv"><span class="num_option" data="{label}">{label}.</span>'
                     f'<p class="answer_p">Choice {label}</p></div>')
        rows += '</div>'
    return pc_form(qid, 15, f'<div class="readComprehensionQues" data="{qid}">{rows}</div>')


def pc_matching(qid, prior=''):
    labels = 'ABCDEFGHIJ'
    paragraphs = ''.join(f'<div class="clearfix"><span class="fl">{c}.</span>'
                         f'<p class="p_wid805">Paragraph {qid}-{c}</p></div>' for c in labels)
    controls = ''.join(f'<span data="{c}">{c}</span>' for c in reversed(labels))
    questions = ''.join(f'<div class="B-answer-ct"><div class="B-tit">Statement {n}.</div>'
                        f'<div class="B-answerCon">{controls}</div></div>' for n in range(1, 11))
    return pc_form(qid, 20, f'<div class="bTypeWrap" data="{qid}">'
                   f'<div class="stem_answer">{paragraphs}</div>{questions}</div>', prior)


class Composite(unittest.TestCase):
    def test_image_reference_preserved_without_script_and_type_badge_is_not_a_passage(self):
        source = reading().replace('Shared passage', '<img src="//example.org/figure.png" onload="ignored">')
        for question in parse(source).questions:
            self.assertIn('<img src="https://example.org/figure.png">', question.stem)
            self.assertNotIn('onload', question.stem)
        with self.assertRaises(ExtractionRequired):
            parse(reading().replace('Shared passage with enough context.', ''))

    def test_ordinary_pc_answer_kept_and_invalid_draft_rejected(self):
        source = (SOURCE/'build/fixtures/quiz-new-pc-structure.html').read_text('utf8')
        form = parse(source.replace('id="answer406051140" value=""','id="answer406051140" value="B"'))
        self.assertEqual(form._fusion_saved, {'answer406051140':'B'})
        self.assertEqual(work.apply_answers(form,{'answer406051140':{'type':'choice','value':'A'}})['answer406051140'],'B')
        raw = html.escape(json.dumps([{'child-1':{'type':3,'answer':'A'}}]))
        with self.assertRaises(ExtractionRequired):
            parse(reading().replace('name="answer100" value=""', f'name="answer100" value="{raw}"'))

    def test_pc_reading_retains_whole_passage_and_uses_item_ids(self):
        form = parse(page(''.join(pc_reading(qid) for qid in range(100, 103))))
        self.assertEqual(len(form.questions), 15)
        answers = {}
        for i, q in enumerate(form.questions):
            parent, child = 100 + i // 5, 1 + i % 5
            self.assertIn(f'Passage {parent} first.', q.stem)
            self.assertIn(f'Last line of {parent}.', q.stem)
            self.assertIn(f'Question {child}?', q.stem)
            self.assertEqual(q.stem.count('Question '), 1)
            if child == 5:
                answers[q.question_id] = {'type':'judge','value':'true'}
            else:
                answers[q.question_id] = {'type':'choice','value':'AB' if child == 4 else 'B'}
        fields = work.apply_answers(form, answers)
        for parent in range(100, 103):
            saved, = json.loads(fields[f'answer{parent}'])
            self.assertEqual(list(saved), [f'item-{i}' for i in range(1, 6)])
            self.assertEqual(saved['item-4'], {'type':1,'answer':'AB'})
            self.assertIs(saved['item-5']['answer'], False)
            self.assertEqual(saved['item-1']['answer'], 'B')

    def test_matching_keeps_labels_and_draft_order_in_three_groups(self):
        prior = [{'name':n, 'content':'J' if n == 2 else ''} for n in range(1, 11)]
        form = parse(page(''.join(pc_matching(qid, json.dumps(prior)) for qid in range(200, 203))))
        self.assertEqual(len(form.questions), 30)
        answers = {}
        for i, q in enumerate(form.questions):
            parent, child = 200 + i // 10, 1 + i % 10
            self.assertEqual(q.option_values, list('ABCDEFGHIJ'))
            for letter in q.option_values:
                self.assertIn(f'[{letter}] Paragraph {parent}-{letter}', q.stem)
            self.assertIn(f'Statement {child}.', q.stem)
            self.assertEqual(q.stem.count('Statement '), 1)
            if child < 10:
                answers[q.question_id] = {'type':'choice','value':'A'}
        fields = work.apply_answers(form, answers)
        self.assertFalse(any('__' in key for key in fields))
        for parent in range(200, 203):
            rows = json.loads(fields[f'answer{parent}'])
            self.assertEqual([x['name'] for x in rows], list(range(1, 11)))
            self.assertEqual([x['content'] for x in rows], ['A','J'] + 7*['A'] + [''])

    def test_rejects_damaged_control_or_conflicting_draft(self):
        for invalid in (pc_reading(100).replace('item-1','item-2'),
                        pc_reading(100).replace('value="false"', 'value="unknown"'),
                        pc_reading(100).replace('id="answer100dom-1"', 'id="answer100dom-2"'),
                        pc_matching(200).replace('data="A"', 'data="B"', 1),
                        pc_matching(200).replace('Paragraph 200-J', '<img src="x">'),
                        pc_matching(200, '[{"name":1,"content":"A"}]'),
                        pc_matching(200).replace('class="B-tit"', 'class="broken"', 1)):
            with self.assertRaises(ExtractionRequired):
                parse(page(invalid))

class Mobile(unittest.TestCase):
    def test_multi_blank_count_and_exact_fields(self):
        source=page(block('填空题','<ul class="blankList2">'+''.join('<li><textarea id="answer100'+str(n)+'" name="answer100'+str(n)+'"></textarea></li>' for n in range(1,4))+'</ul><input id="answertype100" name="answertype100" value="2">'))
        form=parse(source);q=form.questions[0]
        self.assertEqual(q.answer_num,3);self.assertEqual(q.fill_fields,['answer1001','answer1002','answer1003'])
        action=work.build_answer_action(q,Answer(raw='x#y#z',normalized='x#y#z',parts=['x','y','z']))
        fields=work.apply_answers(form,{q.question_id:action})
        self.assertEqual([fields[k] for k in q.fill_fields],['x','y','z'])
        self.assertNotIn('answer100',fields);self.assertEqual(dict(form.fields)['token'],'fixture')

    def test_reading_retains_context_and_serializes_all_child_ids(self):
        form=parse(reading());self.assertEqual(len(form.questions),3)
        answers={}
        for q in form.questions:
            self.assertIn('Shared passage',q.stem);self.assertEqual(q.options,['First choice','Second choice'])
            answers[q.question_id]=work.build_answer_action(q,Answer(raw='B',normalized='B',parts=['B'],extra={'matched_indices':[1]}))
        fields=work.apply_answers(form,answers)
        self.assertEqual(json.loads(fields['answer100']),[{f'child-{n}':{'type':0,'answer':'B'} for n in range(1,4)}])
        self.assertFalse(any('__child' in k for k in fields));self.assertEqual(dict(form.fields)['answertype100'],'15')

    def test_saved_mobile_blanks_are_read_back_without_claiming_completion(self):
        from answer_confirmation import confirm
        source=page(block('填空题','<textarea name="answer1001">one &amp; two</textarea><textarea name="answer1002">saved\ntext</textarea><input id="answertype100" name="answertype100" value="2">'))
        form=parse(source)
        from core.models import TaskPoint
        task=TaskPoint(chapter_id='3', name='Saved blanks', task_type='workid')
        executor=NS(_load_work_page=lambda *a:('https://mooc1.chaoxing.com/work',source,False),_resolve_ids=lambda *a:('7','6'))
        runner=NS(context={},wait_if_paused=lambda:True)
        state={'answer_fields':{'answer1001':'one & two','answer1002':'saved\ntext'},'did_submit':True}
        result=confirm(executor,task,runner,NS(parse_work_page=parse),state,lambda *a,**k:self.fail('Saved fields must not be written again'))
        self.assertFalse(result[0]);self.assertIn('答案已保存',result[1]);self.assertNotIn('completion_verified',task.extra)
        self.assertEqual(dict(form.fields)['token'],'fixture')
        self.assertEqual(dict(form.fields)['answer1001'],'one & two')

    def test_partial_answers_keep_missing_child_empty(self):
        form=parse(reading());q=form.questions[0]
        fields=work.apply_answers(form,{q.question_id:{'type':'choice','value':'A'}})
        self.assertEqual(json.loads(fields['answer100'])[0]['child-2']['answer'],'')

    def test_actual_http_builder_serializes_parent_ids_not_search_child_ids(self):
        import requests
        from urllib.parse import parse_qsl
        form=parse(reading());seen=[]
        answers={q.question_id:{'type':'choice','value':'B'} for q in form.questions}
        fields=work.apply_answers(form,answers)
        class Session(requests.Session):
            def request(self,method,url,**kwargs):
                if method=='POST':seen.append(dict(parse_qsl(kwargs['data'])))
                response=requests.Response();response.status_code=200;response.url=url
                response._content=b'{"status":true,"msg":"fixture"}';return response
        with Session() as session:
            result=work.submit_work(session,form,fields,submit=True,base_url='https://mooc1.chaoxing.com',retries=0)
        self.assertTrue(result.ok);self.assertEqual(len(seen),1)
        self.assertEqual(seen[0]['answerwqbid'],'100,')
        self.assertEqual(seen[0]['answertype100'],'15')
        self.assertEqual(json.loads(seen[0]['answer100']),[{f'child-{n}':{'type':0,'answer':'B'} for n in range(1,4)}])
        self.assertEqual(len(form.questions),3,'Search/confirmation form must remain unchanged')

    def test_missing_children_or_unsupported_type_never_submits_partial_form(self):
        for source in [reading().replace('name="readCompreHension-childId"','name="missing"'),reading().replace('value="0"','value="42"'),reading('19')]:
            with self.assertRaises(ExtractionRequired):parse(source)

    def test_z_native_executor_sends_each_reading_child_through_search_and_original_form_builder(self):
        import requests, answer_policy
        from core.models import TaskPoint
        class Store:
            def __init__(self):self.data={answer_policy.KEY:{'baseUrl':'http://127.0.0.1:12400/v1','apiKey':'fixture-only','settings':{'thread':1,'period':0,'stopSecondWhenFinish':0,'answerWrapperHandlerTimeout':30,'upload':'nomove','randomWork-choice':False,'randomWork-complete':False}}}
            def get(self,key,default=None):return self.data.get(key,default)
            def set(self,key,value):self.data[key]=value
            def keys(self):return list(self.data)
        store=Store();answer_policy.install(store)
        queried=[];submitted=[]
        def query(session,url,**kwargs):
            self.assertEqual(url,'http://127.0.0.1:12400/v1/fusion/query');queried.append(kwargs['json'])
            return NS(status_code=200,json=lambda:{'kind':'hit','answer':'B'})
        native_submit=work.submit_work
        def capture(*args,**kwargs):submitted.append(args[2]);return native_submit(*args,**kwargs)
        from core.scheduler import TaskRunner
        runner=TaskRunner([],{},store=store,context={'course_id':'1','clazz_id':'2','cpi':'4'})
        runner.sleep=lambda _:True
        task=TaskPoint(chapter_id='3',name='Synthetic reading',task_type='workid',extra={'workid':'7','job_id':'6','property':{'workid':'7'}})
        executor=work.WorkExecutor(session=requests.Session())
        with patch.object(executor,'_load_work_page',return_value=('https://mooc1.chaoxing.com/work',reading(),False)),patch.object(requests.Session,'post',query),patch.object(work,'submit_work',capture):
            result=executor.execute(task,runner)
        self.assertTrue(result.success,result.message);self.assertFalse(result.finished)
        self.assertEqual(len(queried),3);self.assertEqual(len(submitted),1)
        self.assertEqual(json.loads(submitted[0]['answer100']),[{f'child-{n}':{'type':0,'answer':'B'} for n in range(1,4)}])
        # Identical prompts share one lookup. The saved first field keeps A
        # while the other two distinct fields still count as separate hits.
        saved = html.escape(json.dumps([{'child-1':{'type':0,'answer':'A'}}]))
        source = reading().replace('name="answer100" value=""', f'name="answer100" value="{saved}"')
        source = source.replace('Question 2?', 'Question 1?').replace('Question 3?', 'Question 1?')
        queried.clear()
        submitted.clear()
        with patch.object(executor, '_load_work_page', return_value=('https://mooc1.chaoxing.com/work',source,False)), \
                patch.object(requests.Session,'post',query), patch.object(work,'submit_work',capture):
            result = executor.execute(task,runner)
        self.assertTrue(result.success, result.message)
        self.assertIn('命中 2/3',result.message)
        self.assertIn('保留已答 1 题',result.message)
        self.assertEqual(len(queried),1)
        self.assertEqual(len(submitted),1)
        values = json.loads(submitted[0]['answer100'])[0]
        self.assertEqual([v['answer'] for v in values.values()], ['A','B','B'])
        queried.clear()
        submitted.clear()
        prior = [{'name':n,'content':'J' if n == 2 else ''} for n in range(1,11)]
        source = page(''.join(pc_matching(qid,json.dumps(prior)) for qid in range(200,203)))
        with patch.object(executor, '_load_work_page', return_value=('https://mooc1.chaoxing.com/work',source,False)), \
                patch.object(requests.Session,'post',query), patch.object(work,'submit_work',capture):
            result = executor.execute(task,runner)
        self.assertTrue(result.success, result.message)
        self.assertIn('命中 27/30', result.message)
        self.assertEqual(len(queried),27)
        self.assertTrue(all('Statement 2.' not in q['title'] and '【阅读原文】' in q['title'] for q in queried))
        self.assertEqual(len(submitted),1)
        for parent in range(200,203):
            rows = json.loads(submitted[0][f'answer{parent}'])
            self.assertEqual([x['content'] for x in rows], ['B','J'] + 8*['B'])

if __name__=='__main__':unittest.main(verbosity=2)
