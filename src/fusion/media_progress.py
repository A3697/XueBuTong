"""Resume only server-acknowledged media reports; never manufacture report URLs."""
import hashlib
import json
import logging
import math
import time
from urllib.parse import parse_qs, urlsplit

STORE_KEY = 'integration.media_progress'
MAX_CHECKPOINTS = 2000


def _identifier(value):
    if type(value) is int and value > 0:
        value = str(value)
    if not isinstance(value, str) or len(value) > 256 or value != value.strip():
        return ''
    return value if not any(ord(c) < 32 for c in value) else ''


def _object_id(extra):
    # 1.3.1 reads property.objectid. Older cards and checkpoints use objectId.
    # Never bind either record if both are present but disagree.
    prop = extra.get('property')
    if prop is not None and not isinstance(prop, dict):
        return ''
    raw = (extra.get('objectId'), (prop or {}).get('objectid'))
    values = {_identifier(value) for value in raw if value not in (None, '')}
    return values.pop() if len(values) == 1 else ''


def _job_id(extra):
    # The runner uses job_id. A nested player reference may corroborate it
    # but must never supply a missing job or silently name another one.
    job = _identifier(extra.get('job_id'))
    prop = extra.get('property')
    if isinstance(prop, dict):
        for key in ('jobid', '_jobid'):
            value = prop.get(key)
            if value not in (None, '') and _identifier(value) != job:
                return ''
    return job


def seconds(value):
    if isinstance(value, bool):
        return None
    try:
        value = float(value)
        return value if math.isfinite(value) and value >= 0 else None
    except (ValueError, TypeError, OverflowError):
        return None


def report_position(url):
    try:
        query = parse_qs(urlsplit(url).query, keep_blank_values=True)
        if any(len(query.get(k, [])) != 1 or not query[k][0]
               for k in ('playingTime', 'duration', 'objectId', 'jobid')):
            return None
        position, duration = seconds(query['playingTime'][0]), seconds(query['duration'][0])
        if position is None or not duration or position > duration:
            return None
        return dict(current_seconds=position, duration_seconds=duration,
                    object_id=query['objectId'][0], job_id=query['jobid'][0])
    except (AttributeError, TypeError, ValueError):
        return None


def accepted_report(request, response, *, checkpoint=None):
    if checkpoint is not None:
        checkpoint.invalid_body_type = None
    status = getattr(response, 'status_code', None)
    if type(status) is not int or not 200 <= status < 300:
        return None
    position = report_position(getattr(request, 'url', ''))
    if position is None:
        return None
    try:
        body = response.json()
    except (AttributeError, ValueError, TypeError):
        return None
    if not isinstance(body, dict):
        # Keep only the type for a diagnostic from this exact media report.
        if checkpoint is not None and checkpoint.matches_report(position):
            checkpoint.invalid_body_type = type(body)
        return None
    # Non-object bodies can still cause a parser error after redirection.
    # Never accept progress for a different final report.
    final_url = getattr(response, 'url', None)
    if final_url is not None and report_position(final_url) != position:
        return None
    if type(body.get('isPassed')) is not bool or body.get('status', True) is not True:
        return None
    return dict(position, completed=body['isPassed'])


def _furthest(row, duration):
    """Older checkpoints contain only the most recent receipt."""
    if (not isinstance(row, dict) or type(row.get('completed')) is not bool
            or seconds(row.get('duration_seconds')) != duration):
        return None
    current = seconds(row.get('current_seconds'))
    if current is None or current > duration:
        return None
    prior = seconds(row.get('furthest_seconds'))
    return prior if prior is not None and current < prior <= duration else current


def _resumable(row, duration):
    """Highest unfinished receipt strictly before the end, including legacy rows."""
    best = _furthest(row, duration)
    if best is None or row['completed']:
        return 0
    if best < duration:
        return best
    current = seconds(row['current_seconds'])
    earlier = seconds(row.get('resume_seconds'))
    return max(current if current < duration else 0,
               earlier if earlier is not None and earlier < duration else 0)


