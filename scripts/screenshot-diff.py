#!/usr/bin/env python3
"""Capture the screenshot scenes at a base commit and in this checkout, and report the images that differ."""

import argparse
import filecmp
from pathlib import Path
import shutil
import signal
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / '.state/screenshot-diff'
SHOTS = Path('.state/screenshots')
PLATFORMS = ('desktop', 'phone')
# A pull request comment holds up to 50 attached files, two for each change it shows.
SHOWN = 25


def output(*args, cwd=ROOT):
    return subprocess.run(args, cwd=cwd, check=True, capture_output=True, text=True).stdout.strip()


def capture(tree, scenes, platform):
    """Captures scenes in the checkout at tree and returns the images by their path under the captures."""
    shutil.rmtree(tree / SHOTS, ignore_errors=True)
    args = [sys.executable, tree / 'scripts/capture.py', *scenes]
    if platform:
        args += ['--platform', platform]
    if subprocess.run(args, cwd=tree, stdout=subprocess.DEVNULL).returncode:
        raise SystemExit(f'screenshot-diff: capture failed in {tree}')
    return {p.relative_to(tree / SHOTS): p for p in (tree / SHOTS).glob('*/*.png')}


def size(path):
    return tuple(int(n) for n in output('magick', 'identify', '-format', '%w %h', path).split())


def compare(before, after, diff, tmp):
    """Returns the number of pixels that differ, and draws them over before into diff."""
    if size(before) != size(after):
        width, height = (max(a, b) for a, b in zip(size(before), size(after)))
        padded = []
        for name, path in (('before', before), ('after', after)):
            padded.append(Path(tmp) / f'{name}.png')
            output('magick', path, '-background', 'none', '-extent', f'{width}x{height}', padded[-1])
        before, after = padded
    result = subprocess.run(['magick', 'compare', '-metric', 'AE', before, after, diff], capture_output=True, text=True)
    if result.returncode not in (0, 1):
        raise SystemExit(f'screenshot-diff: compare {after}: {result.stderr.strip()}')
    return round(float(result.stderr.split()[0]))


def label(path):
    platform, scheme = path.stem.split('-')
    return f'{path.parent} {platform} {scheme}'


def stem(path):
    return f'{path.parent}-{path.stem}'


def comment(changes, total, base):
    """Writes the pull request comment: every change, with images for the first SHOWN."""
    lines = []
    if not changes:
        lines.append(f'No screenshots differ from {base}.')
    else:
        lines.append(f'{len(changes)} of {total} screenshots differ from {base}.')
    for kind, path, pixels in changes[:SHOWN]:
        name = stem(path)
        lines += ['', f'#### {label(path)}']
        if kind == 'changed':
            lines += [f'{pixels:,} pixels changed.', '', '| After | Difference |', '| --- | --- |',
                      f'| ![{label(path)}](./{name}-after.png) | ![{label(path)}, difference](./{name}-diff.png) |']
        elif kind == 'added':
            lines += ['New scene image.', '', f'![{label(path)}](./{name}-after.png)']
        else:
            lines += ['Removed.']
    if changes[SHOWN:]:
        lines += ['', 'Also differ:', '']
        lines += [f'- {label(path)} ({kind})' for kind, path, _ in changes[SHOWN:]]
    (OUT / 'comment.md').write_text('\n'.join(lines) + '\n')


def main(args):
    base = output('git', 'merge-base', args.base, 'HEAD')
    short = output('git', 'rev-parse', '--short', base)
    with tempfile.TemporaryDirectory(prefix='ox-screenshot-diff.', dir='/tmp') as tmp:
        tree = Path(tmp) / 'base'
        output('git', 'clone', '-q', '--shared', '--no-checkout', output('git', 'rev-parse', '--path-format=absolute', '--git-common-dir'), tree)
        output('git', 'checkout', '-q', '--detach', base, cwd=tree)
        print(f'screenshot-diff: capturing {short}', file=sys.stderr, flush=True)
        known = [s for s in args.scenes if (tree / 'docs/screenshots' / f'{s}.json').exists()]
        before = capture(tree, known, args.platform) if known or not args.scenes else {}
        print('screenshot-diff: capturing this checkout', file=sys.stderr, flush=True)
        after = capture(ROOT, args.scenes, args.platform)

        shutil.rmtree(OUT, ignore_errors=True)
        OUT.mkdir(parents=True)
        changes = []
        images = before.keys() | after.keys()
        # Each scene's dark images come before its light ones.
        for path in sorted(images, key=lambda p: (p.parent.name, p.stem.split('-')[0], p.stem.endswith('-light'))):
            name = stem(path)
            if path not in after:
                shutil.copy(before[path], OUT / f'{name}-before.png')
                changes.append(('removed', path, 0))
            elif path not in before:
                shutil.copy(after[path], OUT / f'{name}-after.png')
                changes.append(('added', path, 0))
            elif not filecmp.cmp(before[path], after[path], shallow=False):
                pixels = compare(before[path], after[path], OUT / f'{name}-diff.png', tmp)
                if not pixels:
                    (OUT / f'{name}-diff.png').unlink()
                    continue
                shutil.copy(before[path], OUT / f'{name}-before.png')
                shutil.copy(after[path], OUT / f'{name}-after.png')
                changes.append(('changed', path, pixels))
    comment(changes, len(images), short)
    for kind, path, pixels in changes:
        print(f'{kind:8} {label(path)}' + (f' ({pixels:,} pixels)' if pixels else ''))
    print(f'{len(changes)} of {len(images)} images differ from {short}; see {OUT.relative_to(ROOT)}/')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('scenes', nargs='*', help='scene names (default: all in docs/screenshots/)')
    parser.add_argument('--base', default='origin/dev', help='compare with the merge base of this commit and HEAD')
    parser.add_argument('--platform', choices=PLATFORMS, help='capture only one platform')
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(143))
    try:
        main(parser.parse_args())
    except KeyboardInterrupt:
        sys.exit(130)
