"""Exercise installer version stamping offline, without compiling or installing."""
from pathlib import Path
import importlib.util
import itertools
import json
import re
import tempfile
import unittest

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('portable_build', HERE/'build.py')
kit = importlib.util.module_from_spec(spec)
spec.loader.exec_module(kit)


class InstallerVersion(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix='xbt-stamp-')
        self.addCleanup(temporary.cleanup)
        self.file = Path(temporary.name) / 'installer.iss'
        self.file.write_bytes((HERE/'installer.iss').read_bytes())

    def check_stamp(self, version, revision, incremental):
        metadata = {'version': version, 'updateRevision': revision}
        display = version + (f'({revision})' if revision else '')
        numeric = f'{version}.{revision}'
        name = (f'XueBuTong-Update-{display}-win-x64' if incremental
                else f'XueBuTong-{display}-win-x64-setup')
        result = kit.stamp_installer_version(self.file, metadata, incremental=incremental)
        self.assertEqual(result, name)
        self.assertEqual(metadata, {'version': version, 'updateRevision': revision})
        text = self.file.read_text('utf-8-sig')
        expected = {
            'AppVersion': display, 'AppVerName': '{#ProductName} ' + display,
            'VersionInfoVersion': numeric, 'VersionInfoProductVersion': numeric,
            'VersionInfoTextVersion': display, 'VersionInfoProductTextVersion': display,
            'OutputBaseFilename': name, 'VersionInfoOriginalFileName': name + '.exe',
        }
        for key, value in expected.items():
            self.assertEqual(re.findall(rf'^{key}=(.*)$', text, re.MULTILINE), [value], key)

        products = re.findall(r'^#define ProductVersion "([^"]+)"$', text, re.MULTILINE)
        revisions = re.findall(r'^#define ProductUpdateRevision (\d+)$', text, re.MULTILINE)
        self.assertEqual(products, [version])
        self.assertEqual(revisions, [str(revision)])
        body = text.split('function ProvenanceJSON(', 1)[1].split('\nend;', 1)[0]
        branches = re.findall(r"^\s*Result := '(.+)';?$", body, re.MULTILINE)
        self.assertEqual(len(branches), 2)
        digest = '0123456789abcdef' * 4
        for branch, status, value in zip(branches, ('unavailable', 'recorded'), (None, digest)):
            self.assertIn('"version":"{#ProductVersion}"', branch)
            self.assertIn('"updateRevision":{#ProductUpdateRevision}', branch)
            # Expand only the two version macros and the Pascal hash concatenation.
            output = (branch.replace('{#ProductVersion}', products[0])
                      .replace('{#ProductUpdateRevision}', revisions[0])
                      .replace("' + InstallerHash + '", digest))
            self.assertEqual(json.loads(output), {
                'schema': 1, 'version': version, 'updateRevision': revision,
                'installerSha256': value, 'sourceStatus': status,
            })

    def test_restamping_replaces_all_previous_values(self):
        self.check_stamp('2.7.0', 13, False)
        self.check_stamp('2.6.3', 7, True)
        self.check_stamp('2.6.2', 0, False)
        before = self.file.read_bytes()
        self.check_stamp('2.6.2', 0, False)
        self.assertEqual(self.file.read_bytes(), before)

    def assert_rejected(self, broken):
        self.file.write_text(broken, encoding='utf-8')
        before = self.file.read_bytes()
        with self.assertRaises(ValueError):
            kit.stamp_installer_version(self.file, {'version': '2.7.0', 'updateRevision': 13})
        self.assertEqual(self.file.read_bytes(), before)

    def test_missing_or_duplicate_macros_are_rejected(self):
        original = self.file.read_text('utf-8-sig')
        for key in ('ProductVersion', 'ProductUpdateRevision'):
            matches = re.findall(rf'^#define {key} .+$', original, re.MULTILINE)
            self.assertEqual(len(matches), 1, key)
            line = matches[0]
            with self.subTest(missing=key):
                self.assert_rejected(original.replace(line, ''))
            with self.subTest(duplicate=key):
                self.assert_rejected(original.replace(line, line + '\n' + line))

    def test_malformed_macros_are_rejected_before_writing(self):
        original = self.file.read_text('utf-8-sig')
        for key, bad_value in [('ProductVersion', '2.7.0'), ('ProductUpdateRevision', '7abc')]:
            with self.subTest(malformed=key):
                self.assert_rejected(re.sub(rf'^#define {key} .+$', f'#define {key} {bad_value}',
                                            original, flags=re.MULTILINE))

    def test_hardcoded_product_version_in_either_branch_is_rejected(self):
        original = self.file.read_text('utf-8-sig')
        for status in ('recorded', 'unavailable'):
            lines = [s for s in original.splitlines() if f'"sourceStatus":"{status}"' in s]
            self.assertEqual(len(lines), 1, status)
            line = lines[0]
            with self.subTest(branch=status):
                self.assert_rejected(original.replace(line, line.replace('{#ProductVersion}', '2.6.2')))


def stamp_case(version, revision, incremental):
    def test(self):
        self.check_stamp(version, revision, incremental)
    return test


for version, revision, incremental in itertools.product(('2.6.2', '2.6.3', '2.7.0'), (0, 7, 13), (False, True)):
    mode = 'incremental' if incremental else 'full'
    case_name = f'test_{mode}_{version.replace(".", "_")}_r{revision}'
    setattr(InstallerVersion, case_name, stamp_case(version, revision, incremental))


if __name__ == '__main__':
    unittest.main(verbosity=2)
