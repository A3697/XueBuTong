"""Losslessly compact reviewed, static Windows product files; never user state.

Run plan first, then apply. The saved journal can restore original storage.
No installer, account setting, code bytes, or directory compression is changed.
"""
from pathlib import Path, PurePosixPath
from ctypes import wintypes
import argparse, ctypes, hashlib, json, os, stat, subprocess, time

PREFIXES = ('ocs-lab/', 'star-runtime/', 'python3144/', 'src/', 'tools/', 'assets/')
EXTENSIONS = {'.exe', '.dll', '.pyd', '.pak', '.dat', '.bin', '.js', '.cjs', '.css', '.html'}
MIN_SIZE = 256 * 1024

def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()

def save(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding='utf-8')

def safe_file(root, name):
    p = PurePosixPath(name)
    if (p.is_absolute() or p.as_posix() != name or '..' in p.parts or ':' in name
            or '\\' in name or not name.startswith(PREFIXES) or p.suffix.lower() not in EXTENSIONS):
        raise ValueError('Not an approved static program path: ' + name)
    file = root.joinpath(*p.parts)
    for part in (file, *file.parents):
        info = part.lstat()
        # WOF is lossless file storage, not a path redirect. Allow it on the
        # leaf so a journal can restore files this tool just compressed.
        wof_leaf = part == file and getattr(info, 'st_reparse_tag', 0) == 0x80000017
        if info.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT and not wof_leaf:
            raise ValueError('Link/reparse path is not allowed: ' + str(part))
    if not file.is_file() or file.stat().st_nlink != 1:
        raise ValueError('Not an independent regular file: ' + name)
    return file

def storage_bytes(path):
    # This API reports stored bytes for both ordinary and WOF compressed files.
    kernel = ctypes.WinDLL('kernel32', use_last_error=True)
    get = kernel.GetCompressedFileSizeW
    get.argtypes = [wintypes.LPCWSTR, ctypes.POINTER(wintypes.DWORD)]
    get.restype = wintypes.DWORD
    high = wintypes.DWORD(); ctypes.set_last_error(0)
    low = get(str(path), ctypes.byref(high))
    if low == 0xffffffff and ctypes.get_last_error():
        raise ctypes.WinError(ctypes.get_last_error())
    return (high.value << 32) | low

def is_compressed(path):
    if path.stat().st_file_attributes & stat.FILE_ATTRIBUTE_COMPRESSED:
        return True
    wof = ctypes.WinDLL('WofUtil')
    check = wof.WofIsExternalFile
    check.argtypes = [wintypes.LPCWSTR, ctypes.POINTER(wintypes.BOOL), ctypes.POINTER(wintypes.ULONG), ctypes.c_void_p, ctypes.POINTER(wintypes.ULONG)]
    check.restype = ctypes.c_long
    external, provider = wintypes.BOOL(), wintypes.ULONG()
    info = ctypes.create_string_buffer(64); size = wintypes.ULONG(len(info))
    result = check(str(path), ctypes.byref(external), ctypes.byref(provider), info, ctypes.byref(size))
    if result < 0:
        raise OSError(f'Cannot read compression state: HRESULT {result & 0xffffffff:08x}')
    return bool(external.value)

def plan(root, manifest, output):
    if output.exists():
        raise ValueError('Plan already exists; choose a new output')
    if not (root/'fusion-install.json').is_file():
        raise ValueError('Product installation marker is missing')
    data = json.loads(manifest.read_text(encoding='utf-8-sig'))
    result = dict(schema=1, root=str(root), algorithm='XPRESS8K', minimumSaving=0.05,
                  manifestSha256=digest(manifest), files=[], skipped=[])
    seen = set()
    for row in data['files']:
        name = row['path']
        if name.casefold() in seen:
            raise ValueError('Duplicate manifest path')
        seen.add(name.casefold())
        if not name.startswith(PREFIXES) or Path(name).suffix.lower() not in EXTENSIONS or row['size'] < MIN_SIZE:
            continue
        file = safe_file(root, name)
        if file.stat().st_size != row['size'] or digest(file) != row['sha256']:
            raise ValueError('Installed file differs from reviewed manifest: ' + name)
        if is_compressed(file):
            result['skipped'].append(dict(path=name, reason='already_compressed'))
        else:
            result['files'].append(dict(path=name, size=row['size'], sha256=row['sha256'],
                                        before=storage_bytes(file)))
    save(output, result)
    return dict(candidates=len(result['files']), before=sum(x['before'] for x in result['files']),
                skipped=len(result['skipped']), plan=str(output))

