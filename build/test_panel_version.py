"""Version labels in static link previews must match the release metadata."""
from pathlib import Path
import importlib.util
import json
import tempfile
import unittest

SOURCE = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('xbt_build_version_test', SOURCE/'build/build.py')
builder = importlib.util.module_from_spec(spec)
spec.loader.exec_module(builder)


class PanelVersionTests(unittest.TestCase):
    def setUp(self):
        self.version = builder.display_version(json.loads((SOURCE/'fusion-install.json').read_text(encoding='utf-8-sig')))

    def test_current_source_respects_panel_availability(self):
        panel = 'src/star-panel/index.html'
        if (SOURCE/'source-manifest.json').exists() or (SOURCE/panel).exists():
            builder.verify_panel_version(SOURCE, self.version)
        else:
            # A public checkout omits the protected page. A full build must still reject its absence.
            from public_scope import public_source
            self.assertFalse(public_source(panel))
            with self.assertRaises(FileNotFoundError):
                builder.verify_panel_version(SOURCE, self.version)

    def test_both_labels_are_required_and_must_match(self):
        version = self.version
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            file = root/'src/star-panel/index.html'
            file.parent.mkdir(parents=True)
            file.write_text(f'<title>学不通 {version}</title><small id="version">v{version}</small>', encoding='utf-8')
            builder.verify_panel_version(root, version)
            for title, badge in [('2.5.9', version), (version, '2.5.9'), ('', version), (version, '')]:
                with self.subTest(title=title, badge=badge):
                    file.write_text(f'<title>学不通 {title}</title><small id="version">v{badge}</small>', encoding='utf-8')
                    with self.assertRaises(ValueError):
                        builder.verify_panel_version(root, version)


if __name__ == '__main__':
    unittest.main()
