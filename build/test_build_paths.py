"""Run the PowerShell entry point against a temporary argument probe, without packaging."""
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

PWSH = Path(r'C:\Program Files\PowerShell\7\pwsh.exe')
if not PWSH.is_file():
    PWSH = shutil.which('pwsh')
ENTRY = Path(__file__).resolve().parents[1] / 'build.ps1'


@unittest.skipUnless(PWSH, 'PowerShell 7 is required for the build entry point')
class BuildPaths(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix='build-paths-')
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        self.source = self.root / '源码 sample'
        self.cache = self.root / 'XueBuTong_构建缓存'
        self.source.mkdir()
        self.deps = self.root / 'offline tools'
        # Only substitute the interpreter in the temporary copy. No build.py is present.
        probe = self.deps / 'runtime/python3144/probe.ps1'
        probe.parent.mkdir(parents=True)
        probe.write_text('$global:LASTEXITCODE = 0\nConvertTo-Json -Compress -InputObject $args\n', 'utf-8')
        script = ENTRY.read_text('utf-8-sig')
        binary = r"'runtime\python3144\python.exe'"
        self.assertEqual(script.count(binary), 1)
        (self.source / 'build.ps1').write_text(script.replace(binary, binary.replace('python.exe', 'probe.ps1')), 'utf-8')
        # Force identical timestamps to exercise concurrent invocations deterministically.
        (self.root / 'run.ps1').write_text(
            'function Get-Date { param([string]$Format) [datetime]::new(2026, 1, 2).ToString($Format) }\n'
            '& "$PSScriptRoot/源码 sample/build.ps1" -DependencyRoot "offline tools" @args\n', 'utf-8')

    def paths(self, *options):
        result = subprocess.run([PWSH, '-NoProfile', '-NonInteractive', '-File', 'run.ps1', *options],
                                cwd=self.root, capture_output=True, encoding='utf-8', timeout=30)
        self.assertEqual(result.returncode, 0, result.stderr)
        args = json.loads(result.stdout)
        self.assertEqual(args[:5], ['-I', '-S', '-B', '-X', 'utf8'])
        self.assertEqual(Path(args[5]), self.source / 'build/build.py')
        values = dict(zip(args[6::2], map(Path, args[7::2]), strict=True))
        self.assertEqual(values['--dependency-root'], self.deps)
        self.assertEqual(values['--source-root'], self.source)
        return values['--work-root'], values['--output-root']

    def check_default(self, path, suffix):
        self.assertEqual(path.parent, self.cache)
        self.assertRegex(path.name, r'^源码 sample-20260102-000000-000-[0-9a-f]{8}-' + suffix + '$')

    def test_paired_defaults_are_fresh_even_in_same_millisecond(self):
        first = self.paths()
        for path in first:
            path.mkdir(parents=True)
            (path / 'sentinel').write_bytes(b'untouched')
        second = self.paths()
        for work, output in [first, second]:
            self.check_default(work, 'work')
            self.check_default(output, 'output')
            self.assertEqual(work.name.removesuffix('-work'), output.name.removesuffix('-output'))
        self.assertEqual(len(set(first + second)), 4)
        for path in first:
            self.assertEqual((path / 'sentinel').read_bytes(), b'untouched')

    def test_explicit_roots_are_independent(self):
        work, output = self.paths('-WorkRoot', 'chosen work')
        self.assertEqual(work, self.root / 'chosen work')
        self.check_default(output, 'output')
        work, output = self.paths('-OutputRoot', 'chosen output')
        self.check_default(work, 'work')
        self.assertEqual(output, self.root / 'chosen output')
        chosen = self.root / 'specified'
        self.assertEqual(self.paths('-WorkRoot', chosen, '-OutputRoot', 'out'), (chosen, self.root / 'out'))


if __name__ == '__main__':
    unittest.main(verbosity=2)
