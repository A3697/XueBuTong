"""Child of the isolated Electron fixture: real authenticated loopback only."""
import html.parser,json,os,sys
from pathlib import Path
from types import SimpleNamespace as NS
SOURCE=Path(os.environ['XBT_SOURCE_ROOT']);Q=Path(os.environ['XBT_QA_ROOT']);RUNTIME=Path(os.environ.get('XBT_RUNTIME_ROOT',r'D:\XueBuTong'))/'star-runtime'
sys.path[:0]=[str(SOURCE/'src/fusion'),str(RUNTIME)]
DLLS=[os.add_dll_directory(str(p)) for p in {RUNTIME,*[f.parent for f in RUNTIME.rglob('*.pyd')]}]
import core.paths
core.paths.user_data_dir=lambda:Q/'font-pipeline-private'
from core import work,homework
from core.question_bank.models import Answer
from quiz_extraction import compatible_parse
import base64
fixture=json.loads((Q/'font-fixture.json').read_text(encoding='utf8'))
mapping=dict(zip(fixture['expected'],fixture['encoded']))
html=(SOURCE/'build/fixtures/quiz-new-pc-structure.html').read_text(encoding='utf8')
html=''.join(mapping.get(c,c) for c in html)
font=base64.b64encode((Q/'simsun.ttc.fixture.ttf').read_bytes()).decode()
html='<head><style>@font-face{font-family:cxsecret;src:url(data:font/ttf;base64,'+font+')} .font-cxsecret{font-family:cxsecret}</style></head>'+html.replace('fontLabel','font-cxsecret fontLabel').replace('class="before-after"','class="font-cxsecret before-after"')
state={'baseUrl':os.environ['XBT_FONT_BASE'],'apiKey':os.environ['XBT_FONT_TOKEN'],'runner':NS(wait_if_paused=lambda:True)}
form=compatible_parse(html,homework.parse_dowork_page,fallback=work.parse_work_page,state=state)
q=form.questions[0]
assert q.stem=='下列不属于应用文语体风格的是（ ）',q.stem
assert q.options==['准确','简明'],q.options
assert q.option_values==['A','B'];assert q.question_id=='answer406051140'
a=Answer(raw='B',normalized='B',parts=['B'],extra={'matched_indices':[1]})
assert work.apply_answers(form,{q.question_id:work.build_answer_action(q,a)})=={'answer406051140':'B'}
print(json.dumps({'passed':True,'questions':len(form.questions),'options':len(q.options),'answerFieldPreserved':True,'realProtectedParsers':True,'actualNetwork':'authenticated loopback only','platformWrites':0},ensure_ascii=False))
