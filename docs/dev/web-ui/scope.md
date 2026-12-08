# Web client rebuild: scope decisions and behavior the renders don't show

The look is abb75757's rendering, captured for every docs scene in `reference/`.
Behavior is in `docs/interface.md` and `docs/dev/protocol.md`. This page holds
only what neither settles.

## Scope decisions

- The rebuild happens on branch `web-ui`; nothing merges to `main` until the
  client is ready.
- `web-ui`'s setup commit deletes the SwiftUI app with its pairing, UI tests,
  Swift CI and Makefile targets. The docs and their screenshots stay.
- The browser reaches `oxd` through the separate `ox` relay binary.
- The user runs the client on an iPhone 15 over Tailscale, in Safari and as a
  Home Screen app, and it resumes correctly after time in the background.
- Files: one file at a time, beside the chat on the desktop and on its own
  screen with Back on the phone. The tree is rooted at the session's directory,
  which can differ from the workspace.
- Unread and attention titles shimmer; no other row does.
- Usage and capabilities come from what the harness reports; nothing is specific
  to Claude.
- Markdown and highlighting use established libraries.
- Replay fixtures and test scenes stay out of the shipped client.
- Performance: a reload fetches only what the sidebar shows, and switching
  sessions is measured on the iPhone 15 with a representative transcript.

## Behavior to specify and test

- Scroll-follow: when following disengages and re-engages during streaming. The
  composer stays put when the reader scrolls back.
- Expanding a transcript row keeps it where it was on screen.
- Markdown and line breaks render in prompts as well as replies.
- Selection spans block boundaries in one gesture.
- An image the agent reads opens in the file viewer when clicked.
- A message from another session is identified by its sender, not by that
  session's editable title.
- Tool names display through a mapping that covers harness-specific and
  qualified names.
- A waiting descendant stays discoverable through collapsed ancestors.
- Sidebar order is drafts, then pinned sessions, then the rest.
- A workspace holds several drafts, which survive reload and are discarded one
  at a time.
- Right-click and long press open the same menu, and it stays open.
- Copy absolute path and copy relative path put different text on the clipboard.
- A file from the tree can be referenced in a prompt, which is distinct from
  attaching an image.
- Changing model, effort or permission mode is sent at once, and takes effect
  when `oxd` applies it.
- While an approval or question is pending, prompts can still be queued, as
  `oxd` queues them.
- Return on a touch keyboard inserts a newline.
- Focusing an input never zooms the phone. Keyboard-open and overscroll behavior
  is checked with real viewport changes.
- A long model name on the phone doesn't make the composer's controls overlap.
- A reconnect never moves the header.
