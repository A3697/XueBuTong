"""Observe public Chaoxing player permission metadata without additional I/O.

Video contract: modules/video/index.js 2026-1012-05.
Audio contract: modules/audio/index_new.html and videojs-ext.min.js
2026-1113-2201. Fast-forward is unrelated to playback speed.
"""
from functools import wraps
from html.parser import HTMLParser
import importlib
import json
from pathlib import Path
from urllib.parse import urlsplit

from media_progress import _job_id, _object_id

SOURCE = 'chaoxing-player-2026-1125'
POLICY_KEY = '_fusion_video_permission'
CARD_KEY = '_fusion_video_frames'
MAX_HTML = 2 * 1024 * 1024
MAX_PREFERENCES = 1024 * 1024


def _flag(value, allowed=(0, 1)):
    if type(value) in (bool, int, float) and value in allowed:
        return int(value)
    if isinstance(value, str) and value in tuple(str(v) for v in allowed):
        return int(value)
    return 'invalid'


def _identity(value):
    if type(value) is int:
        value = str(value)
    if not isinstance(value, str) or not value or len(value) > 256 or value != value.strip():
        return ''
    return value if not any(ord(c) < 32 for c in value) else ''


def _institution(value):
    value = _identity(value)
    if not value or not value.isascii() or not value.isdigit() or len(value) > 20:
        return None
    return str(int(value)) if int(value) > 0 else None


