"""Confirm remote quiz state instead of trusting an HTTP success acknowledgement.

Only the existing chapter/homework endpoints are used. A failed confirmation never
causes another final submission. At most one save of the same answers is attempted
when the refreshed, still-editable form proves the first write did not persist.
"""
from copy import deepcopy
from functools import wraps
from html import unescape
import json
import re
from urllib.parse import parse_qsl, urlsplit

QUIZ_TYPES = frozenset(('work', 'workid', 'quiz', 'homework'))
REVISION_KEY = 'integration.quiz_confirmation_revision'


def migrate_unverified_cache(store):
    if store.get(REVISION_KEY) == 1:
        return
    for key in store.keys():
        if not str(key).startswith('engine.chapter_cache.'):
            continue
        cached = deepcopy(store.get(key))
        changed = False
        if not isinstance(cached, dict):
            continue
        for rows in cached.values():
            for row in rows if isinstance(rows, list) else []:
                if (isinstance(row, dict) and row.get('type') in QUIZ_TYPES
                        and row.get('done') and not any(row.get(key) is True for key in
                            ('completion_verified', 'server_done', 'isPassed'))):
                    row.update(done=False, completion_verified=False)
                    changed = True
        if changed:
            store.set(key, cached)
    snapshot = deepcopy(store.get('integration.queue'))
    changed = False
    for item in snapshot.get('items', []) if isinstance(snapshot, dict) else []:
        if not isinstance(item, dict):
            continue
        states = item.get('task_states', {})
        groups = list((item.get('chapter_points') or {}).items())
        groups.append(('', item.get('tasks', [])))
        groups.append(('homework', item.get('homeworks', [])))
        item_changed = False
        for cid, rows in groups:
            for row in rows if isinstance(rows, list) else []:
                if (not isinstance(row, dict) or row.get('task_type') not in QUIZ_TYPES
                        or any(row.get(key) is True for key in ('completion_verified', 'server_done', 'isPassed'))):
                    continue
                row.update(finished=False, completion_verified=False)
                chapter = str(cid or row.get('chapter_id', ''))
                task_key = chapter + ':' + str(row.get('index', 0))
                if states.get(task_key) in ('done', 'ok', 'skipped', 'server_done'):
                    states[task_key] = 'pending'
                if item.get('chapter_state', {}).get(chapter) == 'done':
                    item['chapter_state'][chapter] = 'pending'
                item_changed = True
        if item_changed:
            if item.get('status') == 'done':
                item['status'] = 'ready'
            changed = True
    if changed:
        store.set('integration.queue', snapshot)
    # Historical task.progress records and all videos, accounts and queues remain.
    store.set(REVISION_KEY, 1)


def install_local_progress_guard(store):
    from core.scheduler import TaskRunner
    original = TaskRunner._is_done
    if getattr(original, '_fusion_quiz_confirmation', False):
        return

    @wraps(original)
    def is_done(self, progress, key, task):
        if getattr(task, 'task_type', '') in ('image', 'attachment'):
            return (getattr(task, 'extra', {}) or {}).get('isPassed') is True
        if getattr(task, 'task_type', '') in QUIZ_TYPES:
            extra = getattr(task, 'extra', {}) or {}
            policy = store.get('config.fusion_answer_policy') or {}
            settings = policy.get('settings', {})
            optional = (task.task_type != 'homework' and extra.get('is_job') is False
                        and not settings.get('work-when-no-job'))
            # Fresh platform completion is useful; an old local "done" alone is
            # not. Optional chapter quizzes keep the user's original skip policy.
            if not optional and not extra.get('isPassed'):
                if task.task_type != 'homework' or not getattr(task, 'finished', False):
                    return False
        return original(self, progress, key, task)
    is_done._fusion_quiz_confirmation = True
    TaskRunner._is_done = is_done


def _normal(value):
    text = unescape(str(value if value is not None else '')).replace('\r\n', '\n').strip()
    # The platform may escape Unicode or reorder keys when returning a
    # composite. Array order and the difference between false and 0 matter.
    if text.startswith(('[', '{')):
        try:
            return json.dumps(json.loads(text), sort_keys=True, separators=(',', ':'))
        except ValueError:
            pass  # Plain text answers can also begin with a bracket.
    return text


_FORM_IDS = frozenset(('courseid', 'classid', 'clazzid', 'cpi', 'knowledgeid', 'jobid',
                       'workid', 'workrelationid', 'workanswerid', 'answerid'))


