"""Read supported compound question layouts without changing native control IDs."""
from html import escape
import re

from quiz_extraction import ExtractionRequired


def _text(node):
    if node.tag in ('script', 'style') or node.has('quesType'):
        return ''
    if node.tag == 'img':
        src = (node.attrs.get('src') or '').strip()
        if src.startswith('//'):
            src = 'https:' + src
        if not src.startswith(('https://', 'http://', 'data:image/')):
            raise ExtractionRequired('组合题图片地址无法识别，请在官方页面查看后作答')
        return '<img src="' + escape(src) + '">'
    if node.tag in ('audio', 'video', 'iframe', 'canvas'):
        raise ExtractionRequired('组合题包含无法提取的材料，请在官方页面查看后作答')
    body = ''.join(_text(c) if hasattr(c, 'tag') else c for c in node.children)
    return body + ('\n' if node.tag in ('p', 'div', 'br', 'li') else '')


def _clean(node):
    value = re.sub(r'[ \t\xa0]+', ' ', _text(node)).strip()
    if not value:
        raise ExtractionRequired('组合题材料、子题或选项为空')
    return value


def _all(node, cls):
    return [n for n in node.walk() if n.has(cls)]


def _one(nodes):
    if len(nodes) != 1:
        raise ExtractionRequired('组合题字段缺失或重复，请在官方页面检查')
    return nodes[0]


def _reading(passage, stem, options, values, subid, kind, selected=''):
    if (not re.fullmatch(r'[A-Za-z0-9_-]{1,100}', subid or '') or kind not in ('0', '1', '3')
            or not 2 <= len(options) <= 26 or len(options) != len(set(values))
            or len(options) != len(values) or not all(values)):
        raise ExtractionRequired('阅读理解子题、题型或选项无法完整识别')
    title = '【阅读原文】\n' + passage + '\n\n【本题】\n' + _clean(stem)
    return subid, int(kind), title, options, values, selected


def mobile_reading(root):
    title = _one(_all(root, 'Py-m1-title'))
    passage = _clean(title)
    if not re.sub(r'^\s*[\[【（(]?阅读理解[题\]】）)]*', '', passage).strip():
        raise ExtractionRequired('阅读理解原文为空')
    group = _one(_all(root, 'readComprehension'))
    type_key, id_key = 'readCompreHension-childType', 'readCompreHension-childId'
    children = [n for n in group.children if hasattr(n, 'tag')]
    markers = [n for n in children if n.attrs.get('name') in (type_key, id_key) or n.tag == 'ul']
    if not markers or len(markers) % 3:
        raise ExtractionRequired('阅读理解子题字段不完整')
    for i in range(0, len(markers), 3):
        kind, ident, row = markers[i:i+3]
        if kind.attrs.get('name') != type_key or ident.attrs.get('name') != id_key or row.tag != 'ul':
            raise ExtractionRequired('阅读理解子题字段错位')
        stem = _one(_all(row, 'ans-cc'))
        options, values = [], []
        for li in row.children:
            if not hasattr(li, 'tag') or li.tag != 'li' or li.attrs.get('data') != 'answer':
                continue
            label = _one([n for n in li.walk() if n.tag == 'em' and n.attrs.get('id-param')])
            options.append(_clean(_one(_all(li, 'type14'))))
            values.append(label.attrs['id-param'])
        yield _reading(passage, stem, options, values, ident.attrs.get('value'), kind.attrs.get('value'))


def _label(node):
    return _clean(node).rstrip('.．、').strip()


