# Reference screenshots

Each folder holds one scene from `docs/screenshots/`, rendered by an earlier web
client, as `<platform>-<scheme>.png`. `make compare` captures the new client in
the same scene and sets the two side by side;
[documentation.md](../../documentation.md) describes how.

## What a reference settles

The references are a sanity check, not a specification. When they conflict, code
quality comes first, then the milestone files, then the references. Matching a
reference is never a reason for a one-off value or a special case.

A capture has the same elements, icons, borders, backgrounds, states, hierarchy,
and rough proportions as its reference. Positions, gaps, and line breaks may
differ, and are not findings.

A scene often shows areas a later milestone builds. A milestone's closing check
judges a capture on what that milestone and earlier milestones build. A task's
check judges only what the task delivers, and anything already built that it
broke.

`make compare` exits nonzero when a capture fails or a reference is missing. A
capture may differ in size from its reference; the side-by-side pads the smaller
one with gray. A comparison passes only when it exits zero and every
side-by-side it writes has been read. Each scene is compared on the platforms
its `platforms` lists.

## Where the client departs from the references

The milestone files and this list win over the references.

- `settings-iphone` and `parity-settings-unpair` show iPhone pairing, which the
  client leaves out. No `make compare` run names them.
- `parity-image-view` shows the file viewer replacing the desktop detail or
  occupying its own phone level, not the reference's dialog.
- `file-preview` on the phone shows the containing folder subtitle and unwrapped
  source lines, as required by Milestone 5.
