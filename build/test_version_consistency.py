"""Regression and build-entry checks; synthetic inputs, no installer execution."""
from pathlib import Path
from types import SimpleNamespace
from unittest import mock
import hashlib
import importlib.util
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import check_versions as versions
import build_public_update


def write_json(root, name, value):
    file = root / name
    file.parent.mkdir(parents=True, exist_ok=True)
    file.write_text(json.dumps(value, ensure_ascii=False), encoding='utf-8')


def write_source_fixture(root, metadata=None):
    metadata = metadata or dict(version='2.6.2', updateRevision=7, build='20261205-search-params-r19',
                                dependencies=dict(ocs='2.9.24', ocsScript='5.8.0', xingchan='1.3.1'))
    write_json(root, 'fusion-install.json', metadata)
    write_json(root, 'build/release-input-manifest.json', dict(
        version=metadata['version'], build=metadata['build'], updateRevision=metadata.get('updateRevision', 0),
        userscriptVersion=metadata['dependencies']['ocsScript'], files=[]))
    write_json(root, 'build/dependency-provenance.json', dict(
        ocsVersion=metadata['dependencies']['ocs'], xingchanVersion=metadata['dependencies']['xingchan']))
    write_json(root, 'src/ocs-app/package.json', dict(version=metadata['version']))
    script = f'// ==UserScript==\n// @version {metadata["dependencies"]["ocsScript"]}\n// ==/UserScript==\n'
    write_json(root, 'assets/defaults/ocs-script.json', dict(
        metadata=dict(version=metadata['dependencies']['ocsScript']), upstreamVersion=metadata['dependencies']['ocsScript'],
        sha256=hashlib.sha256(script.encode()).hexdigest()))
    (root / 'assets/defaults/ocs.user.js').write_bytes(script.encode('utf-8'))
    (root / 'docs').mkdir(exist_ok=True)
    (root / versions.DOC).write_text('# Build\n\n' + versions.documentation_block(metadata) + '\n\nKeep this explanation.\n', encoding='utf-8')
    return metadata