def pc_reading(root, qid):
    passage = _clean(_one([n for n in root.walk() if n.tag == 'h3' and n.has('mark_name')]))
    group = _one(_all(root, 'readComprehensionQues'))
    if group.attrs.get('data', qid) != qid:
        raise ExtractionRequired('阅读理解父题标识不一致')
    rows = _all(group, 'reading_answer')
    if len(_all(group, 'reader_answer_tit')) != len(rows):
        raise ExtractionRequired('阅读理解子题数量不一致')
    for row in rows:
        # qtid addresses a DOM control. itemId is the key used by
        # setReadComprehensionAnswer in the parent's submitted JSON.
        stem = _one(_all(row, 'reader_answer_tit'))
        item = _one([n for n in row.walk() if n.attrs.get('itemid')] or [row])
        control = _one([n for n in row.walk() if n.tag == 'input' and
                        n.attrs.get('id', '').startswith('answer'+qid)])
        qtid = control.attrs['id'][6:]
        if item.attrs.get('data', qtid) != qtid:
            raise ExtractionRequired('阅读理解子题与作答控件不一致')
        subid = item.attrs.get('itemid') or qtid[len(qid):]
        kind = item.attrs.get('qtype')
        badges = _all(row, 'read_type')
        if badges:
            badge = _clean(_one(badges)).strip('()（）【】 ')
            shown = {'单选题': '0', '多选题': '1', '判断题': '3'}.get(badge)
            if kind and shown != kind:
                raise ExtractionRequired('阅读理解子题类型不一致')
            kind = shown
        options, values, checked = [], [], []
        for option in _all(row, 'hoverDiv'):
            marker = _one(_all(option, 'num_option'))
            values.append(marker.attrs.get('data') or _label(marker))
            options.append(_clean(_one(_all(option, 'answer_p'))))
            if marker.has('check_answer') or marker.has('check_answer_dx'):
                checked.append(values[-1])
        selected = control.attrs.get('value', '')
        if checked and kind in ('0', '1'):
            if selected and set(selected) != set(checked):
                raise ExtractionRequired('阅读理解勾选项与已保存选项不一致，未覆盖原作答')
            selected = selected or ''.join(checked)
        yield _reading(passage, stem, options, values, subid, kind, selected)


def matching(root, qid):
    title = _one([n for n in root.walk() if n.tag == 'h3' and n.has('mark_name')] or _all(root, 'Py-m1-title'))
    group = _one(_all(root, 'bTypeWrap'))
    if group.attrs.get('data', qid) != qid:
        raise ExtractionRequired('信息匹配父题标识不一致')
    paragraphs = {}
    sources = _one(_all(group, 'stem_answer'))
    for row in (n for n in sources.children if hasattr(n, 'tag') and n.has('clearfix')):
        letter = _label(_one(_all(row, 'fl')))
        if not re.fullmatch('[A-Z]', letter) or letter in paragraphs:
            raise ExtractionRequired('信息匹配段落编号重复或缺失')
        paragraphs[letter] = _clean(_one(_all(row, 'p_wid805')))
    rows = _all(group, 'B-answer-ct')
    if (len(paragraphs) < 2 or len(paragraphs) != len(_all(sources, 'p_wid805'))
            or len(_all(group, 'B-answerCon')) != len(rows) or len(_all(group, 'B-tit')) != len(rows)):
        raise ExtractionRequired('信息匹配段落或子题不完整')
    source = _clean(title) + '\n\n【阅读原文】\n' + '\n'.join(
        '[' + label + '] ' + text for label, text in paragraphs.items())
    for index, row in enumerate(rows, 1):
        stem = _clean(_one(_all(row, 'B-tit')))
        box = _one(_all(row, 'B-answerCon'))
        controls = [c for c in box.children if getattr(c, 'tag', '') == 'span']
        values = [c.attrs.get('data') for c in controls]
        if len(values) != len(paragraphs) or set(values) != set(paragraphs):
            raise ExtractionRequired('信息匹配选项与段落不一致')
        selected = ''.join(c.attrs['data'] for c in controls if c.has('check_answer'))
        prompt = source + '\n\n【本题】\n根据上文，选择与下列陈述最相符的段落字母。\n' + stem
        # The search gateway labels options A..Z by position. Bind a choice
        # to the same letter even when the HTML lists controls out of order.
        values = sorted(values)
        if values != list('ABCDEFGHIJKLMNOPQRSTUVWXYZ'[:len(values)]):
            raise ExtractionRequired('信息匹配段落标签不连续')
        yield str(index), 0, prompt, ['段落 ' + v for v in values], values, selected