class MediaCheckpoint:
    def __init__(self, store, task, context, *, ignore_progress=False):
        self.store = store
        # Only a matching receipt in this execution can confirm a new pass.
        self.passed_this_run = False
        self.invalid_body_type = None
        extra = getattr(task, 'extra', {}) or {}
        self.object_id = _object_id(extra)
        self.job_id = _job_id(extra)
        identity = [str(context.get(k) or '') for k in ('uid', 'clazz_id')]
        identity += [str(getattr(task, 'chapter_id', '') or ''), self.object_id, self.job_id]
        self.key = hashlib.sha256(json.dumps(identity).encode()).hexdigest() if all(identity) else None
        # Chapter-card playTime is milliseconds; signed report playingTime is seconds.
        platform_ms = None if ignore_progress else seconds(extra.get('playTime'))
        self.platform_seconds = platform_ms / 1000 if platform_ms is not None else None
        rows = self._rows()
        if ignore_progress and self.key and self.key in rows:
            del rows[self.key]
            self.store.set(STORE_KEY, rows)
        self.saved = rows.get(self.key, {}) if self.key else {}
        if not isinstance(self.saved, dict):
            self.saved = {}

    def _rows(self):
        rows = self.store.get(STORE_KEY, {})
        return dict(rows) if isinstance(rows, dict) else {}

    def matches_report(self, position):
        # A live executor can receive a valid reply even when the account,
        # class or chapter context needed for cross-run storage is incomplete.
        return (bool(self.object_id and self.job_id) and position['object_id'] == self.object_id
                and position['job_id'] == self.job_id)

    def matches(self, position):
        return bool(self.key) and self.matches_report(position)

    def save(self, position):
        if not isinstance(position, dict) or type(position.get('completed')) is not bool or not self.matches(position):
            return
        record = {k: position[k] for k in ('current_seconds', 'duration_seconds', 'completed')}
        record['updated_at'] = int(time.time() * 1000)
        rows = self._rows()
        previous = rows.pop(self.key, None)
        # A speed change can move the next signed report backwards. Retain
        # the last actual receipt for older clients, and the high point only
        # when different. A new unfinished run after a pass starts afresh.
        best = _furthest(previous, record['duration_seconds'])
        if (best is not None and best > record['current_seconds']
                and (not previous['completed'] or record['completed'])):
            record['furthest_seconds'] = best
        # An unpassed terminal receipt can displace the last usable point
        # from both current and furthest. Keep that actual receipt separately.
        duration = record['duration_seconds']
        current = record['current_seconds']
        if not record['completed'] and record.get('furthest_seconds', current) == duration:
            resume = max(_resumable(previous, duration), current if current < duration else 0)
            if resume:
                record['resume_seconds'] = resume
        rows[self.key] = record
        while len(rows) > MAX_CHECKPOINTS:
            del rows[next(iter(rows))]
        self.store.set(STORE_KEY, rows)
        self.saved = record
        # A later pass may acknowledge an earlier position. Keep the latest
        # actual receipt and log only timing, without task IDs or report URLs.
        if isinstance(previous, dict) and seconds(previous.get('duration_seconds')) == record['duration_seconds']:
            prior = seconds(previous.get('current_seconds'))
            if prior is not None and record['current_seconds'] < prior <= record['duration_seconds']:
                logging.getLogger(__name__).info(
                    '媒体回执位置从 %g 秒回退到 %g 秒，总时长 %g 秒，完成状态 %s。',
                    prior, record['current_seconds'], record['duration_seconds'], record['completed'])
        return record.get('furthest_seconds', record['current_seconds'])

    def resume_urls(self, groups, duration):
        duration = seconds(duration)
        if not self.key or not duration or not isinstance(groups, list) or not groups:
            return groups, None
        position = self.platform_seconds if self.platform_seconds is not None and self.platform_seconds < duration else 0
        position = max(position, _resumable(self.saved, duration))
        if not 0 < position < duration:
            return groups, None
        times = []
        for group in groups:
            if not isinstance(group, (list, tuple)) or len(group) != 2:
                return groups, None
            # Native 1.3.1 returns [signed URL path, request-mode flag].
            row = report_position(group[0])
            if row is None or not self.matches(row) or row['duration_seconds'] != duration:
                return groups, None
            if not isinstance(group[1], str):
                return groups, None
            times.append(row['current_seconds'])
        if times != sorted(times):
            return groups, None
        # Reuse the nearest earlier signed report, including its normal delay.
        # A changed speed may change the grid; never jump ahead of saved playback.
        index = max((i for i, value in enumerate(times) if value <= position), default=0)
        return (groups[index:], times[index]) if index else (groups, None)
