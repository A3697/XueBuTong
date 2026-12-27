"""Chapter/homework DOM compatibility and local, display-font decoding.

The original field builders and submitters remain authoritative. The font
matcher is shared with OCS through the authenticated loopback gateway; question
text/font bytes are never sent to a remote recognition service.
"""
import base64
from dataclasses import replace
from html import escape
from html.parser import HTMLParser
import re


class ExtractionRequired(ValueError):
    pass


class Node:
    def __init__(self, tag='', attrs=(), parent=None):
        self.tag, self.attrs, self.parent, self.children = tag, dict(attrs), parent, []

    def has(self, name):
        return name in (self.attrs.get('class') or '').split()

    def walk(self):
        yield self
        for child in self.children:
            if isinstance(child, Node):
                yield from child.walk()

    def text(self):
        return ''.join(c.text() if isinstance(c, Node) else c for c in self.children)

    def html(self):
        content = ''.join(c.html() if isinstance(c, Node) else escape(c, quote=False) for c in self.children)
        if not self.tag:
            return content
        attrs = ''.join(' ' + k + ('' if v is None else '="' + escape(v, quote=True) + '"') for k, v in self.attrs.items())
        opening = '<' + self.tag + attrs + '>'
        return opening if self.tag in _VOID else opening + content + '</' + self.tag + '>'


_VOID = frozenset('area base br col embed hr img input link meta param source track wbr'.split())


class Document(HTMLParser):
    def __init__(self, source):
        super().__init__(convert_charrefs=True)
        self.root = self.current = Node()
        self.feed(source)
        self.close()

    def handle_starttag(self, tag, attrs):
        node = Node(tag, attrs, self.current)
        self.current.children.append(node)
        if tag not in _VOID:
            self.current = node

    def handle_startendtag(self, tag, attrs):
        self.current.children.append(Node(tag, attrs, self.current))

    def handle_endtag(self, tag):
        current = self.current
        while current.parent:
            if current.tag == tag:
                self.current = current.parent
                return
            current = current.parent

    def handle_data(self, data):
        self.current.children.append(data)

    def handle_entityref(self, name):
        self.handle_data('&' + name + ';')

    def handle_comment(self, data):
        pass


def _font_payload(doc, roots):
    fonts = []
    for root in roots:
        for node in root.walk():
            if node.has('font-cxsecret'):
                # OCS takes .after rather than the A/B label on encrypted li.
                selected = next((n for n in node.walk() if n.has('after')), node)
                if selected not in fonts:
                    fonts.append(selected)
    if not fonts:
        return None
    values = set()
    for style in (n for n in doc.root.walk() if n.tag == 'style'):
        css = style.text()
        if 'font-cxsecret' not in css and 'cxsecret' not in css:
            continue
        for value in re.findall(r'base64,([A-Za-z0-9+/=\s]+)[\"\')]', css):
            values.add(re.sub(r'\s+', '', value))
    if len(values) != 1:
        raise ExtractionRequired('题目使用加密字体，但未取得唯一的页面字体，请在浏览器查看后重试')
    encoded = values.pop()
    try:
        raw = base64.b64decode(encoded, validate=True)
    except ValueError:
        raise ExtractionRequired('题目字体数据不完整，请刷新后重试') from None
    if not 12 <= len(raw) <= 4 * 1024 * 1024:
        raise ExtractionRequired('题目字体大小异常，未发送乱码搜题')
    chars = ''.join(dict.fromkeys(''.join(n.text() for n in fonts)))
    if len(chars) > 1500:
        raise ExtractionRequired('本页字体字符过多，请在浏览器分题处理')
    return fonts, {'fontBase64': encoded, 'chars': chars}


def decode_with_gateway(payload, state):
    import requests
    runner = state['runner']
    if not runner.wait_if_paused():
        raise ExtractionRequired('答题已停止')
    try:
        with requests.Session() as session:
            session.trust_env = False
            response = session.post(state['baseUrl'] + '/fusion/decode-font', json=payload,
                headers={'Authorization': 'Bearer ' + state['apiKey']}, timeout=65)
            if response.status_code != 200:
                raise ValueError('font_unavailable')
            result = response.json()
        if result.get('verified') is not True or not isinstance(result.get('map'), dict):
            raise ValueError('font_unverified')
        mapping = result['map']
        if any(not isinstance(mapping.get(c), str) or len(mapping[c]) != 1 for c in payload['chars']):
            raise ValueError('font_partial')
    except Exception:
        raise ExtractionRequired('题目字体未能可靠识别，已停止搜题和提交；请在浏览器查看后重试') from None
    if not runner.wait_if_paused():
        raise ExtractionRequired('答题已停止')
    return mapping


def _replace_text(node, mapping):
    node.children = [(_replace_text(child, mapping) or child) if isinstance(child, Node)
                     else ''.join(mapping.get(c, c) for c in child) for child in node.children]


def _question_identity(value):
    return str(value).removeprefix('answer')


