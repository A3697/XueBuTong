"""Narrow shared rule for tasks requiring the learner's uploaded materials."""
import json
from pathlib import Path
import re
import unicodedata
from html import unescape

RULES=json.loads(Path(__file__).with_name('manual-materials.json').read_text('utf8'))
PATTERNS={key:re.compile(RULES[key],re.I) for key in
          ('action','materials','personalMedia','capture','questionCues','negativeRequirement','directive','bareUpload','destination','hardQuestion')}

def reason(title,kind='short'):
    if kind in ('single','multiple','judgement',0,1,3):return ''
    text=unicodedata.normalize('NFKC',unescape(re.sub(r'<[^>]*>',' ',str(title or ''))))
    # Preserve material context for an upload-to-answer-area continuation.
    text=re.sub(RULES['uploadContinuation'],' ',text,flags=re.I)
    clauses=[]
    for part in re.split(r'[。；;?!！？\n，,]+|(?:但是|但)(?=请|务必|必须|需要|须)',text):
        question,action=PATTERNS['questionCues'].search(part),PATTERNS['action'].search(part)
        split=not PATTERNS['hardQuestion'].search(part) and question and action and question.start()<action.start()
        clauses.extend(re.split(r'并(?=上传|上载|提交|上交)',part) if split else [part])
    for part in clauses:
        part=re.sub(r'\s+',' ',part).strip()
        action=PATTERNS['action'].search(part)
        if not action or PATTERNS['negativeRequirement'].search(part):continue
        if not any(PATTERNS[key].search(part) for key in ('materials','personalMedia','capture')):continue
        directive=PATTERNS['directive'].search(part[:action.start()])
        question=PATTERNS['questionCues'].search(part)
        if question and (not directive or question.start()<action.start()):continue
        if (directive or PATTERNS['bareUpload'].search(part)
                or PATTERNS['capture'].search(part) and PATTERNS['destination'].search(part)):
            return RULES['reason']
    return ''
