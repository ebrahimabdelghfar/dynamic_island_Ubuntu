#!/usr/bin/env python3
"""Report Claude plan usage for the Dynamic Island System tab.

Prints one JSON object:
  "limits": {"session": {"pct", "resets_at"}, "week": {...}} -- plan usage
            percentages from Anthropic's usage endpoint (the one Claude Code's
            /usage uses), read with the Claude Code login on this machine;
            null when not logged in with a Claude subscription or offline.
  "today" / "week": input/output/cache token counts summed from the session
            logs Claude Code writes under ~/.claude/projects (fallback when
            "limits" is null). Repeated messages are deduped; per-file results
            are cached by (size, mtime) so a refresh only re-parses changed logs.
"""
import glob
import json
import os
import sys
import time
import urllib.request
from datetime import datetime, timedelta

USAGE_URL = 'https://api.anthropic.com/api/oauth/usage'

FIELDS = ('input_tokens', 'output_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens')
CACHE = os.path.join(os.environ.get('XDG_CACHE_HOME') or os.path.expanduser('~/.cache'),
                     'dynamic-island', 'claude-usage.json')


def roots():
    dirs = [os.path.expanduser('~/.claude'), os.path.expanduser('~/.config/claude')]
    dirs += [d for d in os.environ.get('CLAUDE_CONFIG_DIR', '').split(',') if d]
    seen = []
    for d in dirs:
        p = os.path.realpath(os.path.join(d, 'projects'))
        if os.path.isdir(p) and p not in seen:
            seen.append(p)
    return seen


def fetch_limits():
    """Plan usage % for the 5-hour session and 7-day windows, or None."""
    token = None
    for root in [os.path.expanduser('~/.claude')] + [d for d in os.environ.get('CLAUDE_CONFIG_DIR', '').split(',') if d]:
        try:
            with open(os.path.join(root, '.credentials.json')) as fh:
                token = json.load(fh)['claudeAiOauth']['accessToken']
            break
        except (OSError, ValueError, KeyError, TypeError):
            continue
    if not token:
        return None
    req = urllib.request.Request(USAGE_URL, headers={
        'Authorization': f'Bearer {token}', 'anthropic-beta': 'oauth-2025-04-20'})
    try:
        with urllib.request.urlopen(req, timeout=8) as resp:
            data = json.load(resp)
    except (OSError, ValueError):  # offline, expired token (401), bad JSON
        return None
    out = {}
    for name, key in (('session', 'five_hour'), ('week', 'seven_day')):
        win = data.get(key)
        if isinstance(win, dict) and win.get('utilization') is not None:
            out[name] = {'pct': float(win['utilization']), 'resets_at': win.get('resets_at')}
    return out or None


def parse_file(path):
    """Return {dedupe_key: [local_date, in, out, cache_write, cache_read]}."""
    entries = {}
    with open(path, 'rb') as fh:
        for raw in fh:
            if b'"output_tokens"' not in raw:
                continue
            try:
                row = json.loads(raw)
                msg = row.get('message') or {}
                usage = msg.get('usage')
                ts = row.get('timestamp')
                if not usage or not ts or msg.get('model') == '<synthetic>':
                    continue
                key = f"{msg.get('id')}:{row.get('requestId')}"
                day = datetime.fromisoformat(ts.replace('Z', '+00:00')).astimezone().date().isoformat()
                entries[key] = [day] + [int(usage.get(f) or 0) for f in FIELDS]
            except (ValueError, TypeError, AttributeError):
                continue
    return entries


def summarize(entries_by_file, today):
    week_start = (today - timedelta(days=6)).isoformat()
    today = today.isoformat()
    out = {k: dict.fromkeys(('input', 'output', 'cache_write', 'cache_read'), 0) for k in ('today', 'week')}
    seen = set()
    for entries in entries_by_file:
        for key, (day, *vals) in entries.items():
            if key in seen or day < week_start:
                continue
            seen.add(key)
            buckets = (out['week'], out['today']) if day == today else (out['week'],)
            for b in buckets:
                for name, v in zip(('input', 'output', 'cache_write', 'cache_read'), vals):
                    b[name] += v
    return out


def main():
    today = datetime.now().astimezone().date()
    cutoff = time.time() - 8 * 86400  # files untouched for 8 days hold nothing in the window
    try:
        with open(CACHE) as fh:
            cache = json.load(fh)
    except (OSError, ValueError):
        cache = {}

    fresh = {}
    for root in roots():
        for path in glob.glob(os.path.join(root, '**', '*.jsonl'), recursive=True):
            try:
                st = os.stat(path)
            except OSError:
                continue
            if st.st_mtime < cutoff:
                continue
            sig = [st.st_size, st.st_mtime]
            hit = cache.get(path)
            if hit and hit.get('sig') == sig:
                fresh[path] = hit
                continue
            try:
                fresh[path] = {'sig': sig, 'entries': parse_file(path)}
            except OSError:
                continue

    try:
        os.makedirs(os.path.dirname(CACHE), exist_ok=True)
        tmp = CACHE + '.tmp'
        with open(tmp, 'w') as fh:
            json.dump(fresh, fh)
        os.replace(tmp, CACHE)
    except OSError:
        pass

    result = summarize((v['entries'] for v in fresh.values()), today)
    result['limits'] = fetch_limits()
    json.dump(result, sys.stdout)


if __name__ == '__main__':
    if len(sys.argv) > 1 and sys.argv[1] == '--self-test':
        from datetime import date
        a = {'m1:r1': ['2026-12-10', 1, 2, 3, 4], 'm2:r2': ['2026-12-05', 10, 20, 30, 40],
             'm3:r3': ['2026-12-01', 99, 99, 99, 99]}
        b = {'m1:r1': ['2026-12-10', 1, 2, 3, 4]}  # duplicate across files (resumed session)
        s = summarize([a, b], date(2026, 12, 10))
        assert s['today'] == {'input': 1, 'output': 2, 'cache_write': 3, 'cache_read': 4}, s
        assert s['week'] == {'input': 11, 'output': 22, 'cache_write': 33, 'cache_read': 44}, s
        print('claude_usage self-test passed')
    else:
        main()
