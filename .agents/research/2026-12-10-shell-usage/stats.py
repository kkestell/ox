"""Outcome counts, errors, output sizes, and per-session usage from calls.json."""
import collections, json, os

HERE = os.path.dirname(os.path.abspath(__file__))
calls = json.load(open(os.path.join(HERE, 'calls.json')))


def row(c):
    try:
        return json.loads(c['text'] or '')
    except ValueError:
        return None


launch = collections.Counter()
ops = collections.Counter()
per_session = collections.Counter()
outlen, errors = [], []
for c in calls:
    if c['tool'] == 'completion':
        continue
    per_session[(c['sid'], c['tool'])] += 1
    j = row(c)
    if c.get('is_error') or (c['text'] is not None and j is None):
        errors.append(c)
    if c['tool'] == 'shell' and j:
        launch[(j.get('state'), bool(c['input'].get('background')))] += 1
        outlen.append(len(j.get('output') or ''))
    elif c['tool'] == 'shell_process':
        ops[(c['input'].get('action'), j.get('state') if isinstance(j, dict) else None)] += 1

print('launches (state, background):', dict(launch))
print('process ops (action, state):', dict(ops))
if outlen:
    outlen.sort()
    print(f'output chars: n={len(outlen)} median={outlen[len(outlen)//2]} '
          f'p90={outlen[int(len(outlen)*.9)]} max={outlen[-1]}')
print('omitted-output markers:', sum('bytes omitted' in (c.get('text') or c.get('output') or '') for c in calls))
print('per session:')
for (sid, tool), n in sorted(per_session.items()):
    print(f'  {sid} {tool} {n}')
print(f'errors: {len(errors)}')
for c in errors:
    cmd = c['input'].get('command') or json.dumps(c['input'])
    print(f"  {c['sid']} {c['ts'][11:19]} {c['tool']}: {cmd[:120]!r} -> {(c['text'] or '')[:160]!r}")