def _form_identity(form):
    # Keep the refreshed form's new token/signature, but never move a draft
    # across courses, attempts, or different children under the same parent.
    action = urlsplit(getattr(form, 'action', '') or '')
    ids = []
    for key, value in [*form.fields, *parse_qsl(action.query, keep_blank_values=True)]:
        name = key.lower().lstrip('_')
        if name in _FORM_IDS or re.fullmatch(r'answertype\d+', name):
            ids.append((name, str(value)))
        elif re.fullmatch(r'answer\d+', name):
            ids.append((name, ''))
    questions = [(q.question_id, q.qtype, tuple(q.option_values), tuple(getattr(q, 'options', ())))
                 for q in getattr(form, 'questions', ())]
    return (action.scheme, action.netloc, action.path, getattr(form, 'method', 'post'),
            sorted(ids), questions)


def _retry_safe(form, original, answers):
    before = dict(original.fields) if original is not None else {}
    current = dict(form.fields)
    # Some reading pages expose a checked child without filling the hidden
    # parent JSON. A change there still represents a newer draft.
    previous_choices = getattr(original, '_fusion_saved', {})
    choices = getattr(form, '_fusion_saved', {})
    for key in choices.keys() | previous_choices.keys():
        parent = key.partition('__')[0]
        if (parent in answers and choices.get(key) != previous_choices.get(key)
                and _normal(before.get(parent)) == _normal(current.get(parent))):
            return False
    # An independently changed draft (including a newly cleared selection)
    # takes precedence. The retry posts the complete set of answer fields.
    return (any(_normal(value) for value in answers.values())
            and sum(key in answers for key, _ in form.fields) == len(answers)
            and all(key in current and _normal(current[key]) in
                    (_normal(before.get(key)), _normal(value)) for key, value in answers.items()))


def _saved(form, answers):
    fields = dict(form.fields)
    expected = {key: value for key, value in answers.items() if _normal(value)}
    return bool(expected) and all(key in fields and _normal(fields[key]) == _normal(value)
                                  for key, value in expected.items())


_WORK_PATH = '/mooc-ans/mooc2/work/'
_RECEIPT_IDS = ('courseid', 'classid', 'cpi', 'workid', 'answerid')


def _homework_ids(url):
    ids = {}
    for key, value in parse_qsl(url.query, keep_blank_values=True):
        key = key.lower().lstrip('_').replace('clazzid', 'classid')
        if key in _RECEIPT_IDS:
            unassigned = key == 'answerid' and value == '0'
            if key in ids or not (unassigned or re.fullmatch(r'[1-9][0-9]*', value)):
                return {}
            ids[key] = value
    return ids if len(ids) == len(_RECEIPT_IDS) else {}


def _homework_receipt(task_url, response, native_graded):
    """Accept a read-only PC receipt only for the requested learner and attempt."""
    from quiz_extraction import Document
    task, page = urlsplit(task_url), urlsplit(response.url)
    if (task.scheme != 'https' or page.scheme != 'https' or task.netloc != page.netloc
            or not re.fullmatch(r'mooc[0-9-]*\.chaoxing\.com', task.netloc, re.I)
            or task.path != _WORK_PATH + 'task'):
        return False
    expected, actual = _homework_ids(task), _homework_ids(page)
    if not expected or not actual or actual['answerid'] == '0':
        return False
    # The task list uses 0 until the first answer record is created.
    if expected['answerid'] == '0':
        expected['answerid'] = actual['answerid']
    if expected != actual:
        return False

    nodes, text = [], []

    def visit(node):
        if (node.tag in ('script', 'style', 'template', 'noscript') or 'hidden' in node.attrs
                or re.search(r'display\s*:\s*none|visibility\s*:\s*hidden', node.attrs.get('style') or '', re.I)):
            return
        nodes.append(node)
        for child in node.children:
            if isinstance(child, str):
                text.append(child)
            else:
                visit(child)

    visit(Document(response.text).root)
    for node in nodes:
        name = (node.attrs.get('name') or node.attrs.get('id') or '').lower().lstrip('_').replace('clazzid', 'classid')
        if node.tag == 'input' and name in actual and node.attrs.get('value') != actual[name]:
            return False
        if (node.tag in ('form', 'textarea') or node.has('completeBtn') or node.has('answerInput')
                or node.attrs.get('contenteditable') == 'true'
                or node.tag == 'input' and (re.fullmatch(r'(?:answer|answertype)\d+', name)
                                            or node.attrs.get('type') in ('radio', 'checkbox', 'submit'))):
            return False
    content = ''.join(text)
    if re.search(r'未提交|提交失败|待提交|继续作答|退回重做|暂存成功', content):
        return False
    if page.path == _WORK_PATH + 'prompt':
        return (any(node.has('subSucess') for node in nodes) and '查看详情' in content
                and bool(re.search(r'提交时间\s*[:：]\s*(?:\d{4}-)?\d{1,2}-\d{1,2}\s+\d{1,2}:\d{2}', content)))
    if page.path == _WORK_PATH + 'view':
        return ('作业详情' in content and any(node.has('questionLi') for node in nodes)
                and any(node.has('marking_dui') or node.has('marking_cuo') or node.has('mark_score') for node in nodes)
                and any(node.has('stuAnswerContent') or node.has('rightAnswerContent') for node in nodes))
    return (page.path == _WORK_PATH + 'task' and native_graded
            and any(node.tag == 'title' and node.text().strip() in ('已提交', '已完成', '已批阅') for node in nodes))


