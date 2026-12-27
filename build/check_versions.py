"""Check source/build documentation against fusion-install.json without building."""
from pathlib import Path
import argparse
import hashlib
import json
import re
import sys

DOC = 'docs/源码与构建说明.md'
START = '<!-- version-metadata:start -->'
END = '<!-- version-metadata:end -->'


def read_json(path):
    return json.loads(path.read_text(encoding='utf-8-sig'))


def display_version(metadata):
    version, revision = metadata['version'], metadata.get('updateRevision', 0)
    if not re.fullmatch(r'\d{1,5}\.\d{1,5}\.\d{1,5}', version) or any(int(n) > 65535 for n in version.split('.')):
        raise ValueError('主版本号无效')
    if type(revision) is not int or not 0 <= revision <= 65535:
        raise ValueError('版本内更新编号无效')
    return version + (f'({revision})' if revision else '')


def documentation_block(metadata):
    components = metadata['dependencies']
    return (f'{START}\n'
            f'本源码对应学不通 **{display_version(metadata)}**，构建标识为 `{metadata["build"]}`。\n\n'
            f'组件基线为 OCS 桌面底座 **{components["ocs"]}**、OCS 网页脚本 **{components["ocsScript"]}**、'
            f'星蝉 **{components["xingchan"]}**。以上信息由 [产品元数据](../fusion-install.json) 生成，'
            f'使用 `python -B build/check_versions.py --write-docs` 同步。\n{END}')


def document_region(text):
    if text.count(START) != 1 or text.count(END) != 1 or text.index(START) > text.index(END):
        raise ValueError(f'{DOC}: 需要唯一且完整的 version-metadata 区块。')
    return text.index(START), text.index(END) + len(END)


def write_documentation(root):
    """Only explicit --write-docs updates the paragraph; never rewrite manifests."""
    file = root / DOC
    text = file.read_text(encoding='utf-8-sig')
    start, end = document_region(text)
    updated = text[:start] + documentation_block(read_json(root / 'fusion-install.json')) + text[end:]
    if updated != text:
        file.write_text(updated, encoding='utf-8')


def equal(label, actual, expected):
    if actual != expected:
        raise ValueError(f'{label}: {actual!r} != 元数据 {expected!r}')


def check_versions(root, *, candidate=None):
    root = Path(root)
    metadata = read_json(root / 'fusion-install.json')
    version = display_version(metadata)
    components = metadata['dependencies']
    text = (root / DOC).read_text(encoding='utf-8-sig')
    start, end = document_region(text)
    if text[start:end] != documentation_block(metadata):
        raise ValueError(f'{DOC}: 版本区块与 fusion-install.json 不一致；运行 check_versions.py --write-docs。')
    checked = [DOC]
    for name in ('build/release-input-manifest.json', 'source-manifest.json'):
        if name == 'source-manifest.json' and not (root / name).exists():
            continue  # Public source has no private full-source manifest.
        document = read_json(root / name)
        for key in ('version', 'build'):
            equal(f'{name}:{key}', document.get(key), metadata[key])
        equal(f'{name}:updateRevision', document.get('updateRevision', 0), metadata.get('updateRevision', 0))
        if name == 'build/release-input-manifest.json':
            equal(f'{name}:userscriptVersion', document.get('userscriptVersion'), components['ocsScript'])
        checked.append(name)
    package = read_json(root / 'src/ocs-app/package.json')
    equal('src/ocs-app/package.json:version', package.get('version'), metadata['version'])
    provenance = read_json(root / 'build/dependency-provenance.json')
    for name, key in (('ocsVersion', 'ocs'), ('xingchanVersion', 'xingchan')):
        equal(f'build/dependency-provenance.json:{name}', provenance.get(name), components[key])
    checked += ['src/ocs-app/package.json', 'build/dependency-provenance.json']
    script_manifest = read_json(root / 'assets/defaults/ocs-script.json')
    equal('assets/defaults/ocs-script.json:metadata.version', script_manifest['metadata']['version'], components['ocsScript'])
    equal('assets/defaults/ocs-script.json:upstreamVersion', script_manifest.get('upstreamVersion'), components['ocsScript'])
    script = (root / 'assets/defaults/ocs.user.js').read_bytes()
    header = re.findall(r'^//\s*@version\s+(\S+)\s*$', script.decode('utf-8-sig'), re.MULTILINE)
    equal('assets/defaults/ocs.user.js:@version', header, [components['ocsScript']])
    equal('assets/defaults/ocs.user.js:sha256', hashlib.sha256(script).hexdigest(), script_manifest['sha256'])
    checked += ['assets/defaults/ocs-script.json', 'assets/defaults/ocs.user.js']
    if candidate is not None:
        payload = read_json(Path(candidate) / 'fusion-install.json')
        for key in ('version', 'build', 'dependencies'):
            equal(f'candidate/fusion-install.json:{key}', payload.get(key), metadata[key])
        equal('candidate/fusion-install.json:updateRevision', payload.get('updateRevision', 0), metadata.get('updateRevision', 0))
        checked.append('candidate/fusion-install.json')
    return dict(version=metadata['version'], displayVersion=version, build=metadata['build'],
                updateRevision=metadata.get('updateRevision', 0), ocsScript=components['ocsScript'], checked=checked)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', type=Path, default=Path(__file__).resolve().parents[1])
    parser.add_argument('--write-docs', action='store_true', help='同步文档版本区块，不修改元数据或清单')
    args = parser.parse_args()
    try:
        if args.write_docs:
            write_documentation(args.root)
        print(json.dumps(dict(passed=True, **check_versions(args.root)), ensure_ascii=False))
        return 0
    except (OSError, ValueError, KeyError, TypeError) as error:
        print(f'版本一致性检查失败：{error}', file=sys.stderr)
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
