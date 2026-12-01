"""Actual bundled OCR in bounded child processes; synthetic images, no platform."""
from pathlib import Path
import html.parser,io,json,os,socket,subprocess,sys,tempfile,threading,time,unittest
from types import SimpleNamespace as NS
from unittest.mock import patch

SOURCE=Path(__file__).resolve().parents[1]
RUNTIME=Path(os.environ['XBT_RUNTIME_ROOT'])/'star-runtime'
RECORD=Path(tempfile.mkdtemp(prefix='ocr-process-',dir=os.environ['XBT_QA_ROOT']))
os.chdir(RECORD);sys.dont_write_bytecode=True
sys.path[:0]=[str(SOURCE/'src/fusion'),str(RUNTIME)]
HANDLES=[os.add_dll_directory(str(p)) for p in {RUNTIME,*[f.parent for f in RUNTIME.rglob('*.pyd')]}]
def blocked(*a,**kw):raise AssertionError('Test forbids platform network')
socket.socket.connect=socket.socket.connect_ex=socket.create_connection=blocked
import core.paths
core.paths.user_data_dir=lambda:RECORD
import core.antispider as anti
from antispider_recovery import IsolatedOCR,OCRCancelled,OCRUnavailable,install

def synthetic_image():
    # Generated with OpenCV Hershey text; no real captcha or account data.
    return anti.CaptchaImage(data=(SOURCE/'build/fixtures/ocr-digits-5296.png').read_bytes(),content_type='image/png')

