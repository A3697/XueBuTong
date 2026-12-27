"""Structured watchdog progress around unique question results and expected waits."""
import html.parser,json,os,sys,tempfile,unittest
from pathlib import Path
from types import SimpleNamespace as NS
from unittest.mock import patch
SOURCE=Path(__file__).resolve().parents[1];R=Path(os.environ['XBT_RUNTIME_ROOT'])/'star-runtime';Q=Path(tempfile.mkdtemp(prefix='answer-activity-',dir=os.environ['XBT_QA_ROOT']))
os.chdir(Q);sys.path[:0]=[str(SOURCE/'src/fusion'),str(R)]
DLLS=[os.add_dll_directory(str(p)) for p in {R,*[f.parent for f in R.rglob('*.pyd')]}]
import core.paths
core.paths.user_data_dir=lambda:Q
from core.work import WorkForm,WorkQuestion
from core.question_bank.models import Question,QuestionType,Answer,QueryResult
import answer_policy as policy
class ActivityTests(unittest.TestCase):
 def setUp(self):
  self.events=[];self.runner=NS(sleep=lambda seconds:True);self.engine=NS(_runner=self.runner,_emit_fn=self.events.append)
  self.runner._integration_state_adapter=NS(engine=self.engine,_runner_observation=(self.runner,None,2,False,[NS(chapter_id='chapter-fixture')]))
  self.state={'runner':self.runner,'settings':{'thread':2},'queried':0,'found':0,'form':WorkForm(questions=[WorkQuestion(stem='First question',qtype=0,options=['A text','B text']),WorkQuestion(stem='Second question',qtype=0,options=['A text','B text'])])}
 def question(self,title):return Question(stem=title,qtype=QuestionType(0),options=['A text','B text'])
 def test_unique_hit_and_miss_advance_but_repeated_question_does_not(self):
  batch=policy.SearchBatch(self.state)
  batch.lookup=lambda q:QueryResult(success=q.stem.startswith('First'),answer=Answer(raw='A',normalized='A',parts=['A'],extra={}) if q.stem.startswith('First') else None)
  try:
   batch.query(self.question('First question'),None);batch.query(self.question('First question'),None);batch.query(self.question('Second question'),None)
  finally:batch.close()
  self.assertEqual([e['payload']['completed'] for e in self.events],[1,2]);self.assertEqual([e['payload']['total'] for e in self.events],[2,2])
  self.assertEqual((self.state['queried'],self.state['found']),(2,1))
  self.assertTrue(all(e['type']=='integration.answer-progress' for e in self.events));self.assertTrue(all(e['payload']['batch_id']==batch.batch_id for e in self.events))
  self.assertTrue(all(e['payload']['queue_index']==2 and e['payload']['chapter_id']=='chapter-fixture' for e in self.events))
 def test_lookup_error_never_claims_progress(self):
  batch=policy.SearchBatch(self.state)
  def failed(q):raise ValueError('synthetic provider error')
  batch.lookup=failed
  try:
   with self.assertRaises(policy.SearchFailure):batch.query(self.question('First question'),None)
  finally:batch.close()
  self.assertEqual(self.events,[])
 def test_expected_wait_clears_after_success_stop_and_exception(self):
  for outcome in (True,False,RuntimeError('stopped')):
   self.events.clear()
   def sleep(seconds):
    if isinstance(outcome,Exception):raise outcome
    return outcome
   self.runner.sleep=sleep
   if isinstance(outcome,Exception):
    with self.assertRaises(RuntimeError):policy.wait_before_submission(self.state,9999)
   else:self.assertIs(policy.wait_before_submission(self.state,9999),outcome)
   self.assertEqual([e['payload']['seconds'] for e in self.events],[9999,0]);self.assertTrue(all(e['type']=='integration.task-wait' for e in self.events))
 def test_stopped_or_replaced_runner_never_emits_late_progress(self):
  self.engine._runner=NS();policy.watchdog_event(self.state,'integration.answer-progress',completed=1,total=2);self.assertEqual(self.events,[])
 def test_runner_without_adapter_retains_original_sleep_behavior(self):
  self.assertTrue(policy.wait_before_submission({'runner':NS(sleep=lambda seconds:seconds==5)},5));self.assertEqual(self.events,[])
if __name__=='__main__':
 result=unittest.TextTestRunner(verbosity=2).run(unittest.defaultTestLoader.loadTestsFromTestCase(ActivityTests));data={'passed':result.wasSuccessful(),'tests':result.testsRun,'errors':len(result.errors),'failures':len(result.failures)}
 (Q/'result.json').write_text(json.dumps(data,indent=2),encoding='utf8');print(json.dumps(data));sys.exit(0 if result.wasSuccessful() else 1)
