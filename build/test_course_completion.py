"""Completion responses seen on the platform, including an empty valid catalogue."""
from pathlib import Path
import sys,unittest,types
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'src/fusion'))
from course_completion import explicit_remaining,read_completion

class CourseCompletion(unittest.TestCase):
 def test_live_braces_quotes_and_zero_are_explicit(self):
  for value,expected in [('{nextChapterId:0,unfinishCount:0}',0),('{nextChapterId:7,unfinishCount:92}',92),('{&quot;unfinishCount&quot;: 4}',4),('unfinishCount:3',3),('{unfinishCount:-1}',None),('{unfinishCount:1.5}',None),('{unfinishCount:0oops}',None),('nextChapterId:0',None)]:
   with self.subTest(value=value):self.assertEqual(explicit_remaining('<input id="_studystate" value="'+value+'"/>'),expected)
  self.assertIsNone(explicit_remaining('<html><li>empty error page</li></html>'))
 def test_empty_catalogue_requires_explicit_platform_state(self):
  course=types.SimpleNamespace(course_id='c',clazz_id='l',cpi='p',finished=False)
  engine=types.SimpleNamespace(find_course=lambda *_:course,course_progress=lambda **_: {},session=None)
  for html,known in [('<input id="_studystate" value="{nextChapterId:0,unfinishCount:0}"/>',True),('<html>login required</html>',False)]:
   engine.session=types.SimpleNamespace(get=lambda *_,**__:types.SimpleNamespace(status_code=200,text=html))
   def fetch(session,**_):session.get('fixture');return {},{}
   with patch.dict(sys.modules,{'core':types.ModuleType('core'),'core.taskpoint':types.SimpleNamespace(fetch_catalog_progress=fetch)}):
    result=read_completion(engine,'c','l',False)['task'];self.assertEqual(result['known'],known)
    if known:self.assertTrue(result['complete'])
 def _engine_and_catalog(self):
  course=types.SimpleNamespace(course_id='c',clazz_id='l',cpi='p',finished=False)
  engine=types.SimpleNamespace(find_course=lambda *_:course,course_progress=lambda **_:{'l':{'job_count':3,'job_finish_count':2}},session=types.SimpleNamespace(get=lambda *_,**__:types.SimpleNamespace(status_code=200,text='<input id="_studystate" value="{unfinishCount:1}"/>')))
  def fetch(session,**_):session.get('fixture');return {'chapter':{}},{}
  return engine,fetch
 def test_task_only_summary_keeps_catalog_semantics_and_never_reads_homework(self):
  engine,fetch=self._engine_and_catalog()
  def forbidden(*_,**__):raise AssertionError('Automatic summary must not request homework')
  with patch.dict(sys.modules,{'core':types.ModuleType('core'),'core.taskpoint':types.SimpleNamespace(fetch_catalog_progress=fetch),'core.homework':types.SimpleNamespace(fetch_homework_list=forbidden)}):
   result=read_completion(engine,'c','l',False)
  self.assertNotIn('homework',result);self.assertEqual(result['task'],{'known':True,'complete':False,'remaining':1,'source':'chapter_catalog','total':3,'done':2})
 def test_explicit_homework_summary_disables_automatic_verification_recovery(self):
  engine,fetch=self._engine_and_catalog();calls=[]
  def homework(*args,**kwargs):calls.append(kwargs);return [{'done':True},{'done':False}]
  with patch.dict(sys.modules,{'core':types.ModuleType('core'),'core.taskpoint':types.SimpleNamespace(fetch_catalog_progress=fetch),'core.homework':types.SimpleNamespace(fetch_homework_list=homework)}):
   result=read_completion(engine,'c','l',True)
  self.assertEqual(calls,[{'timeout':20,'recovery':False}]);self.assertEqual(result['homework'],{'known':True,'total':2,'done':1,'complete':False})
 def test_verification_failure_remains_unknown_instead_of_empty_complete(self):
  from homework_catalog import HomeworkListError
  engine,fetch=self._engine_and_catalog()
  def homework(*_,**__):raise HomeworkListError('verification_required','Fixture verification required')
  with patch.dict(sys.modules,{'core':types.ModuleType('core'),'core.taskpoint':types.SimpleNamespace(fetch_catalog_progress=fetch),'core.homework':types.SimpleNamespace(fetch_homework_list=homework)}):
   result=read_completion(engine,'c','l',True)
  self.assertFalse(result['homework']['known']);self.assertIsNone(result['homework']['complete']);self.assertNotIn('total',result['homework']);self.assertEqual(result['homework']['error'],'verification_required')

if __name__=='__main__':unittest.main(verbosity=2)