class _Frames(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.rows = []

    def handle_starttag(self, tag, pairs):
        if tag.lower() != 'iframe':
            return
        attrs = dict(pairs)
        path = urlsplit(attrs.get('src') or attrs.get('_src') or '').path
        audio = attrs.get('module') in ('insertaudio', 'audio') or '/ananas/modules/audio/' in path
        if not audio and attrs.get('module') not in ('insertvideo', 'video') and not path.endswith('/ananas/modules/video/index.html'):
            return
        if len(self.rows) >= 500:
            raise ValueError('too_many_video_frames')
        data = None
        try:
            raw = attrs.get('data')
            data = json.loads(raw) if isinstance(raw, str) and len(raw) <= 65536 else None
        except (ValueError, TypeError):
            pass
        data = data if isinstance(data, dict) else None

        def identity(attribute, *keys):
            # Original course-card markup keeps identifiers in data JSON. The
            # hydrated player can also expose them as HTML attributes. Accept
            # either representation, but never guess across conflicting IDs.
            raw = [attrs.get(attribute), *((data or {}).get(key) for key in keys)]
            values = {_identity(value) for value in raw if value is not None and value != ''}
            if '' in values or len(values) > 1:
                raise ValueError('conflicting_video_frame_identity')
            return next(iter(values), '')

        object_id = identity('objectid', 'objectid')
        if not object_id:
            return
        row = {'objectid': object_id, 'jobid': identity('jobid', '_jobid', 'jobid'),
               'doublespeed': _flag(data['doublespeed']) if data is not None and 'doublespeed' in data
                              else 'missing' if data is not None else 'invalid'}
        if audio:
            # The old AudioJs player has no rate menu. AudioJsNew has a fixed
            # 0.5..2 menu and disables it when doublespeed is false.
            # ueditor.parse.js hydrates raw insertaudio cards with the desktop
            # insertaudio-online template (AudioJsNew). Raw cards have no src.
            # Explicit/unknown player URLs retain their own permission result.
            raw_audio = not path and attrs.get('module') == 'insertaudio' and data is not None
            row['audio_player'] = ('new' if path.endswith('/audio/index_new.html') or raw_audio else
                                   'legacy' if path.endswith('/audio/index.html') else 'unknown')
            attr = attrs.get('doublespeed')
            row['audio_attribute'] = _audio_flag(attr) if attr is not None else 'missing'
            row['doublespeed'] = _audio_flag(data['doublespeed']) if data and 'doublespeed' in data else 'missing'
        self.rows.append(row)


def _frames(text):
    if not isinstance(text, str) or len(text) > MAX_HTML:
        return {'source': SOURCE, 'valid': False, 'rows': []}
    parser = _Frames()
    try:
        parser.feed(text)
        parser.close()
        return {'source': SOURCE, 'valid': True, 'rows': parser.rows}
    except Exception:
        return {'source': SOURCE, 'valid': False, 'rows': []}


def _metadata(data, point):
    extra = point.extra if isinstance(point.extra, dict) else {}
    prop = extra.get('property')
    defaults = data.get('defaults')
    default_known = isinstance(defaults, dict)
    defaults = defaults if default_known else {}
    prop_known = isinstance(prop, dict)
    prop = prop if prop_known else {}
    # Use the same conflict checks as the checkpoint and executor.
    object_id = _object_id(extra)
    job_id = _job_id(extra)
    captured = data.get(CARD_KEY)
    frame_value, valid, matched = 'missing', bool(prop_known and object_id and job_id), None
    if captured is not None:
        if not isinstance(captured, dict) or captured.get('source') != SOURCE or captured.get('valid') is not True:
            valid = False
        else:
            rows = captured.get('rows')
            if not isinstance(rows, list):
                valid = False
            else:
                matches = [row for row in rows if isinstance(row, dict)
                           and row.get('objectid') == object_id and row.get('jobid') == job_id]
                # The school can explicitly permit a video even without an
                # iframe. A partial or ambiguous frame match is not evidence.
                if len(matches) > 1 or (not matches and any(
                        isinstance(row, dict) and (row.get('objectid') == object_id or row.get('jobid') == job_id)
                        for row in rows)):
                    valid = False
                    frame_value = 'conflict'
                elif matches:
                    matched = matches[0]
                    frame_value = matches[0].get('doublespeed', 'invalid')
                    if frame_value not in (0, 1, 'missing', 'invalid'):
                        frame_value = 'invalid'
    result = {'source': SOURCE, 'valid': valid, 'defaults_known': default_known,
            'object_id': object_id, 'job_id': job_id,
            'cFid': _institution(defaults.get('cFid')),
            'is_job': extra.get('is_job') if type(extra.get('is_job')) is bool else None,
            'schooldoublespeed': _flag(defaults['schooldoublespeed'], (0, 1, 2))
                                if 'schooldoublespeed' in defaults else 'missing',
            'property_doublespeed': _flag(prop['doublespeed']) if 'doublespeed' in prop else 'missing',
            'iframe_doublespeed': frame_value}
    attachments = [a for a in data.get('attachments', []) if isinstance(a, dict)
                   and _object_id(a) == object_id
                   and _identity(a.get('jobid') or (a.get('property') or {}).get('jobid')) == job_id]
    audio = (matched and 'audio_player' in matched or
             len(attachments) == 1 and attachments[0].get('type') == 'audio' or
             str(prop.get('name', '')).lower().endswith('.mp3'))
    if audio:
        result.update(media_kind='audio', audio_player=(matched or {}).get('audio_player', 'unknown'),
                      audio_attribute=(matched or {}).get('audio_attribute', 'missing'),
                      audio_frame=(matched or {}).get('doublespeed', 'missing'),
                      audio_property=_audio_flag(prop['doublespeed']) if 'doublespeed' in prop else 'missing',
                      audio_defaults=_audio_flag(defaults['doublespeed']) if 'doublespeed' in defaults else 'missing',
                      control=data.get('control') if type(data.get('control')) is bool else None)
    return result


def _audio_flag(value):
    if value == 'true':
        return 1
    if value == 'false':
        return 0
    return _flag(value)


def _audio_permission(meta):
    if meta.get('audio_player') == 'legacy':
        return 'disallowed', 'legacy_audio_has_no_rate_menu'
    if meta.get('audio_player') != 'new':
        return 'unknown', 'audio_player_unknown'
    if meta.get('control') is False or meta.get('is_job') is False:
        return 'allowed', 'audio_unrestricted'
    if meta.get('control') is not True:
        return 'unknown', 'audio_control_unknown'
    values = [meta.get(key) for key in ('audio_attribute', 'audio_frame', 'audio_property', 'audio_defaults')]
    if any(v not in (0, 1, 'missing') for v in values):
        return 'unknown', 'audio_metadata_ambiguous'
    if 0 in values:
        return 'disallowed', 'audio_disallowed'
    # AudioJsNew defaults to enabled when its doublespeed attribute is absent.
    # The public rate menu ends at 2x; school video flags do not apply to audio.
    return 'allowed', 'audio_maximum_2x'


def install(taskpoint_module=None):
    """Install once before engine imports; preserve original objects/signatures."""
    module = taskpoint_module or importlib.import_module('core.taskpoint')
    existing = getattr(module, '_fusion_video_speed_policy', None)
    if existing is not None:
        return dict(existing)
    original_cards, original_points = module.parse_cards_js, module.parse_task_points

    @wraps(original_cards)
    def parse_cards_js(text):
        result = original_cards(text)
        if isinstance(result, dict):
            result[CARD_KEY] = _frames(text)
        return result

    @wraps(original_points)
    def parse_task_points(data, chapter_id=''):
        points = original_points(data, chapter_id)
        if not isinstance(data, dict):
            return points
        for point in points:
            if getattr(point, 'task_type', '') != 'video':
                continue
            try:
                metadata = _metadata(data, point)
            except Exception:
                metadata = {'source': SOURCE, 'valid': False}
            point.extra = {**(point.extra if isinstance(point.extra, dict) else {}), POLICY_KEY: metadata}
            if metadata.get('media_kind') == 'audio':
                # The upstream parser maps audio to VideoExecutor and drops the
                # attachment type. Its protocol selects dtype from this field.
                point.extra['property'] = {**(point.extra.get('property') or {}), 'module': 'audio'}
        return points

    module.parse_cards_js, module.parse_task_points = parse_cards_js, parse_task_points
    module._fusion_video_speed_policy = {'installed': True, 'source': SOURCE}
    return dict(module._fusion_video_speed_policy)


def permission(task):
    extra = getattr(task, 'extra', None)
    meta = extra.get(POLICY_KEY) if isinstance(extra, dict) else None
    if (not isinstance(meta, dict) or meta.get('source') != SOURCE or meta.get('valid') is not True
            or meta.get('defaults_known') is not True):
        return 'unknown', 'metadata_unavailable'
    # Never reuse permission captured for another job, or legacy metadata
    # without an identity, even if the original task has since been updated.
    if (not meta.get('object_id') or not meta.get('job_id')
            or meta['object_id'] != _object_id(extra)
            or meta['job_id'] != _job_id(extra)):
        return 'unknown', 'metadata_unavailable'
    if meta.get('media_kind') == 'audio':
        return _audio_permission(meta)
    institution = _institution(meta.get('cFid'))
    if institution is None:
        return 'unknown', 'institution_unknown'
    if institution == '259036':
        return 'disallowed', 'institution_below_2x'
    # The official player applies this override AFTER school/video flags:
    # attachments without a job are permitted to change playback rate, including
    # completed videos whose job marker has been removed by the platform. This
    # is independent of seeking permission and does not override a rate cap.
    if meta.get('is_job') is False:
        return 'allowed', 'non_job_video_allowed'
    school, prop, frame = (meta.get('schooldoublespeed'), meta.get('property_doublespeed'),
                           meta.get('iframe_doublespeed'))
    if school not in (0, 1, 2, 'missing') or prop not in (0, 1, 'missing') or frame not in (0, 1, 'missing'):
        return 'unknown', 'metadata_ambiguous'
    if school == 0:
        return 'disallowed', 'school_disallowed'
    if school == 1:
        return 'allowed', 'school_allowed'
    if prop == 0 or frame == 0:
        return 'disallowed', 'video_disallowed'
    if frame == 1:
        return 'allowed', 'video_allowed'
    return 'unknown', 'video_permission_unknown'


def select_speed(task, manual_speed, preferences_path):
    """Read the shared preference once at video start; never overwrite manual speed."""
    if preferences_path is None:
        return {'beisu': manual_speed, 'auto_enabled': False, 'decision': 'manual',
                'decision_reason': 'legacy_manual', 'policy_source': None}
    try:
        try:
            with Path(preferences_path).open('rb') as stream:
                raw = stream.read(MAX_PREFERENCES + 1)
        except FileNotFoundError:
            raw = b'{}'
        if len(raw) > MAX_PREFERENCES:
            raise ValueError('preferences_too_large')
        preferences = json.loads(raw)
        if not isinstance(preferences, dict) or type(preferences.get('autoVideo2x', True)) is not bool:
            raise ValueError('preferences_invalid')
        enabled = preferences.get('autoVideo2x', True)
    except (OSError, ValueError, TypeError, UnicodeError):
        return {'beisu': 1, 'auto_enabled': True, 'decision': 'unknown',
                'decision_reason': 'preferences_unavailable', 'policy_source': SOURCE}
    if not enabled:
        return {'beisu': manual_speed, 'auto_enabled': False, 'decision': 'manual',
                'decision_reason': 'auto_disabled', 'policy_source': None}
    decision, reason = permission(task)
    return {'beisu': 2 if decision == 'allowed' else 1, 'auto_enabled': True,
            'decision': decision, 'decision_reason': reason, 'policy_source': SOURCE,
            'media_kind': (getattr(task, 'extra', {}) or {}).get(POLICY_KEY, {}).get('media_kind', 'video')}


def log_message(selection):
    if selection.get('media_kind') == 'audio':
        if selection['decision'] == 'allowed':
            return '自动倍速：本音频使用平台允许的最高倍速 2x。'
        if selection['decision'] == 'disallowed':
            return '自动倍速：本音频不支持或不允许倍速，使用 1x。'
        return '自动倍速：无法确认音频播放器的倍速许可，使用 1x。'
    if not selection['auto_enabled']:
        return '自动倍速已关闭，本视频使用账号保存的手动倍速。'
    if selection['decision'] == 'allowed':
        return '自动倍速：平台许可允许二倍速，本视频使用 2x。'
    if selection['decision'] == 'disallowed':
        return '自动倍速：平台设置不允许二倍速，本视频使用 1x。'
    return '自动倍速：无法确认平台倍速许可，本视频保守使用 1x。'
