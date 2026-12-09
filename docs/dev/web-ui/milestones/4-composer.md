# 4. Composer, approvals, and new session

Sending, settings, approvals, questions, and drafts.

**Scenes:** `parity-composer-typed`, `parity-composer-error`,
`parity-attachments`, `parity-settings-menu`, `parity-pending`, `parity-skills`,
`skills`, `parity-usage`, `parity-usage-reset`, `approval`, `question`,
`parity-question`, `new-session`, `parity-new-session`.

## Composer

- The editor grows from one line to eight.
- On the desktop, Return sends and Shift+Return inserts a newline. On a touch
  keyboard, Return inserts a newline.
- Pasting an image attaches it. Pasting text inserts text.
- The action button is Stop only while the session works and the draft is blank.
  Otherwise it is Send. Right-click or long press on it offers Stop.
- Escape closes the command menu or, with it closed and the session working,
  stops the session.
- The user's own send or answer returns the transcript to the bottom.
- An archived session's composer is dimmed and disabled, with Unarchive over it.
- A send error shows above the composer.
- While an approval or question is pending, prompts can still be queued, as
  `oxd` queues them.

## Settings menu

- It holds Model, Effort, and Permission Mode. Effort is enabled only when the
  model has two or more.
- A change is sent at once, in any session state, and takes effect when `oxd`
  applies it. A spinner shows while it is pending.
- For a draft, the Model picker is grouped by harness.
- A long model name on the phone doesn't make the composer's controls overlap.

## Command menu

`/` and one word with no space opens autocomplete for `/name`. Every harness,
including Ur, offers `/clear` and `/compact` from `harness/list.commands`. When
the selected harness has `skills: true`, the menu also offers the skills from
`skill/list`. Up and Down move, Return and Tab accept, and up to six rows show
before it scrolls.

## Status line

- The status line sits below the composer, whose frame holds only Attach, the
  editor, and Send or Stop. It starts with the settings menu and the context
  ring and ends with the usage entries.
- Usage entries such as `5h 28% 2h 22m`, colored by pace against the elapsed
  share of the window: blue well under, cyan under, orange over, red well over.
  "<window> reset" after a reset.
- A context ring fills clockwise from 6 o'clock. Hovering it shows "N% of W
  tokens used".
- Archived sessions show no usage entries or context ring. The phone shows no
  usage entries.

## Approvals

- The front approval card sits at the top of the composer.
- A permission card asks "Allow <Tool>?" and shows the call. Allow sends
  approval. Deny, or Return in the reply field, denies and sends any typed
  reply.
- A question form shows "N of M" and lets the user choose among options or write
  their own. Return in the Other field moves to Next or Submit.

## New session

- New Session, in the toolbar and in a workspace heading's menu, opens a draft
  and, on the phone, jumps straight to it.
- A draft shows rows above the composer for the workspace, a picker that ends
  with Add Workspace…, and, only when `workspace/get` reports a repository, New
  Worktree or Work Locally.
- Sending a draft creates the session.
- A workspace holds several drafts. They survive a reload and are discarded one
  at a time, with Discard Draft in the draft row's menu.
- Drafts sit first in their workspace, newest first. A draft row shows the first
  line of its prompt and a document mark.

## Decisions made during the build

- Each existing session keeps its own unsent message in the browser across
  session switches, reloads, and browser restarts.
- A new-session draft appears in the sidebar and survives reload once it holds
  nonblank text or an image. An empty editor does neither.
- The desktop transcript and live-session composer use the full detail width;
  they do not share the new-session draft's centered column. The closing visual
  fixes cover the remaining compatible findings, retaining GitHub syntax colors,
  accessible touch targets, and the milestone's command and settings behavior.
