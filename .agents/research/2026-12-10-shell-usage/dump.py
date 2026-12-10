"""Pair every shell / shell_process call since a UTC time with its result.

usage: python3 -I dump.py [SINCE] [UNTIL]   (ISO UTC, default 2026-12-10T17:00)
Writes calls.json beside this script from Ox's event store.
"""
import json, os, sqlite3, sys

HERE = os.path.dirname(os.path.abspath(__file__))
DB = os.path.join(os.environ.get('XDG_STATE_HOME', os.path.expanduser('~/.local/state')), 'ox', 'ox.db')
SHELL_TOOLS = ('mcp__ox__shell', 'mcp__ox__shell_process', 'shell', 'shell_process')

since = sys.argv[1] if len(sys.argv) > 1 else '2026-12-10T17:00'
until = sys.argv[2] if len(sys.argv) > 2 else '9999'
db = sqlite3.connect(f'file:{DB}?mode=ro', uri=True)
rows = db.execute(
    "select session_id, created_at, data from events where created_at >= ? and created_at < ? order by id",
    (since, until)).fetchall()

uses, out = {}, []
for sid, ts, d in rows:
    e = json.loads(d)
    key = (sid, e.get('tool_use_id'))
    if e.get('type') == 'tool_use' and e.get('tool_name') in SHELL_TOOLS:
        uses[key] = dict(sid=sid, ts=ts, tool=e['tool_name'].removeprefix('mcp__ox__'), input=e.get('input') or {})
    elif e.get('type') == 'tool_result' and key in uses:
        call = uses.pop(key)
        r = e.get('result') or {}
        out.append(call | dict(end=ts, text=r.get('text', ''), is_error=bool(r.get('is_error'))))
    elif e.get('type') == 'prompt' and e.get('shell_completion'):
        c = e['shell_completion']
        out.append(dict(sid=sid, ts=ts, tool='completion', process_id=c.get('process_id'),
                        exit_code=c.get('exit_code'), signal=c.get('signal'), stopped=c.get('stopped'),
                        output=c.get('output', '')))
out += [u | dict(text=None) for u in uses.values()]  # calls with no result yet
json.dump(out, open(os.path.join(HERE, 'calls.json'), 'w'), indent=1)
print(f'{len(out)} records since {since} -> calls.json')
