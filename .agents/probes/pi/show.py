"""python3 show.py CASE [CHANNEL ...]; no channels gives a compact timeline."""
import gzip
import json
import sys

case, *channels = sys.argv[1:]
with gzip.open(case+'.jsonl.gz','rt') as source:
    for i, line in enumerate(source,1):
        ms, tag, raw = json.loads(line)
        if channels:
            if tag in channels:
                print(raw if isinstance(raw,str) else json.dumps(raw),end='' if isinstance(raw,str) and raw.endswith('\n') else '\n')
            continue
        if tag in ['sse','dummy key matched','write']:continue
        if tag=='exec':raw=' '.join(raw[0])+' in '+raw[1]
        if tag.startswith('/v1'):
            obj=json.loads(raw)
            raw=[obj['model'],[x['function']['name'] for x in obj.get('tools',[])],str(obj['messages'][-1])[:150]]
        if tag=='stdout' and raw.startswith('{'):
            obj=json.loads(raw)
            kind=obj.get('type')
            if kind=='message_update':raw=obj['assistantMessageEvent']['type']
            elif kind in ['message_start','message_end']:
                msg=obj['message'];raw=[kind,msg['role'],msg.get('stopReason'),msg.get('errorMessage')]
            elif kind=='response':
                data=obj.get('data')
                if obj.get('command')=='get_state' and data:
                    data={**data,'model':data.get('model',{}).get('id')}
                raw=[obj.get('command'),obj.get('success'),obj.get('error'),str(data)[:420]]
            elif kind in ['agent_end','turn_end']:raw=kind
        print('%4d %9.2f %s'%(i,ms,tag),str(raw).strip()[:550])
