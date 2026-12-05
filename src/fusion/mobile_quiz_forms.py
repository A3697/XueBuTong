"""Mobile blank controls and reading subquestions, using the official form fields.

The mobile page's getReadComprehensionAnswer serializes an array containing one
child-ID dictionary. HTTP submission and completion confirmation stay native.
"""
from dataclasses import replace
from functools import wraps
from html import unescape
import json
import re


def _text(node):
    if node.tag in ('script', 'style'):
        return ''
    if node.tag in ('img', 'audio', 'video', 'iframe'):
        return node.html()
    body = ''.join(_text(c) if hasattr(c, 'tag') else c for c in node.children)
    return body + ('\n' if node.tag in ('p', 'div', 'br', 'li') else '')


def _clean(node):
    return re.sub(r'[ \t\xa0]+', ' ', unescape(_text(node))).strip()


def augment_mobile(form, roots):
    from quiz_extraction import ExtractionRequired
    if not any(n.has('singleQuesId') and n.has('Py-mian1') for n in roots):
        return form, set()
    questions = {_identity(q.question_id): q for q in form.questions}
    fields = list(form.fields)
    composites, covered = {}, set()
    for root in roots:
        if not root.has('singleQuesId') or not root.has('Py-mian1'):
            continue
        nodes = list(root.walk())
        type_input = next((n for n in nodes if n.tag == 'input' and
            re.fullmatch(r'answertype\d+', n.attrs.get('name', ''))), None)
        if type_input is None:
            continue
        qid = type_input.attrs['name'][10:]
        qtype = type_input.attrs.get('value')
        if qtype == '19':
            raise ExtractionRequired('听力复合题需要音频材料，请在官方页面听取后作答；未当作空白测试提交')
        if qtype == '2' and qid in questions:
            controls = [n for n in nodes if n.tag == 'textarea' and
                re.fullmatch('answer' + re.escape(qid) + r'\d*', n.attrs.get('name', ''))]
            names = [n.attrs['name'] for n in controls]
            if not names or len(set(names)) != len(names):
                raise ExtractionRequired('填空题输入框未完整识别，请在官方页面查看后重试')
            questions[qid] = replace(questions[qid], answer_num=len(names), fill_fields=names)
            # The native mobile parser reads inputs but misses textarea values.
            # Preserve the server's saved blanks for submission readback checks.
            saved = {n.attrs['name']: n.text() for n in controls}
            fields = [(key, value) for key, value in fields if key not in saved]
            fields.extend(saved.items())
        if qtype != '15':
            continue
        from core.work import WorkQuestion
        title = next((n for n in nodes if n.has('Py-m1-title')), None)
        groups = [n for n in nodes if n.has('readComprehension')]
        if title is None or len(groups) != 1:
            raise ExtractionRequired('阅读理解材料或子题结构未完整识别，请在官方页面查看')
        children = [n for n in groups[0].children if hasattr(n, 'tag')]
        entries = []
        for i, child in enumerate(children):
            if child.attrs.get('name') != 'readCompreHension-childType':
                continue
            if (i + 2 >= len(children) or children[i+1].attrs.get('name') != 'readCompreHension-childId'
                    or children[i+2].tag != 'ul'):
                raise ExtractionRequired('阅读理解子题字段不完整')
            subid, kind = children[i+1].attrs.get('value', ''), child.attrs.get('value')
            if not re.fullmatch(r'[A-Za-z0-9-]{1,80}', subid) or kind not in ('0', '1', '3'):
                raise ExtractionRequired('阅读理解包含尚未支持的子题，请在官方页面作答')
            group = children[i+2]
            stem = next((n for n in group.walk() if n.has('ans-cc')), None)
            options, values = [], []
            for li in group.children:
                if not hasattr(li, 'tag') or li.tag != 'li' or li.attrs.get('data') != 'answer':
                    continue
                value = next((n.attrs.get('id-param') for n in li.walk() if n.tag == 'em'), None)
                content = next((n for n in li.walk() if n.has('type14')), None)
                if not value or content is None or not _clean(content):
                    raise ExtractionRequired('阅读理解选项不完整')
                options.append(_clean(content)); values.append(value)
            if stem is None or not _clean(stem) or len(options) < 2 or len(set(values)) != len(values):
                raise ExtractionRequired('阅读理解子题或选项不完整')
            key = 'answer' + qid + '__' + subid
            q = WorkQuestion(stem=_clean(title) + '\n子题：' + _clean(stem), qtype=int(kind),
                question_id=key, options=options, option_values=values)
            questions[key] = q
            entries.append((key, subid, int(kind)))
        if not entries or len({s for _, s, _ in entries}) != len(entries):
            raise ExtractionRequired('阅读理解子题缺失或标识重复')
        questions.pop(qid, None)
        composites['answer' + qid] = entries
        covered.add(qid)
    result = replace(form, questions=list(questions.values()), fields=fields)
    if composites:
        result._fusion_composites = composites
    return result, covered


def _identity(value):
    return str(value).removeprefix('answer')


def composite_answers(form, answers, original):
    """Translate only synthetic child fields to the server's parent JSON field."""
    fields = original(form, answers)
    for parent, entries in getattr(form, '_fusion_composites', {}).items():
        try:
            saved = json.loads(dict(form.fields).get(parent) or '[{}]')
            saved = saved[0] if isinstance(saved, list) and len(saved) == 1 and isinstance(saved[0], dict) else {}
        except (ValueError, TypeError):
            saved = {}
        value = {}
        for key, subid, kind in entries:
            answer = fields.pop(key, '') if key in answers else saved.get(subid, {}).get('answer', '')
            if key in answers and kind == 3 and answer != '':
                answer = str(answer).lower() in ('true', '1', 'a', '对', '正确')
            value[subid] = {'type': kind, 'answer': answer}
            fields.pop(key, None)
        fields[parent] = json.dumps([value], ensure_ascii=False, separators=(',', ':'))
    return fields


def install(module):
    original = module.apply_answers
    if getattr(original, '_fusion_composite', False):
        return
    def apply(form, answers):
        return composite_answers(form, answers, original)
    apply._fusion_composite = True
    module.apply_answers = apply
    original_submit = module.submit_work

    @wraps(original_submit)
    def submit(session, form, answer_fields, *args, **kwargs):
        # The native HTTP builder derives answerwqbid from form.questions.
        # Search uses synthetic children; submission must use the real parent
        # IDs, or the platform rejects the otherwise valid JSON with code-2.
        composites = getattr(form, '_fusion_composites', {})
        if composites:
            from core.work import WorkQuestion
            parents = {key:parent for parent, entries in composites.items() for key, _, _ in entries}
            questions, emitted = [], set()
            for question in form.questions:
                parent = parents.get(question.question_id)
                if parent is None:
                    questions.append(question)
                elif parent not in emitted:
                    questions.append(WorkQuestion(question_id=parent, qtype=15, stem=question.stem))
                    emitted.add(parent)
            form = replace(form, questions=questions)
        return original_submit(session, form, answer_fields, *args, **kwargs)
    module.submit_work = submit