def command(file, restore=False):
    executable = Path(os.environ['SystemRoot'])/'System32/compact.exe'
    args = [str(executable), '/U' if restore else '/C', '/EXE' if restore else '/EXE:XPRESS8K', str(file)]
    completed = subprocess.run(args, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                               timeout=60, creationflags=subprocess.CREATE_NO_WINDOW)
    return completed.returncode

def apply(plan_path, output, restore=False):
    if output.exists():
        raise ValueError('Journal already exists; choose a new output')
    data = json.loads(plan_path.read_text(encoding='utf-8-sig'))
    root = Path(data['root']).absolute()
    if not (root/'fusion-install.json').is_file():
        raise ValueError('Product installation marker is missing')
    rows = data['files'] if not restore else [x for x in data['files'] if x.get('state') in ('compressed', 'attempted', 'error')]
    # Full preflight before the first mutation; no unknown/changed file is touched.
    for row in rows:
        file = safe_file(root, row['path'])
        if file.stat().st_size != row['size'] or digest(file) != row['sha256']:
            raise ValueError('File changed; refusing operation: ' + row['path'])
        if not restore and is_compressed(file):
            raise ValueError('Compression changed since plan: ' + row['path'])
    report = dict(schema=1, root=str(root), action='restore' if restore else 'apply',
                  planSha256=digest(plan_path), files=[], startedAt=time.strftime('%Y-%m-%dT%H:%M:%S%z'))
    began = time.monotonic()
    for row in rows:
        file = safe_file(root, row['path'])
        entry = dict(row, state='attempted');report['files'].append(entry);save(output, report)
        try:
            code = command(file, restore)
            if digest(file) != row['sha256']:
                raise RuntimeError('Content hash changed: ' + row['path'])
            if code:
                raise RuntimeError('compact returned ' + str(code))
            after = storage_bytes(file)
            if not restore and after > row['before'] * 0.95:
                if command(file, True) or digest(file) != row['sha256'] or is_compressed(file):
                    raise RuntimeError('Failed to restore low-benefit file: ' + row['path'])
                entry.update(state='retained_uncompressed', after=storage_bytes(file))
            else:
                if restore and is_compressed(file):
                    raise RuntimeError('File remains compressed')
                entry.update(state='restored' if restore else 'compressed', after=after)
        except (OSError, RuntimeError, subprocess.TimeoutExpired) as error:
            entry.update(state='error', error=str(error))
        save(output, report)
    report.update(seconds=round(time.monotonic()-began, 3),
        savedBytes=sum(x['before']-x['after'] for x in report['files'] if x['state']=='compressed'),
        errors=sum(x['state']=='error' for x in report['files']))
    save(output, report)
    return {key:report[key] for key in ('action','seconds','savedBytes','errors')}

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=('plan','apply','restore'))
    parser.add_argument('--root', type=Path)
    parser.add_argument('--manifest', type=Path)
    parser.add_argument('--plan', type=Path)
    parser.add_argument('--output', type=Path, required=True)
    args=parser.parse_args()
    if os.name!='nt':
        parser.error('Windows 10/11 required')
    if args.action=='plan':
        if not args.root or not args.manifest:parser.error('plan requires --root and --manifest')
        result=plan(args.root.absolute(),args.manifest,args.output)
    else:
        if not args.plan:parser.error('apply/restore requires --plan')
        result=apply(args.plan,args.output,args.action=='restore')
    print(json.dumps(result,ensure_ascii=False))
    return 1 if result.get('errors') else 0

if __name__=='__main__':
    raise SystemExit(main())
