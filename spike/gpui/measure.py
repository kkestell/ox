"""Summarize the numeric stdout of one or more --measure runs (never the fixtures)."""
from math import ceil
from statistics import median
import sys


def report(label, seconds):
    ms = sorted(x * 1000 for x in seconds)
    assert ms and ms[0] >= 0
    print(f"{label}: {len(ms)} samples, ms median {median(ms):.2f}, "
          f"p95 {ms[ceil(len(ms)*.95)-1]:.2f}, max {ms[-1]:.2f}; "
          f">34ms {sum(v>34 for v in ms)}, >50.1ms {sum(v>50.1 for v in ms)}")


def check(path):
    print(path)
    with open(path) as data:
        rows = [list(map(float, line.split())) for line in data]
    sent = {int(r[1]): r[7] for r in rows if r[0] == 5}
    frames = sorted((r for r in rows if r[0] != 5), key=lambda r: r[-1])
    print('Metal timestamps:', len(frames), 'skipped:', sum(not r[-1] for r in frames))
    assert frames and all(r[-1] > 0 for r in frames)
    # Phase, step, first/last visible row (one-based), parsed source and
    # plain-text bytes, output bytes, update, drawable acquisition, display.
    if sent:
        assert list(sent) == list(range(395))
        report('input intervals', [sent[i] - sent[i-1] for i in range(1,395)])
        progress = {}
        for r in frames:
            if r[4] and r[5]:
                progress.setdefault(int(r[4]), r)
        assert list(progress) == [*range(100, 39488, 100), 39488], f"only {len(progress)} distinct revisions reached the display"
        assert progress[39488][5] == 38875
        times = [r[-1] for r in progress.values()]
        print('presented revisions:', len(times), 'of 395; duration:', times[-1]-sent[0])
        report('progress intervals', [b-a for a,b in zip(times,times[1:])])
        report('delivery to parsed frame', [r[-1] - sent[(n-1)//100] for n,r in progress.items()])
        report('all presentation intervals', [b[-1]-a[-1] for a,b in zip(frames, frames[1:]) if b[-1]<=times[-1]])
        return
    last = max(r[3] for r in frames)
    expected = {1:0, 567:2065, 43:14255}[last]
    for phase, label in [(1,'open'), (2,'scroll'), (3,'expand')]:
        if phase == 2 and last != 567 or phase == 3 and last == 43:
            continue
        changes = {}
        for r in frames:
            if r[0] != phase or not r[2]:
                continue
            if phase == 1 and (r[3] != last or r[4] != expected):
                continue
            if phase == 3 and r[6] != (1048576 if last == 1 else 36142):
                continue
            changes.setdefault(int(r[1]), r)
        assert changes, f"no visible frame for {label}"
        first = next(iter(changes.values()))
        print(label, len(changes), 'first (ms)', round((first[-1]-first[7])*1000,2))
        if phase == 2:
            assert list(changes) == list(range(143))
            assert all(r[2] == min(last, ix*4+1) for ix, r in changes.items())
            assert changes[142][3] == last
            covered = {n for r in changes.values() for n in range(int(r[2]), int(r[3])+1)}
            print('scroll rows covered:',len(covered),'of',int(last))
            assert len(covered) == last
            report('scroll intervals', [changes[i][-1]-changes[i-1][-1] for i in range(1,143)])
        else:
            assert len(changes) == 12
        report(label+' to display', [r[-1]-r[7] for r in changes.values()])
        report(label+' to drawable', [r[-2]-r[7] for r in changes.values()])


for path in sys.argv[1:]:
    check(path)
