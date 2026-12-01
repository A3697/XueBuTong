"""Confirm the original resource is restored, then recover an exhausted session.

Use the upstream probe/callback and challenge protocol. A successful captcha
submission alone does not establish that the requested course can be read.
"""
from functools import wraps
import json
import logging
import os
from pathlib import Path
import subprocess
import sys
import threading
import time

_MAX_IMAGE_BYTES = 2 * 1024 * 1024


class OCRCancelled(BaseException):
    """Do not let the upstream per-image retry loop swallow a stop request."""


class OCRUnavailable(BaseException):
    """Abort this verification round when the OCR process itself fails."""


class IsolatedOCR:
    """Load native OCR dependencies outside the long-lived engine process."""
    def __init__(self, runtime, *, cancelled=lambda: False, timeout=12):
        self.runtime = Path(runtime).resolve()
        self.cancelled, self.timeout = cancelled, timeout

    def _call(self, data=b''):
        if self.cancelled():
            raise OCRCancelled()
        if len(data) > _MAX_IMAGE_BYTES:
            raise ValueError('OCR image exceeds size limit')
        env = {key: value for key, value in os.environ.items() if key.upper() in
               ('SYSTEMROOT', 'WINDIR', 'PATH', 'TEMP', 'TMP', 'COMSPEC', 'PATHEXT')}
        env.update(OPENBLAS_NUM_THREADS='1', OMP_NUM_THREADS='1', MKL_NUM_THREADS='1', PYTHONIOENCODING='utf-8')
        try:
            process = subprocess.Popen(
                [sys.executable, '-I', '-S', '-B', str(Path(__file__).resolve()), '--ocr-worker', str(self.runtime)],
                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env,
                creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
        except OSError as error:
            raise OCRUnavailable('OCR process could not start: ' + type(error).__name__) from None
        deadline = time.monotonic() + self.timeout
        try:
            first = True
            while True:
                if self.cancelled():
                    raise OCRCancelled()
                if time.monotonic() >= deadline:
                    raise OCRUnavailable('OCR process timed out')
                try:
                    output, _ = process.communicate(input=data if first else None, timeout=.1)
                    break
                except subprocess.TimeoutExpired:
                    first = False
            try:
                result = json.loads(output.decode('utf-8'))
                if not isinstance(result, dict):
                    raise ValueError()
            except (UnicodeError, ValueError):
                raise OCRUnavailable('OCR process returned invalid data') from None
            if process.returncode or not result.get('ok'):
                if result.get('phase') == 'recognize':
                    raise RuntimeError('OCR could not read this image: ' + str(result.get('error', 'unknown')))
                raise OCRUnavailable('OCR initialization failed: ' + str(result.get('error', 'unknown')))
            return result
        finally:
            if process.poll() is None:
                process.kill()
            process.communicate()

    def prepare(self):
        self._call()

    def solve(self, image):
        result = self._call(image.data)
        code, how = result.get('code'), result.get('how')
        if not isinstance(code, str) or not isinstance(how, str) or len(code) > 32 or len(how) > 1000:
            raise OCRUnavailable('OCR process returned invalid recognition data')
        return code, how


def _ocr_worker(runtime):
    # This entry point is a local model worker. No account credentials or
    # platform requests are needed, and the parent bounds its entire lifetime.
    import contextlib
    import html.parser  # Before the upstream partial html package shadows stdlib.
    import io
    import socket
    runtime = Path(runtime).resolve()
    data = sys.stdin.buffer.read(_MAX_IMAGE_BYTES + 1)
    if len(data) > _MAX_IMAGE_BYTES:
        raise ValueError('OCR image exceeds size limit')
    def no_network(*args, **kwargs):
        raise RuntimeError('OCR worker does not access the network')
    socket.socket.connect = socket.socket.connect_ex = socket.create_connection = no_network
    sys.path.insert(0, str(runtime))
    handles = [os.add_dll_directory(str(p)) for p in {runtime, *[f.parent for f in runtime.rglob('*.pyd')]}]
    phase = 'initialize'
    try:
        with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
            import core.paths
            core.paths.user_data_dir = lambda: Path.cwd()
            import core.antispider as anti
            anti._ddddocr_instance()
            result = {'ok': True}
            if data:
                phase = 'recognize'
                code, how = anti.solve_with_ddddocr(anti.CaptchaImage(data=data, content_type='image/png'))
                result.update(code=code, how=how)
    except Exception as error:
        result = {'ok': False, 'phase': phase, 'error': type(error).__name__}
    finally:
        for handle in handles:
            handle.close()
    print(json.dumps(result, ensure_ascii=True), flush=True)
    return 0 if result['ok'] else 1


def install(*, ocr=None):
    import core.antispider as anti
    original = anti.auto_unlock
    state = {'emit': None, 'ready': None, 'error': '', 'failed': False, 'reason': '', 'epoch': 0}
    lock = threading.Lock()
    logger = getattr(anti, 'log', logging.getLogger('antispider'))
    state['cancelled'] = lambda: False
    ocr = ocr or IsolatedOCR(Path(anti.__file__).resolve().parents[1], cancelled=lambda: state['cancelled']())
    anti.solve_with_ddddocr = ocr.solve

    class SubmissionMessage(logging.Filter):
        def filter(self, record):
            if (isinstance(record.msg, str) and record.msg.startswith('[风控] 自动过验证码成功：')
                    and '→' in record.msg):
                record.msg = record.msg.replace('自动过验证码成功', '验证码提交已被接受（待复核原请求）', 1)
            return True

    logger.addFilter(SubmissionMessage())

    def ready():
        with lock:
            if state['ready'] is None:
                try:
                    started = time.monotonic()
                    logger.info('正在独立进程中初始化 OCR，最多等待 12 秒…')
                    ocr.prepare()
                    state['ready'] = True
                    logger.info('OCR 独立进程就绪（%.2f 秒）。', time.monotonic() - started)
                except (Exception, OCRUnavailable) as error:
                    state['ready'] = False
                    state['error'] = type(error).__name__
                    logger.warning('内置 OCR 初始化失败（%s），本次运行不再重复下载验证图片。请重启或修复组件。', state['error'])
            return state['ready']

    @wraps(original)
    def auto_unlock(*args, **kwargs):
        epoch = state['epoch']
        try:
            available = bool(kwargs.get('command')) or ready()
        except OCRCancelled:
            state['failed'] = False
            return anti.AutoUnlockReport(ok=False, message='OCR 已随停止请求取消。')
        if not available:
            report = anti.AutoUnlockReport(ok=False, message='fusion_ocr_unavailable')
            state['reason'] = 'ocr_unavailable'
        else:
            try:
                report = original(*args, **kwargs)
            except OCRCancelled:
                state['failed'] = False
                return anti.AutoUnlockReport(ok=False, message='OCR 已随停止请求取消。')
            except OCRUnavailable as error:
                if epoch == state['epoch']:
                    state.update(ready=False, error=str(error), failed=True, reason='ocr_unavailable')
                logger.warning('OCR 进程异常，已结束本轮验证：%s', str(error))
                return anti.AutoUnlockReport(ok=False, message='fusion_ocr_unavailable')
            except Exception as error:
                # Preserve upstream handling instead of disguising a network
                # failure as an OCR rejection or a successful verification.
                if epoch == state['epoch']:
                    state['failed'] = True
                    state['reason'] = 'verification_exception'
                logger.warning('风控验证流程异常（%s），未确认限制解除。', type(error).__name__)
                raise
            probe = kwargs.get('probe')
            if report.ok and callable(probe) and not getattr(report, 'confirmed_by_probe', False):
                try:
                    restored = bool(probe())
                except Exception as error:
                    restored = False
                    logger.warning('验证码提交后的原请求复核失败（%s）。', type(error).__name__)
                report.probes = int(getattr(report, 'probes', 0)) + 1
                report.confirmed_by_probe = restored
                report.ok = restored
                if restored:
                    report.message = '原课程请求已恢复，验证通过。'
                    logger.info('原课程请求已恢复，确认风控验证通过。')
                else:
                    report.message = '验证码提交被接受，但原课程请求尚未恢复。'
                    logger.warning(report.message)
            if epoch == state['epoch']:
                state['reason'] = 'resource_still_blocked' if not report.ok else ''
        if epoch == state['epoch']:
            state['failed'] = not report.ok
        return report

    def bind(engine):
        pause = engine._pause_queue_for_block
        def cancelled():
            acquisition = getattr(engine, '_fusion_homework_cancelled', None)
            return bool(getattr(engine, '_stop_requested', False) or
                        (callable(acquisition) and acquisition()))
        state['cancelled'] = cancelled

        def cancel():
            state['epoch'] += 1
            state['failed'] = False
            state['reason'] = ''

        engine._fusion_cancel_recovery = cancel

        def exhausted(run):
            if state['emit']:
                state['failed'] = False
                state['emit']({'type': 'integration.risk-blocked', 'payload': {
                    'reason': state['reason'] or 'resource_still_blocked',
                    'resume': bool(run.get('running') and not run.get('paused')),
                    'ocr_available': state['ready'] is not False}})

        service = getattr(engine, 'unlock', None)
        if service is not None:
            get_session = getattr(service, '_session', None)
            if callable(get_session):
                class AcquisitionSession:
                    def __init__(self, session):
                        self.session = session
                    def __getattr__(self, name):
                        return getattr(self.session, name)
                    def _call(self, method, *args, **kwargs):
                        if cancelled():
                            raise OCRCancelled()
                        result = getattr(self.session, method)(*args, **kwargs)
                        if cancelled():
                            raise OCRCancelled()
                        return result
                    def request(self, *args, **kwargs):
                        return self._call('request', *args, **kwargs)
                    def get(self, *args, **kwargs):
                        return self._call('get', *args, **kwargs)
                    def post(self, *args, **kwargs):
                        return self._call('post', *args, **kwargs)
                def acquisition_session():
                    session = get_session()
                    active = getattr(engine, '_fusion_homework_context', None)
                    return AcquisitionSession(session) if callable(active) and active() else session
                # Scope the guard to the acquiring thread. Other engine work
                # receives its exact original Session, with unchanged behavior.
                service._session = acquisition_session
            stop_checker = getattr(service, '_stop_checker', None)
            if callable(stop_checker):
                # A resumed watch can clear the global stop flag while
                # an older acquisition still awaits an image. Keep that older
                # thread's generation/session cancellation through every round.
                service._stop_checker = lambda: bool(stop_checker() or cancelled())
            retry = service.with_retry

            @wraps(retry)
            def with_retry(*args, **kwargs):
                run = engine.snapshot().get('run', {})
                epoch = state['epoch']
                try:
                    result = retry(*args, **kwargs)
                except Exception:
                    if epoch == state['epoch']:
                        state['failed'] = False
                    raise
                # Chapter discovery can return this before any task exists;
                # it never calls _pause_queue_for_block. Observe its actual
                # final challenge, not ordinary timeouts or missing content.
                enabled = bool(kwargs['auto']) if kwargs.get('auto') is not None else bool(service.auto_enabled)
                if (epoch == state['epoch'] and enabled
                        and not state['cancelled']()
                        and isinstance(result, tuple) and len(result) == 2
                        and isinstance(result[1], anti.AntispiderChallenge)):
                    exhausted(run)
                elif epoch == state['epoch']:
                    state['failed'] = False
                return result

            service.with_retry = with_retry

        @wraps(pause)
        def blocked(*args, **kwargs):
            run = engine.snapshot().get('run', {})
            result = pause(*args, **kwargs)
            # Respect all upstream OCR rounds. Recover only once the engine
            # actually blocks its queue, never during a still-running attempt.
            if state['failed'] and state['emit']:
                exhausted(run)
            return result

        engine._pause_queue_for_block = blocked

    state['bind'] = bind
    anti.auto_unlock = auto_unlock
    return state


if __name__ == '__main__':
    if len(sys.argv) != 3 or sys.argv[1] != '--ocr-worker':
        raise SystemExit('This module only accepts --ocr-worker RUNTIME')
    raise SystemExit(_ocr_worker(sys.argv[2]))
