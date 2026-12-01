"""Offline screenshot-structure regression using the shipped protected parsers.
HTML is reconstructed from the user's screenshot, not a captured platform page.
"""
import base64, copy, html.parser, json, logging, os, socket, sys, tempfile, unittest
from dataclasses import replace
from pathlib import Path
from types import SimpleNamespace as NS
from unittest.mock import patch
SOURCE=Path(__file__).resolve().parents[1]
RUNTIME=Path(os.environ['XBT_RUNTIME_ROOT'])/'star-runtime'
RECORD=Path(tempfile.mkdtemp(prefix='quiz-extraction-',dir=os.environ['XBT_QA_ROOT']))
os.chdir(RECORD)
sys.path[:0]=[str(SOURCE/'src/fusion'),str(RUNTIME)]
DLLS=[os.add_dll_directory(str(p)) for p in {RUNTIME,*[f.parent for f in RUNTIME.rglob('*.pyd')]}]
def blocked(*a,**kw):raise AssertionError('Offline quiz fixture forbids external network')
socket.socket.connect=socket.socket.connect_ex=socket.create_connection=blocked
import core.paths
core.paths.user_data_dir=lambda:RECORD
logging.disable(logging.CRITICAL)
from core import work,homework
from core.question_bank.models import Answer
import quiz_extraction as x
import requests
HTML=(SOURCE/'build/fixtures/quiz-new-pc-structure.html').read_text(encoding='utf8')
STATE={'baseUrl':'http://127.0.0.1:12400/v1','apiKey':'fixture'*8,'runner':NS(wait_if_paused=lambda:True)}
FONT=base64.b64encode(b'\x00\x01\x00\x00'+bytes(12)).decode()
def encrypted(html=HTML):
 return '<html><head><style>@font-face{font-family:cxsecret;src:url(data:font/ttf;base64,'+FONT+')} .font-cxsecret{font-family:cxsecret}</style></head><body>'+html.replace('fontLabel','font-cxsecret fontLabel').replace('class="before-after"','class="font-cxsecret before-after"')+'</body></html>'
def parse(html=HTML,mode='work',**kwargs):
 return x.compatible_parse(html,work.parse_work_page if mode=='work' else homework.parse_dowork_page,fallback=work.parse_work_page if mode=='homework' else None,state=STATE,**kwargs)

