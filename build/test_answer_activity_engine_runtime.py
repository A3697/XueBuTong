"""Actual shipped engine/runner identity and structured answer event emission.

Acquisition and answer result are synthetic, all network connects are forbidden,
and the data store is isolated. No login or platform task submission occurs.
"""
import html.parser, json, os, socket, sys, tempfile
from pathlib import Path
from types import SimpleNamespace as NS

SOURCE=Path(__file__).resolve().parents[1]
RUNTIME=Path(os.environ['XBT_RUNTIME_ROOT'])/'star-runtime'
RECORD=Path(tempfile.mkdtemp(prefix='answer-engine-identity-',dir=os.environ['XBT_QA_ROOT']))
os.chdir(RECORD);sys.path[:0]=[str(SOURCE/'src/fusion'),str(RUNTIME)]
DLLS=[os.add_dll_directory(str(p)) for p in {RUNTIME,*[x.parent for x in RUNTIME.rglob('*.pyd')]}]
def blocked(*args,**kwargs):raise AssertionError('fixture network forbidden')
socket.socket.connect=blocked;socket.socket.connect_ex=blocked;socket.create_connection=blocked
import core.paths
core.paths.user_data_dir=lambda:RECORD
from core.storage import KeyValueStore
from core.models import Course,TaskPoint
from core.taskpoint import Chapter
from core.scheduler import TaskResult
from core.work import WorkForm,WorkQuestion
from core.question_bank.models import Question,QuestionType,Answer,QueryResult
from engine.models import QueueItem
from engine.app import AppEngine
from integration_state import IntegrationState
from answer_policy import SearchBatch,wait_before_submission,watchdog_event

store=KeyValueStore(RECORD/'store.json');store.set('config.max_retry',0)
events=[];observations=[];completed_states=[]
engine=AppEngine(store=store,emit=events.append,base_dir=RECORD)
engine.session=NS();engine.user=NS(uid='synthetic',name='Synthetic')
course=Course(course_id='11',clazz_id='12',name='Synthetic')
engine.courses=[course]
item=QueueItem(course=course,chapter_id='0',lazy=True)
item.chapters=[Chapter(chapter_id='101',name='Synthetic chapter',jobcount=1,unfinishcount=1)]
item.tasks=[TaskPoint(chapter_id='101',name='Synthetic quiz',task_type='workid',index=0)]
item.chapter_points={'101':item.tasks};item.chapter_state={'101':'pending'};item.status='ready';engine.queue.append(item)
adapter=IntegrationState(engine,store,instrument_video=False)
def execute(task,runner):
    observed=runner._integration_state_adapter._runner_observation
    observations.append({'sameRunner':engine._runner is runner,'sameAdapter':runner._integration_state_adapter is adapter,
        'observationRunnerMatches':observed[0] is runner,'queueIndex':observed[2],
        'chapterId':observed[4][0].chapter_id,'taskCount':len(observed[4])})
    assert engine._runner is runner and observed[0] is runner
    form=WorkForm(questions=[WorkQuestion(stem='First fixture question',qtype=0,options=['A text','B text']),WorkQuestion(stem='Second fixture question',qtype=0,options=['A text','B text'])])
    state={'runner':runner,'form':form,'settings':{'thread':2},'queried':0,'found':0}
    batch=SearchBatch(state);batch.lookup=lambda q:QueryResult(success=True,answer=Answer(raw='A',normalized='A',parts=['A'],extra={}))
    try:
        for question in form.questions:
            batch.query(Question(stem=question.stem,qtype=QuestionType(0),options=question.options),None)
        wait_before_submission(state,0)
    finally:batch.close()
    completed_states.append(state);task.finished=True;task.extra['completion_verified']=True
    return TaskResult(success=True,finished=True,message='fixture completed')
engine.ensure_chapter_points=lambda current,chapter:current.chapter_points[chapter.chapter_id]
engine._run_one=lambda current,index,args:AppEngine._run_lazy(engine,current,index,{'workid':NS(execute=execute)},
    {'course_id':current.course.course_id,'clazz_id':current.course.clazz_id},bool(args.get('ignore_progress')))
result={'passed':False}
try:
    engine.start_run({'ignore_progress':False});engine._run_worker.join(8)
    assert not engine._run_worker.is_alive(),'fixture worker did not finish'
    assert len(observations)==1 and len(completed_states)==1,observations
    answer_events=[event for event in events if event['type']=='integration.answer-progress']
    assert [event['payload']['completed'] for event in answer_events]==[1,2],answer_events
    assert all(event['payload']['total']==2 and event['payload']['queue_index']==0 and event['payload']['chapter_id']=='101' for event in answer_events)
    waits=[event for event in events if event['type']=='integration.task-wait'];assert [event['payload']['seconds'] for event in waits]==[0,0],waits
    before=len(events);watchdog_event(completed_states[0],'integration.answer-progress',completed=3,total=3)
    assert len(events)==before,'stopped actual runner emitted late progress'
    result={'passed':True,'observations':observations,'answerEvents':answer_events,'waitEvents':waits,
        'lateEventSuppressed':True,'network':'disabled','actualEngineAndRunner':True}
finally:
    engine.stop_and_wait(timeout=5)
    (RECORD/'result.json').write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf8')
print(json.dumps(dict(result,record=str(RECORD)),ensure_ascii=True))