def _expected_questions(roots):
    expected = set()
    for root in roots:
        for node in root.walk():
            if node.tag == 'input':
                for key in ('id', 'name'):
                    value = str(node.attrs.get(key, ''))
                    if value.startswith('answertype') and value[10:]:
                        expected.add(value[10:])
            if node.has('singleQuesId') or node.has('TiMu') or node.has('questionLi'):
                value = str(node.attrs.get('id', ''))
                if re.fullmatch(r'question\d+', value):
                    expected.add(value[8:])
                # TiMu.data is a question *type*, not a question ID.
                if node.has('singleQuesId'):
                    value = str(node.attrs.get('data', ''))
                    if value.isdigit():
                        expected.add(value)
            value = str(node.attrs.get('qid', ''))
            if value.isdigit():
                expected.add(value)
    return expected


def compatible_parse(source, original, *, fallback=None, state, decoder=decode_with_gateway):
    """Normalize supported PC cards, preserving native forms/answer identifiers."""
    if not isinstance(source, str) or len(source) > 16 * 1024 * 1024:
        raise ExtractionRequired('题目页面无效或过大，请刷新后重试')
    doc = Document(source)
    roots = [n for n in doc.root.walk() if n.has('TiMu') or n.has('singleQuesId') or n.has('questionLi')]
    if not roots:
        # Other homework layouts retain the original parser. Encrypted text in
        # those layouts also must never silently enter the answer gateway.
        roots = [doc.root] if any(n.has('font-cxsecret') for n in doc.root.walk()) else []
    payload = _font_payload(doc, roots)
    changed = False
    if payload:
        nodes, body = payload
        mapping = decoder(body, state)
        if not isinstance(mapping, dict) or any(not isinstance(mapping.get(c), str) or len(mapping[c]) != 1 for c in body['chars']):
            raise ExtractionRequired('题目字体识别结果不完整，未发送乱码搜题')
        # Nested font containers must not be translated twice.
        selected = set(nodes)
        for node in nodes:
            ancestor = node.parent
            while ancestor is not None and ancestor not in selected:
                ancestor = ancestor.parent
            if ancestor is None:
                _replace_text(node, mapping)
        changed = True
    for root in roots:
        for node in root.walk():
            if node.tag == 'input' and not node.attrs.get('id') and re.fullmatch(r'answertype\d+', str(node.attrs.get('name', ''))):
                # The upstream regex expects id before value. Preserve the
                # server field name/value while supplying that DOM-only alias.
                node.attrs = {'type': node.attrs.get('type', 'hidden'), 'id': node.attrs['name'],
                              **{key: value for key, value in node.attrs.items() if key != 'type'}}
                changed = True
            if node.tag == 'a' and node.has('after') and str(node.attrs.get('href', '')).lower().startswith('javascript:'):
                # An option's href is a click handler, never its answer text.
                node.attrs.pop('href', None)
                changed = True
    normalized = doc.root.html() if changed else source
    form = original(normalized)
    if fallback is not None and any(n.has('TiMu') for n in roots):
        other = fallback(normalized)
        if other.questions:
            existing = {_question_identity(q.question_id): q for q in form.questions}
            for question in other.questions:
                existing[_question_identity(question.question_id)] = question
            # Work and homework retain their respective form actions when one
            # exists. PC form1 is used only when homework returned no action.
            present = {key for key, _ in form.fields}
            fields = [*form.fields, *((key, value) for key, value in other.fields if key not in present)]
            form = replace(form, action=form.action or other.action,
                fields=fields, questions=list(existing.values()))
    from mobile_quiz_forms import augment_mobile
    form, composite_parents = augment_mobile(form, roots)
    if any(n.has('TiMu') or n.has('singleQuesId') or n.has('questionLi') for n in roots):
        expected = _expected_questions(roots)
        parsed = {_question_identity(q.question_id) for q in form.questions} | composite_parents
        blocks = [n for n in roots if n.has('TiMu') and not any(child is not n and child.has('TiMu') for child in n.walk())]
        if not form.questions or not expected.issubset(parsed) or len(form.questions) < len(blocks):
            raise ExtractionRequired('检测到章节测试题目，但题干或选项未完整解析；未按空白或部分测试提交')
        if any(not q.stem.strip() or q.qtype in (0, 1) and
               (len(q.options) < 2 or len(q.option_values) != len(q.options) or any(not text.strip() for text in q.options))
               for q in form.questions):
            raise ExtractionRequired('题干或选项缺失，已停止搜题和提交，请在浏览器查看后重试')
        displayed = {re.sub(r'\s+', '', n.text()) for root in roots for n in root.walk() if n.has('after')}
        for question in form.questions:
            for option in question.options:
                if re.fullmatch(r'\s*javascript\s*:\s*void\s*\(\s*0\s*\)\s*;?\s*', option, re.I) and re.sub(r'\s+', '', option) not in displayed:
                    raise ExtractionRequired('选项被解析为点击链接而非正文，已停止搜题和提交')
    return form