def _read(executor, task, runner, module):
    from core.scheduler import TaskResult
    from core import work
    if task.task_type != 'homework':
        loaded = executor._load_work_page(task, runner.context, *executor._resolve_ids(task))
        if isinstance(loaded, TaskResult):
            if loaded.success and loaded.finished:
                return None, True
            raise ValueError('quiz_page_unavailable')
        return module.parse_work_page(loaded[1]), False
    url = (getattr(task, 'extra', {}) or {}).get('task_url', '')
    if not url:
        raise ValueError('homework_page_unavailable')
    response = executor.session.get(url, timeout=executor.timeout)
    response.raise_for_status()
    # A graded detail page also contains questionLi nodes. Feeding it to the
    # editable parser would report missing inputs before we can verify it.
    path = urlsplit(response.url).path
    native_graded = work.page_is_graded(response.text)
    if path in (_WORK_PATH + 'prompt', _WORK_PATH + 'view') or native_graded:
        if _homework_receipt(url, response, native_graded):
            return None, True
        raise ValueError('homework_receipt_unconfirmed')
    form = module.parse_dowork_page(response.text)
    if not form.questions or not form.action:
        raise ValueError('homework_page_unavailable')
    return form, False


def _job_complete(executor, task, runner):
    extra = getattr(task, 'extra', {}) or {}
    if task.task_type == 'homework' or not extra.get('is_job') or extra.get('fusion_forced_quiz'):
        return True
    from core.taskpoint import fetch_task_points_ex
    ctx = runner.context
    found = fetch_task_points_ex(executor.session, course_id=ctx['course_id'],
        clazz_id=ctx['clazz_id'], chapter_id=task.chapter_id, cpi=ctx.get('cpi', ''),
        use_cache=False)
    work_id, _ = executor._resolve_ids(task)
    matches = [row for row in found.points if row.task_type in ('work', 'workid')
               and executor._resolve_ids(row)[0] == work_id]
    if len(matches) != 1:
        raise ValueError('quiz_taskpoint_unconfirmed')
    return bool(matches[0].finished or (matches[0].extra or {}).get('isPassed'))


def verify_existing(executor, task, runner):
    """Read a skipped legacy quiz; never search, save answers, or submit it."""
    try:
        from core import work, homework
        _, graded = _read(executor, task, runner, homework if task.task_type == 'homework' else work)
        if graded and _job_complete(executor, task, runner):
            task.extra = dict(task.extra or {}, completion_verified=True)
            return True
    except Exception:
        pass
    return False


def confirm(executor, task, runner, module, state, original_submit):
    """Return (finished, message); confirmation failures deliberately stay partial."""
    try:
        # Parsing a readback may already have replaced state['form'].
        original = state.get('submitted_form') or state.get('form')
        form, graded = _read(executor, task, runner, module)
        if graded:
            if _job_complete(executor, task, runner):
                task.extra = dict(task.extra or {}, completion_verified=True)
                return True, '平台已确认提交/批阅并完成'
            return False, '测验已提交/批阅，但平台任务点仍未完成，请检查成绩或重做要求'
        answers = state.get('answer_fields') or {}
        if original is not None and _form_identity(original) != _form_identity(form):
            return False, '平台返回的作业或题目已变化，未重新保存，请检查作业'
        saved = _saved(form, answers)
        if not saved and answers and _retry_safe(form, original, answers) and runner.wait_if_paused():
            kwargs = dict(state.get('submit_kwargs') or {})
            kwargs['submit'] = False
            response = original_submit(executor.session, form, answers, **kwargs)
            if response.ok:
                refreshed, graded = _read(executor, task, runner, module)
                saved = (not graded and _form_identity(form) == _form_identity(refreshed)
                         and _saved(refreshed, answers))
        if saved:
            return False, ('答案已保存，平台仍可作答，未确认提交完成' if state.get('did_submit')
                           else '已重新读取并确认答案保存，未提交')
        return False, '平台未确认答案保存或提交，保留待完成状态，请重试'
    except Exception:
        return False, '未能重新读取平台状态，暂不标记完成；可稍后重试确认'
