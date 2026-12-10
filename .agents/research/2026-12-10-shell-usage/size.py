"""How much of each shell launch result is output, echoed command, and HTML escaping."""
import json, os

HERE = os.path.dirname(os.path.abspath(__file__))
calls = json.load(open(os.path.join(HERE, 'calls.json')))

total = out = cmd = esc = 0
for c in calls:
    if c['tool'] != 'shell':
        continue
    try:
        j = json.loads(c.get('text') or '')
    except ValueError:
        continue
    t = c['text']
    total += len(t)
    out += len(j.get('output') or '')
    cmd += len(j.get('command') or '')
    esc += t.count('\\u00') * 5
print(f'result chars {total}, output {out}, echoed command {cmd}, html-escape overhead ~{esc}')
