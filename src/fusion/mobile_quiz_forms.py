"""Preserve native answer fields while exposing compound questions to the solver."""
from dataclasses import replace
from functools import wraps
import json
import re

from composite_questions import matching, mobile_reading, pc_reading
from quiz_extraction import ExtractionRequired


def _saved_children(raw, kind, children):
    if not raw.strip():
        return {}
    try:
        data = json.loads(raw)
        if data == []:
            return {}
        if kind == 20:
            saved = {str(row['name']): row['content'] for row in data}
            if len(saved) != len(data) or len(saved) != len(children):
                raise ValueError()
            return saved
        if len(data) != 1 or not isinstance(data[0], dict):
            raise ValueError()
        for sid, entry in data[0].items():
            if not isinstance(entry, dict) or str(entry.get('type')) != str(children[sid]):
                raise ValueError()
        return {sid: entry['answer'] for sid, entry in data[0].items()}
    except (ValueError, KeyError, IndexError, TypeError) as exc:
        raise ExtractionRequired('组合题已有答案格式不完整，未覆盖原作答') from exc


def _answer(value, qtype, options):
    if value is None or value == '':
        return ''
    if qtype == 3:
        raw = str(value).lower()
        if raw in ('true', 'false', '1', '0', '对', '错', '正确', '错误'):
            return 'true' if raw in ('true', '1', '对', '正确') else 'false'
    elif isinstance(value, str) and all(c in options for c in value):
        if len(set(value)) == len(value) and (qtype == 1 or len(value) == 1):
            return value
    raise ExtractionRequired('已保存的选项与当前题目不一致，未覆盖原作答')


def _identity(value):
    return str(value).removeprefix('answer')


def augment_mobile(form, roots):
    """Normalize reading, matching and mobile blanks; retain native form order."""
    if not roots:
        return form, set()
    from core.work import WorkQuestion
    questions = {_identity(q.question_id): q for q in form.questions}
    fields = list(form.fields)
    composites, covered, saved, order = {}, set(), {}, []
    for root in roots:
        if not (root.has('singleQuesId') or root.has('questionLi')):
            continue
        nodes = list(root.walk())
        type_input = next((n for n in nodes if n.tag == 'input' and
            re.fullmatch(r'answertype\d+', n.attrs.get('name', ''))), None)
        if type_input is None:
            if any(n.has('bTypeWrap') or n.has('readComprehensionQues') or n.has('readComprehension') for n in nodes):
                raise ExtractionRequired('组合题缺少父题类型字段，未提交')
            continue
        qid = type_input.attrs['name'][10:]
        qtype = type_input.attrs.get('value')
        mobile = root.has('Py-mian1')
        if qtype == '19':
            raise ExtractionRequired('听力复合题需要音频材料，请在官方页面听取后作答；未当作空白测试提交')
        if qtype == '2' and mobile and qid in questions:
            controls = [n for n in nodes if n.tag == 'textarea' and
                re.fullmatch('answer' + re.escape(qid) + r'\d*', n.attrs.get('name', ''))]
            names = [n.attrs['name'] for n in controls]
            if not names or len(set(names)) != len(names):
                raise ExtractionRequired('填空题输入框未完整识别，请在官方页面查看后重试')
            questions[qid] = replace(questions[qid], answer_num=len(names), fill_fields=names)
            blanks = {n.attrs['name']: n.text() for n in controls}
            fields = [(key, value) for key, value in fields if key not in blanks]
            fields.extend(blanks.items())
        if qtype not in ('15', '20'):
            order.append(qid)
            continue
        parent = 'answer' + qid
        inputs = [n for n in nodes if n.tag == 'input' and n.attrs.get('name') == parent]
        if len(inputs) != 1 or qid in covered or root.attrs.get('data', qid) != qid:
            raise ExtractionRequired('组合题父题编号或答案字段异常')
        if qtype == '20':
            rows = list(matching(root, qid))
        elif mobile:
            rows = list(mobile_reading(root))
        else:
            rows = list(pc_reading(root, qid))
        children = {row[0]: row[1] for row in rows}
        if not rows or len(children) != len(rows):
            raise ExtractionRequired('组合题子题缺失或标识重复')
        raw = inputs[0].attrs.get('value') or ''
        prior = _saved_children(raw, int(qtype), children)
        if not prior.keys() <= children.keys():
            raise ExtractionRequired('组合题已保存的子题标识不匹配')
        entries = []
        for sid, kind, title, options, values, selected in rows:
            key = parent + '__' + sid
            if key in questions:
                raise ExtractionRequired('组合题子题编号冲突')
            questions[key] = WorkQuestion(stem=title, qtype=kind, question_id=key,
                                          options=options, option_values=values)
            existing = _answer(prior.get(sid), kind, values)
            checked = _answer(selected, kind, values)
            if checked and existing and existing != checked:
                raise ExtractionRequired('组合题勾选项和已有草稿不一致，未覆盖原作答')
            if existing or checked:
                saved[key] = existing or checked
            entries.append((key, sid, kind))
            order.append(key)
        questions.pop(qid, None)
        # Avoid parser-dependent URL/HTML decoding of quoted JSON values.
        fields = [(k, v) for k, v in fields if k not in (parent, 'answertype'+qid)]
        fields.extend([('answertype'+qid, qtype), (parent, raw)])
        composites[parent] = (int(qtype), entries)
        covered.add(qid)
    if composites:
        questions = {key: questions[key] for key in dict.fromkeys([*order, *questions]) if key in questions}
    result = replace(form, questions=list(questions.values()), fields=fields)
    if composites:
        result._fusion_composites = composites
    native = dict(fields)
    for question in result.questions:
        key = question.question_id
        if question.qtype in (0, 1, 3) and native.get(key):
            saved[key] = _answer(native[key], question.qtype, question.option_values)
    if saved:
        result._fusion_saved = saved
    return result, covered


def composite_answers(form, answers, original):
    fields = original(form, answers)
    saved = getattr(form, '_fusion_saved', {})
    for parent, (qtype, entries) in getattr(form, '_fusion_composites', {}).items():
        choices, reading = [], {}
        for key, subid, kind in entries:
            value = fields.pop(key, '') if key in answers else ''
            value = saved.get(key, value)
            if qtype == 20:
                choices.append({'name': int(subid), 'content': value})
            else:
                if kind == 3 and value != '':
                    value = _answer(value, kind, ()) == 'true'
                reading[subid] = {'type': kind, 'answer': value}
        fields[parent] = json.dumps(choices if qtype == 20 else [reading],
                                    ensure_ascii=False, separators=(',', ':'))
    for key, value in saved.items():
        if '__' not in key:
            fields[key] = value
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
            parents = {key:parent for parent, (_, entries) in composites.items() for key, _, _ in entries}
            questions, emitted = [], set()
            for question in form.questions:
                parent = parents.get(question.question_id)
                if parent is None:
                    questions.append(question)
                elif parent not in emitted:
                    questions.append(WorkQuestion(question_id=parent, qtype=composites[parent][0], stem=question.stem))
                    emitted.add(parent)
            form = replace(form, questions=questions)
        return original_submit(session, form, answer_fields, *args, **kwargs)
    module.submit_work = submit
