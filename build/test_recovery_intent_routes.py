"""Authenticated local pause/resume intent without network or account data."""
from pathlib import Path
from types import SimpleNamespace
import asyncio
import json
import os
import sys
import unittest

SOURCE = Path(__file__).resolve().parents[1]
RUNTIME = Path(os.environ['XBT_RUNTIME_ROOT']) / 'star-runtime'
sys.path[:0] = [str(SOURCE / 'src/fusion'), str(RUNTIME)]
DLLS = [os.add_dll_directory(str(p)) for p in {RUNTIME, *[x.parent for x in RUNTIME.rglob('*.pyd')]}]
from fastapi import FastAPI
from integration_controls import install_routes


async def call(app, path, headers, method='POST'):
    output = []
    async def receive():
        return {'type': 'http.request', 'body': b'', 'more_body': False}
    async def send(message):
        output.append(message)
    await app({'type': 'http', 'asgi': {'version': '3.0'}, 'http_version': '1.1',
               'method': method, 'scheme': 'http', 'path': path, 'raw_path': path.encode(),
               'query_string': b'', 'root_path': '', 'server': ('127.0.0.1', 4567),
               'client': ('127.0.0.1', 3210), 'headers': headers}, receive, send)
    return next(x['status'] for x in output if x['type'] == 'http.response.start'), json.loads(
        b''.join(x.get('body', b'') for x in output if x['type'] == 'http.response.body'))


class IntentTests(unittest.TestCase):
    def setUp(self):
        self.events, self.cancels = [], []
        self.app = FastAPI()
        engine = SimpleNamespace(_emit_fn=self.events.append,
                                 _fusion_cancel_recovery=lambda: self.cancels.append(True))
        install_routes(self.app, token='synthetic-token', host='127.0.0.1', port=4567,
                       store={}, state=SimpleNamespace(engine=engine))
        self.headers = [(b'host', b'127.0.0.1:4567'), (b'x-token', b'synthetic-token')]

    def invoke(self, action, headers=None, method='POST'):
        return asyncio.run(call(self.app, '/api/integration/recovery/' + action,
                                self.headers if headers is None else headers, method))

    def test_stop_then_explicit_resume_has_separate_intent(self):
        self.assertEqual(self.invoke('cancel'), (200, {'cancelled': True}))
        self.assertEqual(self.invoke('resume'), (200, {'resumed': True}))
        self.assertEqual(self.cancels, [True])
        self.assertEqual([e['type'] for e in self.events],
                         ['integration.recovery-cancel', 'integration.recovery-resume'])

    def test_missing_or_wrong_token_never_rearms(self):
        for headers in [self.headers[:1], [self.headers[0], (b'x-token', b'wrong')]]:
            self.assertEqual(self.invoke('resume', headers)[0], 403)
        self.assertEqual(self.events, [])

    def test_duplicate_authentication_headers_rejected(self):
        for header in self.headers:
            self.assertEqual(self.invoke('resume', self.headers + [header])[0], 403)
        self.assertEqual(self.events, [])

    def test_foreign_host_and_origin_rejected(self):
        for headers in [[(b'host', b'localhost:4567'), self.headers[1]],
                        self.headers + [(b'origin', b'https://example.com')],
                        self.headers + [(b'origin', b'http://127.0.0.1:4568')]]:
            self.assertEqual(self.invoke('resume', headers)[0], 403)
        self.assertEqual(self.events, [])

    def test_panel_origin_allowed(self):
        self.assertEqual(self.invoke('resume', self.headers + [(b'origin', b'http://127.0.0.1:4567')])[0], 200)
        self.assertEqual(len(self.events), 1)

    def test_read_does_not_change_intent(self):
        self.assertEqual(self.invoke('resume', method='GET')[0], 405)
        self.assertEqual(self.events, [])


if __name__ == '__main__':
    unittest.main()