class VersionConsistencyTests(unittest.TestCase):
    def setUp(self):
        parent = Path(os.environ.get('XBT_TEST_TMP', HERE)).resolve()
        self.temporary = tempfile.TemporaryDirectory(prefix='version-contract-', dir=parent)
        self.root = Path(self.temporary.name).resolve()
        self.assertEqual(self.root.parent, parent)
        self.addCleanup(self.temporary.cleanup)
        self.source = self.root / 'source'
        self.source.mkdir()
        self.metadata = write_source_fixture(self.source)

    def test_current_source(self):
        versions.check_versions(HERE.parent)

    def test_stale_document_build_script_and_revision_are_rejected(self):
        file = self.source / versions.DOC
        original = file.read_text('utf-8')
        for current, stale in [('20261205-search-params-r19', '20261130-state-ui-r5'), ('5.8.0', '5.6.8'), ('2.6.2(7)', '2.6.2(6)')]:
            with self.subTest(stale=stale):
                file.write_text(original.replace(current, stale), encoding='utf-8')
                with self.assertRaisesRegex(ValueError, '版本区块'):
                    versions.check_versions(self.source)

    def test_missing_duplicate_or_reversed_markers_fail(self):
        for text in ['no markers', versions.START * 2 + versions.END, versions.END + versions.START]:
            with self.subTest(text=text), self.assertRaises(ValueError):
                versions.document_region(text)

    def test_explicit_regeneration_only_changes_document_and_is_idempotent(self):
        file = self.source / versions.DOC
        original = file.read_text('utf-8')
        file.write_text(original.replace('5.8.0', '5.6.8'), encoding='utf-8')
        before = {p: p.read_bytes() for p in self.source.rglob('*') if p.is_file() and p != file}
        versions.write_documentation(self.source)
        self.assertEqual(file.read_text('utf-8'), original)
        versions.write_documentation(self.source)
        self.assertEqual(file.read_text('utf-8'), original)
        self.assertTrue(all(p.read_bytes() == data for p, data in before.items()))

    def test_release_manifest_identity_is_checked(self):
        name = 'build/release-input-manifest.json'
        original = versions.read_json(self.source / name)
        for key, value in [('version', '2.6.1'), ('build', 'old-build'), ('updateRevision', 6), ('userscriptVersion', '5.6.8')]:
            with self.subTest(key=key):
                write_json(self.source, name, {**original, key: value})
                with self.assertRaisesRegex(ValueError, key):
                    versions.check_versions(self.source)

    def test_full_source_manifest_is_checked_when_present(self):
        write_json(self.source, 'source-manifest.json', dict(version='2.6.2', build='old-build'))
        with self.assertRaisesRegex(ValueError, 'source-manifest.json:build'):
            versions.check_versions(self.source)

    def test_full_source_revision_matches_the_preflight_and_cannot_go_stale(self):
        manifest = {key: self.metadata[key] for key in ('version', 'build', 'updateRevision')}
        write_json(self.source, 'source-manifest.json', manifest)
        result = versions.check_versions(self.source)
        self.assertEqual(result['updateRevision'], self.metadata['updateRevision'])
        for revision in [None, 6]:
            stale = dict(manifest)
            if revision is None:
                del stale['updateRevision']
            else:
                stale['updateRevision'] = revision
            write_json(self.source, 'source-manifest.json', stale)
            with self.subTest(revision=revision), self.assertRaisesRegex(ValueError, 'source-manifest.json:updateRevision'):
                versions.check_versions(self.source)

    def test_package_and_component_versions_are_checked(self):
        for name, key in [('src/ocs-app/package.json', 'version'), ('build/dependency-provenance.json', 'ocsVersion'),
                          ('build/dependency-provenance.json', 'xingchanVersion')]:
            original = versions.read_json(self.source / name)
            write_json(self.source, name, {**original, key: '0.0.0'})
            with self.subTest(key=key), self.assertRaisesRegex(ValueError, key):
                versions.check_versions(self.source)
            write_json(self.source, name, original)

    def test_script_manifest_versions_are_checked(self):
        name = 'assets/defaults/ocs-script.json'
        original = versions.read_json(self.source / name)
        for patch in [dict(metadata=dict(version='5.6.8')), dict(upstreamVersion='5.6.8')]:
            write_json(self.source, name, {**original, **patch})
            with self.subTest(patch=patch), self.assertRaisesRegex(ValueError, 'ocs-script.json'):
                versions.check_versions(self.source)

    def test_actual_header_must_be_unique_and_match_metadata(self):
        file = self.source / 'assets/defaults/ocs.user.js'
        original = file.read_text('utf-8')
        for text in [original.replace('5.8.0', '5.6.8'), '// no version\n', original + '// @version 5.8.0\n']:
            file.write_text(text, encoding='utf-8')
            with self.subTest(text=text), self.assertRaisesRegex(ValueError, '@version'):
                versions.check_versions(self.source)

    def test_script_hash_mismatch_is_not_silently_accepted(self):
        file = self.source / 'assets/defaults/ocs.user.js'
        file.write_text(file.read_text('utf-8') + '// changed\n', encoding='utf-8')
        with self.assertRaisesRegex(ValueError, 'sha256'):
            versions.check_versions(self.source)

    def test_incremental_candidate_must_match_source(self):
        candidate = self.root / 'candidate'
        write_json(candidate, 'fusion-install.json', self.metadata)
        versions.check_versions(self.source, candidate=candidate)
        for key, value in [('version', '2.6.1'), ('build', 'old-build'), ('updateRevision', 6), ('dependencies', {})]:
            write_json(candidate, 'fusion-install.json', {**self.metadata, key: value})
            with self.subTest(key=key), self.assertRaisesRegex(ValueError, 'candidate/fusion-install.json:' + key):
                versions.check_versions(self.source, candidate=candidate)

    def test_both_build_entries_stop_before_creating_payload_or_compiling(self):
        file = self.source / versions.DOC
        file.write_text(file.read_text('utf-8').replace('5.8.0', '5.6.8'), encoding='utf-8')
        shutil.copy2(HERE / 'build.py', self.source / 'build/build.py')
        spec = importlib.util.spec_from_file_location('fixture_builder', self.source / 'build/build.py')
        builder = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(builder)
        args = SimpleNamespace(source_root=self.source, dependency_root=self.root / 'deps',
                               work_root=self.root / 'work', output_root=self.root / 'output')
        with mock.patch.object(sys, 'version_info', (3, 14, 4)), mock.patch.object(subprocess, 'run', side_effect=AssertionError('must not compile')):
            with self.assertRaisesRegex(ValueError, '版本区块'):
                builder.build(args)
            update = SimpleNamespace(source=self.source, dependencies=args.dependency_root, work=args.work_root,
                                     output=args.output_root, candidate=self.root / 'candidate')
            with self.assertRaisesRegex(ValueError, '版本区块'):
                build_public_update.build_update(update)
        self.assertFalse(args.work_root.exists())
        self.assertFalse(args.output_root.exists())

    def test_cli_returns_nonzero_and_keeps_stale_document_unchanged(self):
        file = self.source / versions.DOC
        file.write_text(file.read_text('utf-8').replace('5.8.0', '5.6.8'), encoding='utf-8')
        original = file.read_bytes()
        result = subprocess.run([sys.executable, '-I', '-S', '-B', '-X', 'utf8', str(HERE / 'check_versions.py'),
                                 '--root', str(self.source)], capture_output=True, encoding='utf-8')
        self.assertEqual(result.returncode, 1)
        self.assertIn('版本区块', result.stderr)
        self.assertEqual(file.read_bytes(), original)


if __name__ == '__main__':
    unittest.main()
