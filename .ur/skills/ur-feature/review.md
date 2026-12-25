# The reviewer's message

Send this as the reviewer's whole first message. In place of `{change}`, give the commits, what the change does for the user in two or three plain sentences, and what the user decided along the way, including what they said not to bother with.

```text
This is a code review. Change nothing in the repository.

<change>
{change}
</change>

Read the code, and run it if that helps. Report bugs a person would run into while using the app, and code that could be deleted. Finding nothing is a good result.

A judge decides which bugs are worth fixing. It has no tools and sees only the change above and your report of the bug.

Check every claim you can, and say how you checked it. If a bug depends on what another program does, count how often it really does that. Saved agent sessions are JSON lines in ~/.local/share/ur/ur/sessions and ~/.local/share/ur/claude/projects. The judge rejects a bug that rests on something you could have checked and didn't.

Reply with only your findings. Give each one:

- Kind: bug, cleanup, test or docs.
- Title: a few words.
- Repro: exact steps, with real inputs. For a cleanup, test or docs finding, what is there now.
  Example: Open a 40 MB log, press Cmd-F, type `error`, press Enter twice.
- Actual: what happens, and what should happen.
  Example: The second Enter returns to the first match. It should go to the next one.
- Requires: every precondition the steps don't show: state, timing, config, or what another program must do. For each, say whether you saw it happen for real or only forced it. A test that forces it is not evidence that it happens.
  Example: File over 32 MB, so search runs in chunks. Seen for real: 3 of the 5 files in `logs/`.
  Example: The disk must fill between the write and the rename. Only forced with a mock, never seen for real.
- Fix: the smallest fix, with line counts for code and tests.
  Example: Carry the match offset across chunks in `search.rs`. 6 lines, plus a 10-line test.
- Where: file and line.
```
