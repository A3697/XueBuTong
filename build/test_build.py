"""Offline checks for the portable build guards; no product execution."""
from pathlib import Path
import contextlib
import importlib.util
import io
import json
import shutil
import stat
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest import mock

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from test_version_consistency import write_json, write_source_fixture


def load_builder(file):
    spec = importlib.util.spec_from_file_location('portable_build', file)
    builder = importlib.util.module_from_spec(spec)
    with mock.patch.object(sys, 'path', sys.path.copy()):
        spec.loader.exec_module(builder)
    return builder


kit = load_builder(HERE/'build.py')


class BuildGuards(unittest.TestCase):
    def test_frontend_overlay_preserves_backend_hashes(self):
        panel = self.root/'panel'
        panel.mkdir()
        (panel/'index.html').write_text('version fixture', 'utf-8')
        file = self.root/'backend-manifest.json'
        backend = {'path': 'backend.py', 'size': 3, 'sha256': 'a' * 64}
        file.write_text(json.dumps({'files': [backend, {'path': 'web/dist/index.html', 'size': 0, 'sha256': 'b' * 64}]}), 'utf-8')
        kit.refresh_panel_manifest(file, panel)
        rows = json.loads(file.read_text('utf-8'))['files']
        self.assertEqual(rows[0], backend)
        self.assertEqual(rows[1]['sha256'], kit.digest(panel/'index.html'))
        (panel/'new.js').write_text('not reviewed', 'utf-8')
        with self.assertRaises(ValueError):
            kit.refresh_panel_manifest(file, panel)

    def test_packaging_retains_local_revision(self):
        metadata = {'version': '2.6.2', 'updateRevision': 5}
        self.assertEqual(kit.display_version(metadata), '2.6.2(5)')
        installer = self.root/'installer.iss'
        installer.write_text((HERE/'installer.iss').read_text('utf-8'), 'utf-8')
        self.assertEqual(kit.stamp_installer_version(installer, metadata), 'XueBuTong-2.6.2(5)-win-x64-setup')
        content = installer.read_text('utf-8')
        self.assertIn('AppVersion=2.6.2(5)', content)
        self.assertIn('VersionInfoVersion=2.6.2.5', content)
        self.assertIn('#define ProductUpdateRevision 5', content)
        self.assertEqual(metadata['updateRevision'], 5)
        self.assertEqual(kit.stamp_installer_version(installer, metadata, incremental=True), 'XueBuTong-Update-2.6.2(5)-win-x64')
        self.assertIn('AppVersion=2.6.2(5)', installer.read_text('utf-8'))
        for revision in [-1, '5', True, 65536]:
            with self.assertRaises(ValueError):
                kit.display_version({'version': '2.6.2', 'updateRevision': revision})

    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix='.build-check-', dir=HERE)
        self.root = Path(self.temporary.name).resolve()
        self.assertTrue(self.root.is_relative_to(HERE))
        self.addCleanup(self.cleanup)
        self.payload = self.root/'payload.txt'
        self.payload.write_text('synthetic offline source', encoding='utf-8')
        self.rows = [{'path': 'payload.txt', 'size': self.payload.stat().st_size, 'sha256': kit.digest(self.payload)}]
        self.manifest = self.root/'manifest.json'
        self.write_manifest()

    def cleanup(self):
        # TemporaryDirectory deletes recursively; keep its resolved target scoped.
        if not self.root.is_relative_to(HERE) or not self.root.name.startswith('.build-check-'):
            raise RuntimeError('unsafe test cleanup root')
        self.temporary.cleanup()

    def write_manifest(self):
        self.manifest.write_text(json.dumps({'files': self.rows}), encoding='utf-8')

    def verify(self):
        return kit.verify_tree(self.root, self.manifest, exclude=('manifest.json',))

    def test_exact_file_set_and_hash(self):
        self.assertEqual(self.verify(), 1)
        self.payload.write_text('changed', encoding='utf-8')
        with self.assertRaisesRegex(ValueError, '文件已改变'): self.verify()

    def test_extra_and_missing_files_rejected(self):
        extra = self.root/'extra.txt'
        extra.write_text('extra', encoding='utf-8')
        with self.assertRaisesRegex(ValueError, '新增'): self.verify()
        extra.unlink()
        self.payload.unlink()
        with self.assertRaisesRegex(ValueError, '缺少'): self.verify()

    def test_manifest_paths_cannot_escape_or_alias(self):
        for name in ('../outside.txt', '/absolute.txt', 'c:/outside.txt', 'folder\\file', './payload.txt', 'a//file', ''):
            self.rows[0]['path'] = name
            self.write_manifest()
            with self.subTest(path=name), self.assertRaises(ValueError): kit.manifest_entries(self.manifest)

    def test_duplicate_paths_and_invalid_metadata_rejected(self):
        self.rows.append({**self.rows[0], 'path': 'PAYLOAD.TXT'})
        self.write_manifest()
        with self.assertRaisesRegex(ValueError, '重复'): kit.manifest_entries(self.manifest)
        self.rows.pop()
        for key, value in (('size', True), ('size', -1), ('sha256', 'invalid')):
            row = dict(self.rows[0]);self.rows[0][key] = value;self.write_manifest()
            with self.subTest(key=key, value=value), self.assertRaises(ValueError): kit.manifest_entries(self.manifest)
            self.rows[0] = row

    def test_reparse_point_is_rejected_before_resolution(self):
        original = Path.lstat
        # Older pathlib versions inspect st_mode in is_symlink(). This fixture
        # represents a regular file with the Windows reparse flag, not a symlink.
        reparse = SimpleNamespace(st_mode=self.payload.lstat().st_mode,
                                  st_file_attributes=stat.FILE_ATTRIBUTE_REPARSE_POINT)

        def observed(path, *args, **kwargs):
            return reparse if path == self.payload else original(path, *args, **kwargs)

        with mock.patch.object(Path, 'lstat', observed), self.assertRaisesRegex(ValueError, '重解析点'):
            kit.no_links(self.payload)

    def failed_build(self, *, corrupt_source=False):
        source, deps = self.root/'source', self.root/'deps'
        base, patch = kit.REVIEWED_PRODUCT_VERSION.rsplit('.', 1)
        version = f'{base}.{int(patch) + 1}'
        identity = dict(version=version, updateRevision=9, build='future-build-r9')
        components = dict(ocs='2.9.24', ocsScript='5.8.0', xingchan='1.3.1')
        write_source_fixture(source, dict(**identity, dependencies=components))
        script = source/'build/build.py'
        shutil.copyfile(HERE/'build.py', script)
        launcher, binary = source/'build/Launcher.cs', deps/'runtime/学不通.exe'
        binary.parent.mkdir(parents=True)
        launcher.write_bytes(b'synthetic launcher source')
        binary.write_bytes(b'synthetic launcher bytes')
        write_json(source, 'build/dependency-provenance.json', dict(
            launcherSourceSha256=kit.digest(launcher), launcherBinarySha256=kit.digest(binary),
            pythonVersion='3.14.4', ocsVersion=components['ocs'], xingchanVersion=components['xingchan']))
        for root, name in ((source, 'source-manifest.json'), (deps, 'dependency-manifest.json')):
            files = [dict(path=key, size=file.stat().st_size, sha256=kit.digest(file))
                     for key, file in kit.files_under(root).items()]
            write_json(root, name, dict(**identity, files=files))
        if corrupt_source:
            launcher.write_bytes(b'changed after review')

        builder = load_builder(script)
        args = SimpleNamespace(source_root=source, dependency_root=deps,
                               work_root=self.root/'work', output_root=self.root/'output')
        with mock.patch.object(sys, 'version_info', (3, 14, 4)), contextlib.redirect_stdout(io.StringIO()), \
                mock.patch.object(builder.subprocess, 'run') as compiler, self.assertRaises(ValueError) as failure:
            builder.build(args)
        compiler.assert_not_called()
        self.assertFalse((args.work_root/'candidate').exists())
        self.assertFalse(args.output_root.exists())
        report = json.loads((args.work_root/'build-result.json').read_text('utf-8'))
        self.assertEqual(report['status'], 'failed')
        self.assertEqual(report['error'], str(failure.exception))
        for field, expected in dict(**identity, displayVersion=version+'(9)').items():
            self.assertEqual(report[field], expected)
            self.assertEqual(report['stages'][0][field], expected)
        return report

    def test_early_manifest_failure_reports_input_version(self):
        report = self.failed_build(corrupt_source=True)
        self.assertIn('文件已改变', report['error'])
        self.assertEqual([row['stage'] for row in report['stages']], ['version-consistency'])

    def test_unreviewed_version_rejected_after_verified_inputs(self):
        report = self.failed_build()
        self.assertEqual([row['stage'] for row in report['stages']],
                         ['version-consistency', 'source-manifest', 'dependency-manifest'])
        self.assertIn(kit.REVIEWED_PRODUCT_VERSION, report['error'])
        self.assertIn(report['version'], report['error'])

    def test_nonempty_work_is_preserved(self):
        before = self.payload.read_bytes()
        with self.assertRaisesRegex(ValueError, '不会清空'): kit.claim_empty(self.root)
        self.assertEqual(self.payload.read_bytes(), before)
        new = self.root/'new-work';kit.claim_empty(new);self.assertTrue(new.is_dir())


if __name__ == '__main__':
    unittest.main(verbosity=2)