class OCRTests(unittest.TestCase):
    def setUp(self):
        self.original_auto=anti.auto_unlock
        self.original_solve=anti.solve_with_ddddocr

    def tearDown(self):
        anti.auto_unlock=self.original_auto
        anti.solve_with_ddddocr=self.original_solve

    def test_actual_model_initialization_and_recognition_stay_outside_parent(self):
        self.assertNotIn('numpy',sys.modules)
        worker=IsolatedOCR(RUNTIME)
        worker.prepare()
        code,how=worker.solve(synthetic_image())
        self.assertEqual(code,'5296')
        self.assertTrue(how)
        self.assertNotIn('numpy',sys.modules)
        self.assertNotIn('ddddocr',sys.modules)

    def replacement(self,code):
        original=subprocess.Popen;self.children=[]
        def spawn(*args,**kwargs):
            process=original([sys.executable,'-I','-S','-B','-c',code],**kwargs)
            self.children.append(process)
            return process
        return patch('antispider_recovery.subprocess.Popen',side_effect=spawn)

    def test_native_initialization_hang_times_out_and_child_is_reaped(self):
        started=time.monotonic()
        with self.replacement('import time; time.sleep(30)'):
            with self.assertRaisesRegex(OCRUnavailable,'timed out'):
                IsolatedOCR(RUNTIME,timeout=.3).prepare()
        self.assertLess(time.monotonic()-started,3)
        self.assertIsNotNone(self.children[0].poll())

    def test_stop_cancels_active_process_without_waiting_for_deadline(self):
        stop=threading.Event();timer=threading.Timer(.2,stop.set)
        with self.replacement('import time; time.sleep(30)'):
            timer.start()
            try:
                with self.assertRaises(OCRCancelled):
                    IsolatedOCR(RUNTIME,cancelled=stop.is_set,timeout=12).prepare()
            finally:timer.cancel()
        self.assertIsNotNone(self.children[0].poll())

    def test_stopped_run_does_not_spawn_worker(self):
        with patch('antispider_recovery.subprocess.Popen') as spawn:
            with self.assertRaises(OCRCancelled):IsolatedOCR(RUNTIME,cancelled=lambda:True).prepare()
            spawn.assert_not_called()

    def test_invalid_worker_output_is_not_success(self):
        with self.replacement("print('not a recognition result')"):
            with self.assertRaisesRegex(OCRUnavailable,'invalid data'):IsolatedOCR(RUNTIME).prepare()

    def test_model_import_failure_is_distinct_from_bad_image(self):
        with self.replacement("import json; print(json.dumps({'ok':False,'phase':'initialize','error':'ImportError'})); raise SystemExit(1)"):
            with self.assertRaisesRegex(OCRUnavailable,'initialization failed'):IsolatedOCR(RUNTIME).prepare()
        with self.replacement("import json; print(json.dumps({'ok':False,'phase':'recognize','error':'ValueError'})); raise SystemExit(1)"):
            with self.assertRaisesRegex(RuntimeError,'this image'):IsolatedOCR(RUNTIME).solve(synthetic_image())

    def test_oversized_image_is_rejected_before_launch(self):
        with patch('antispider_recovery.subprocess.Popen') as spawn:
            with self.assertRaises(ValueError):IsolatedOCR(RUNTIME).solve(NS(data=b'x'*(2*1024*1024+1)))
            spawn.assert_not_called()

    def test_worker_does_not_inherit_account_or_provider_secrets(self):
        code="import json,os; print(json.dumps({'ok':True,'code':'x' if 'XBT_QA_SECRET' in os.environ else '5296','how':'fixture'}))"
        with patch.dict(os.environ,{'XBT_QA_SECRET':'synthetic-secret'}),self.replacement(code):
            self.assertEqual(IsolatedOCR(RUNTIME).solve(synthetic_image())[0],'5296')

    def test_actual_upstream_verification_uses_child_ocr_and_probes_resource(self):
        state=install();calls=[];image=synthetic_image()
        with patch.object(anti,'_ddddocr_instance',side_effect=AssertionError('Do not import native OCR in engine')), \
             patch.object(anti,'fetch_captcha',return_value=image), \
             patch.object(anti,'unlock_with_code',side_effect=lambda s,c,code,**kw:
                 (calls.append(code) or anti.UnlockResult(ok=True,status_code=200,message='Synthetic accepted'))):
            result=anti.auto_unlock(object(),anti.AntispiderChallenge(status_code=202),
                                    max_attempts=1,pause=0,probe=lambda:True)
        self.assertTrue(result.ok and result.confirmed_by_probe)
        self.assertEqual(calls,['5296'])
        self.assertTrue(state['ready'])
        self.assertNotIn('numpy',sys.modules)

    def test_unavailable_ocr_aborts_round_without_submission(self):
        def unavailable(image):raise OCRUnavailable('synthetic worker timeout')
        state=install(ocr=NS(prepare=lambda:None,solve=unavailable))
        with patch.object(anti,'fetch_captcha',return_value=synthetic_image()) as fetch, \
             patch.object(anti,'unlock_with_code') as submit:
            result=anti.auto_unlock(object(),anti.AntispiderChallenge(status_code=202),max_attempts=6,pause=0)
        self.assertFalse(result.ok);self.assertEqual(state['reason'],'ocr_unavailable')
        fetch.assert_called_once();submit.assert_not_called()

    def test_unavailable_initialization_does_not_download_challenge(self):
        def unavailable():raise OCRUnavailable('synthetic initialization timeout')
        state=install(ocr=NS(prepare=unavailable,solve=lambda image:None))
        with patch.object(anti,'fetch_captcha') as fetch:
            for _ in range(2):self.assertFalse(anti.auto_unlock(object(),anti.AntispiderChallenge()).ok)
        fetch.assert_not_called();self.assertFalse(state['ready'])

    def test_manual_cancel_is_not_overwritten_by_late_worker_failure(self):
        def unavailable(image):
            engine._fusion_cancel_recovery()
            raise OCRUnavailable('late synthetic failure')
        state=install(ocr=NS(prepare=lambda:None,solve=unavailable))
        engine=NS(_pause_queue_for_block=lambda:None)
        state['bind'](engine)
        with patch.object(anti,'fetch_captcha',return_value=synthetic_image()):
            self.assertFalse(anti.auto_unlock(object(),anti.AntispiderChallenge(),max_attempts=1,pause=0).ok)
        self.assertFalse(state['failed']);self.assertEqual(state['reason'],'')

if __name__=='__main__':unittest.main()
