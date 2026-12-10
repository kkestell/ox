"""Timeline of every command that did not exit inline: reads, stops, and its completion."""
import json, os

HERE = os.path.dirname(os.path.abspath(__file__))
calls = json.load(open(os.path.join(HERE, 'calls.json')))

completions = {c['process_id']: c for c in calls if c['tool'] == 'completion'}
procs = {}
for c in calls:
    try:
        j = json.loads(c.get('text') or '')
    except ValueError:
        continue
    if c['tool'] == 'shell' and j.get('state') != 'exited':
        procs[j['process_id']] = dict(c, ops=[])
    elif c['tool'] == 'shell_process' and c['input'].get('process_id') in procs:
        procs[c['input']['process_id']]['ops'].append((c['ts'][11:19], c['input'].get('action'), j.get('state')))

for pid, p in procs.items():
    done = completions.get(pid)
    taken = done['ts'][11:19] if done else '-'
    how = 'background' if p['input'].get('background') else 'promoted'
    print(f"{pid} {p['sid']} {p['ts'][11:19]} {how} ops={p['ops']} completion_taken={taken}")
    print('   ', p['input'].get('command', '')[:140].replace('\n', '⏎'))