class ExtractionTests(unittest.TestCase):
 def test_original_baseline_identifies_actual_cross_parser_gap(self):
  a,b=work.parse_work_page(HTML),homework.parse_dowork_page(HTML)
  self.assertEqual(a.questions[0].options,['准确','简明']);self.assertEqual(len(b.questions),0)
 def test_pc_structure_is_supported_in_both_entrypoints(self):
  for mode in ('work','homework'):
   form=parse(mode=mode);q=form.questions[0]
   self.assertEqual(q.stem,'下列不属于应用文语体风格的是（ ）')
   self.assertEqual(q.options,['准确','简明']);self.assertEqual(q.option_values,['A','B'])
   self.assertEqual(q.question_id,'answer406051140');self.assertEqual(form.action,'/submit')
   self.assertEqual(dict(form.fields)['answerwqbid'],'406051140')
 def test_submit_field_builder_keeps_original_answer_identity(self):
  form=parse(mode='homework')
  answer=Answer(raw='B',normalized='B',parts=['B'],extra={'matched_indices':[1]})
  action=work.build_answer_action(form.questions[0],answer)
  fields=work.apply_answers(form,{'answer406051140':action})
  self.assertEqual(fields,{'answer406051140':'B'})
 def test_existing_form_action_and_hidden_fields_preserved_and_missing_merged(self):
  original=lambda h:work.WorkForm(action='/homework/save',fields=[('csrf','keep')],questions=[])
  form=x.compatible_parse(HTML,original,fallback=work.parse_work_page,state=STATE)
  self.assertEqual(form.action,'/homework/save');self.assertEqual(dict(form.fields)['csrf'],'keep')
  self.assertIn('answer406051140',dict(form.fields))
 def test_multiple_question_order_and_count_preserved(self):
  added=HTML.replace('406051140','406051141').replace('下列不属于','下列属于')
  two=HTML.replace('</form>',added.split('>',1)[1])
  form=parse(two,mode='homework')
  self.assertEqual([q.question_id for q in form.questions],['answer406051140','answer406051141'])
 def test_no_javascript_url_is_used_as_option_text(self):
  for mode in ('work','homework'):
   self.assertNotIn('javascript:',str(parse(mode=mode).questions))
 def test_empty_or_partial_recognized_pc_form_is_rejected(self):
  for original in (lambda h:work.WorkForm(),lambda h:replace(work.parse_work_page(h),questions=[])):
   with self.assertRaises(x.ExtractionRequired):x.compatible_parse(HTML,original,state=STATE)
  two=HTML.replace('</form>',HTML.replace('406051140','406051141').split('>',1)[1])
  original=lambda h:replace(work.parse_work_page(h),questions=work.parse_work_page(h).questions[:1])
  with self.assertRaises(x.ExtractionRequired):x.compatible_parse(two,original,state=STATE)
 def test_incomplete_choice_options_cannot_submit(self):
  original=lambda h:replace(work.parse_work_page(h),questions=[replace(work.parse_work_page(h).questions[0],options=['准确'],option_values=['A'])])
  with self.assertRaises(x.ExtractionRequired):x.compatible_parse(HTML,original,state=STATE)
 def test_legacy_unrecognized_layout_stays_with_native_parser(self):
  sentinel=work.WorkForm(action='/legacy',fields=[('legacy','x')],questions=[])
  self.assertIs(x.compatible_parse('<div>legacy</div>',lambda _:sentinel,state=STATE),sentinel)
 def test_legacy_hidden_type_name_without_id_preserves_native_parse(self):
  source=HTML.replace('id="answertype406051140"','')
  self.assertEqual(parse(source).questions[0].options,['准确','简明'])
 def test_legacy_container_identity_and_count_fallback_are_supported(self):
  native=work.parse_work_page(HTML)
  source=HTML.replace('answertype406051140','legacyType')
  self.assertEqual(x.compatible_parse(source,lambda _:native,state=STATE).questions[0].question_id,'answer406051140')
  source=source.replace('question406051140','legacyQuestion').replace('data="406051140"','').replace('qid="406051140"','')
  self.assertEqual(len(x.compatible_parse(source,lambda _:native,state=STATE).questions),1)
  two=source.replace('</form>',source.split('>',1)[1])
  with self.assertRaises(x.ExtractionRequired):x.compatible_parse(two,lambda _:native,state=STATE)
 def test_residual_click_url_is_rejected_but_literal_javascript_answer_allowed(self):
  original=lambda h:replace(work.parse_work_page(h),questions=[replace(work.parse_work_page(h).questions[0],options=['javascript:void(0);','简明'])])
  with self.assertRaises(x.ExtractionRequired):x.compatible_parse(HTML,original,state=STATE)
  legitimate=HTML.replace('>准确</a>','>javascript:void(0);</a>')
  self.assertEqual(x.compatible_parse(legitimate,original,state=STATE).questions[0].options[0],'javascript:void(0);')
 def test_missing_inline_font_never_sends_garbled_search(self):
  with self.assertRaises(x.ExtractionRequired):parse(HTML.replace('fontLabel','font-cxsecret fontLabel'),decoder=lambda *_:self.fail('decoder called without font'))
 def test_font_mapping_replaces_text_without_changing_ids_or_labels(self):
  def decoder(body,state):
   self.assertEqual(body['fontBase64'],FONT)
   return {c:{'准':'明','简':'平'}.get(c,c) for c in body['chars']}
  form=parse(encrypted(),mode='homework',decoder=decoder)
  self.assertEqual(form.questions[0].options,['明确','平明']);self.assertEqual(form.questions[0].option_values,['A','B'])
  self.assertEqual(form.questions[0].question_id,'answer406051140')
 def test_nested_encrypted_containers_are_not_decoded_twice(self):
  def decoder(body,state):return {c:{'准':'简','简':'生'}.get(c,c) for c in body['chars']}
  source=encrypted().replace('class="TiMu newTiMu"','class="TiMu newTiMu font-cxsecret"')
  q=parse(source,decoder=decoder).questions[0]
  self.assertEqual(q.options[0],'简确')
 def test_partial_font_map_is_rejected(self):
  with self.assertRaises(x.ExtractionRequired):parse(encrypted(),decoder=lambda *_:{})
 def test_gateway_uses_account_token_and_no_proxy_or_font_upload(self):
  captured={}
  response=NS(status_code=200,json=lambda:{'verified':True,'map':{'甲':'乙'}})
  def post(session,url,**kwargs):captured.update(url=url,proxy=session.trust_env,**kwargs);return response
  with patch.object(requests.Session,'post',post):self.assertEqual(x.decode_with_gateway({'fontBase64':FONT,'chars':'甲'},STATE),{'甲':'乙'})
  self.assertEqual(captured['url'],'http://127.0.0.1:12400/v1/fusion/decode-font');self.assertFalse(captured['proxy'])
  self.assertEqual(captured['headers']['Authorization'],'Bearer '+STATE['apiKey'])
 def test_unverified_or_incomplete_gateway_mapping_rejected(self):
  for body in ({'verified':False,'map':{'甲':'乙'}},{'verified':True,'map':{}},{'verified':True,'map':{'甲':'ab'}}):
   with patch.object(requests.Session,'post',return_value=NS(status_code=200,json=lambda:body)):
    with self.assertRaises(x.ExtractionRequired):x.decode_with_gateway({'fontBase64':FONT,'chars':'甲'},STATE)
 def test_stop_before_or_after_font_decode_blocks_extraction(self):
  state={**STATE,'runner':NS(wait_if_paused=lambda:False)}
  with self.assertRaises(x.ExtractionRequired),patch.object(requests.Session,'post',side_effect=AssertionError('no lookup')):x.decode_with_gateway({'fontBase64':FONT,'chars':'甲'},state)
 def test_untrusted_font_url_does_not_trigger_remote_download(self):
  source=encrypted().replace('data:font/ttf;base64,'+FONT,'https://untrusted.example/font.ttf')
  with self.assertRaises(x.ExtractionRequired):parse(source,decoder=lambda *_:self.fail('no remote font fetching'))
 def test_z_protected_executor_stops_before_search_and_submit_for_missing_font(self):
  from core.models import TaskPoint
  import answer_policy as policy
  class Store:
   def __init__(self):self.data={policy.KEY:{**STATE,'settings':{'thread':1,'period':1,'stopSecondWhenFinish':3,'answerWrapperHandlerTimeout':30,'upload':'force','randomWork-choice':True,'randomWork-complete':True}}}
   def get(self,key,default=None):return self.data.get(key,default)
   def set(self,key,value):self.data[key]=value
   def keys(self):return list(self.data)
  policy.install(Store())
  runner=NS(context={'course_id':'100','clazz_id':'200','cpi':'400'},wait_if_paused=lambda:True,sleep=lambda _:True,emit=lambda *a,**k:None,log=lambda *a,**k:None)
  task=TaskPoint(chapter_id='300',name='Reconstructed font fixture',task_type='workid',extra={'workid':'700','job_id':'600','property':{'workid':'700'}})
  executor=work.WorkExecutor(session=requests.Session())
  source=HTML.replace('fontLabel','font-cxsecret fontLabel')
  with patch.object(executor,'_load_work_page',return_value=('https://mooc1.chaoxing.com/work',source,False)),patch.object(requests.Session,'post',side_effect=AssertionError('No search or submit permitted')):
   result=executor.execute(task,runner)
  self.assertFalse(result.success);self.assertFalse(result.finished);self.assertTrue(task.extra.get('manual_required'))
  self.assertIn('字体',result.message);self.assertFalse(task.extra['completion_verified'])

if __name__=='__main__':
 result=unittest.TextTestRunner(verbosity=2).run(unittest.defaultTestLoader.loadTestsFromTestCase(ExtractionTests))
 data={'passed':result.wasSuccessful(),'tests':result.testsRun,'failures':len(result.failures),'errors':len(result.errors),'protectedParsers':True,'fixture':'reconstructed screenshot DOM; font mapping synthetic','network':'blocked'}
 (RECORD/'result.json').write_text(json.dumps(data,ensure_ascii=False,indent=2),encoding='utf8');print(json.dumps(data,ensure_ascii=False));sys.exit(0 if result.wasSuccessful() else 1)
