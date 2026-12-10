# Ox composer: rationale

## Main idea

The composer has three zones, each in a fixed place on desktop and phone. Above the box sits what is waiting: messages queued for later. The box holds what the user is writing: images, text, add-image and commands buttons, and one action cluster whose icon always shows what Return will do. Below the box, a strip shows the session's state: permission mode, model with effort, and a meter for context and usage. Each item in the strip is a button that opens its picker. When the agent needs an answer, the request card takes the box's place, because answering is the only useful input at that moment. Archiving replaces the box with an Unarchive bar. The user never has to look for where a fact lives: what they write is in the box, what the session is set to is under it, and what is pending is over it.

Wireframe names refer to the research wireframes of other apps' composers, which are not part of this branch; numbers in brackets are parts in `desktop.html` [Dn] and `phone.html` [Pn].

## Decisions

### 1. Text area on top, control row beneath, inside one box [D2–D7, P1–P4]

- Research: universal among the strongest designs: ChatGPT macOS (`chatgpt-composer-wireframe` #2), Codex (`codex-desktop` #1), Copilot (`copilot-desktop` #1), Claude Code iOS (`claude-code-mobile` A), Happy (`happy-mobile` A). The single-line pill (ChatGPT iOS, Gemini) fits chat apps, not prompts that run several paragraphs.
- Cost: an idle box takes two rows of height where a pill takes one.

### 2. Growth capped at 40% of the window, then inner scroll [D19, P1]

- Research: ChatGPT macOS grows to about 12 lines, then scrolls with a fixed row (`chatgpt-composer-wireframe` #13). Claude Code iOS has no cap and buries the transcript (`claude-code-mobile` C).
- A fraction of the visible viewport replaces a line count, so the phone with its keyboard up keeps part of the transcript in view.
- Cost: a very long prompt is edited through a scrolling window.

### 3. Per-session draft including images [D3]

- Research: none of the apps shows draft persistence; the requirement sets this.
- The draft is part of the session the user switches to, and it survives a reload. A permission card, a question, or archiving hides the draft without discarding it.
- Cost: images stay in the draft until they are sent or removed, so the client holds them in storage.

### 4. One action cluster whose icon states Return's action [D6, D7, D11, D12, P4, P12, P13]

- Idle: ↑ (greyed when empty). Working with an empty box: stop alone. Working with text: stop beside a queue button (≡+) with a ▾ menu: Queue (↵), Steer now (⌘↵), Stop and send (⌘⇧↵). Starting: spinner.
- Research: Copilot's running send menu with Stop and Send, Add to Queue, and Steer with Message, with shortcuts printed (`copilot-desktop` #15); Codex's single disc that changes icon by state (`codex-desktop` #12).
- Return queues while the agent works, and steering is the explicit second gesture. The safer action is the default, and Codex's queued-row Steer button (`codex-desktop` #13) lets the user change their mind later. Copilot makes steer the default (`copilot-desktop` #15); this design reverses it.
- Cost: steering immediately takes ⌘↵ or a second click, one gesture more than in Copilot. Two buttons sit side by side while working, so stop is a separate target from send. This guards against stopping by mistake, but takes width.

### 5. Queue tucked behind the top of the box, each row with Steer now, edit, remove [D1, D21, P10, P11]

- Research: Codex VS Code queued rows with Steer, trash, and more (`codex-desktop` #13); Copilot pending bubbles with edit, send now, and remove (`copilot-desktop` #17). The tucked tab shape is ChatGPT macOS's tab strip (`chatgpt-composer-wireframe` #1). Claude Code iOS queues invisibly (`claude-code-mobile` B), which this design avoids.
- Each queued message sends as its own turn, in order. Rows edit in place; ↑ in an empty box edits the last one, the terminal convention.
- Cost: with three or more items the stack takes vertical space, so past three rows it collapses to "Queued · n ›". There is no reordering.

### 6. Add image opens the system picker directly; paste and drop also attach [D4, D14, P2]

- Research: Claude Code's `+` menu is mostly connectors and plugins (`claude-code-desktop` #8). Ox attaches only images, so a menu would hold one item. iOS's own image picker already offers Photo Library, Take Photo, and Choose File, which matches the system picker the web uses.
- Cost: if Ox later attaches other kinds of content, `+` will need a menu.

### 7. Draft thumbnails with ×, rejected files as error tiles [D2, D14, P8]

- Research: Claude Code's removable chip (claude-code-1) and Gemini's sent thumbnails (`gemini-mobile` #5). No app shows rejection, so the design fills that gap. The error sits where the image would have been and names the reason and the limit ("14 MB · max 5 MB", ".pdf · images only"), so it cannot be missed and needs no toast.
- Cost: an error tile stays until dismissed, which is one tap more than a toast that disappears on its own. Limits come from the harness where it reports them.

### 8. Commands and skills: a `/` button and `/` at the start of the text open one list [D5, D13, P3, P25]

- Research: Claude Code's boxed `/` button (claude-code-1) and "Type / for commands" placeholder (`claude-code-mobile` A); the `@` popover's bold match (`claude-code-desktop` #10). Commands and skills are separate sections, as the harness reports them.
- On the phone the button matters more, because `/` is on the iOS symbol keyboard.
- Cost: a second icon in the box row. The chosen command becomes a token, which is more to build than plain text.

### 9. Session strip under the box: mode, model · effort, meter [D8–D10, P5–P7]

- Research: Claude Code desktop puts mode, model with effort, and a ring below the box (`claude-code-desktop` #13). Copilot shows the cost of scattering the same facts over three places (`copilot-desktop` #9, #10, #18).
- Keeping settings out of the box row leaves that row for writing actions only, and the strip reads as the session's status line (claude-code-10).
- Cost: one more row of height. On the phone it is a 44pt row that stays visible with the keyboard up.

### 10. Permission mode is a chip that always shows the mode's name [D8, D16, P5]

- Research: ChatGPT macOS's persistent "Full access" chip and its menu titled with the question it answers, with descriptions (`chatgpt-composer-wireframe` #4, #9); Claude Code's per-session list with descriptions (`claude-code-desktop` #9). This avoids Claude Code's plain label that moves between sides (`claude-code-desktop` #5) and Happier's unlabelled icons.
- The chip is first in the strip and the last item dropped at any width. It inverts only when the harness marks a mode as skipping approvals, since Ox cannot infer risk from a name.
- Cost: no keyboard shortcut cycles modes. ⇧Tab, the terminal convention, is the browser's backward focus move and stays that way, so changing mode takes a click or a Tab stop.

### 11. Model picker: search first, grouped by harness, effort as a segmented control in the same popover [D9, D15, P6, P14–P16]

- Research: Cursor's search field (`cursor-desktop` #9), Windsurf's search with sections (windsurf-2), Happy's grouping by provider (`happy-mobile` B). The label format "Opus 5.5 High" with effort dimmer is ChatGPT macOS's (`chatgpt-composer-wireframe` #5). Claude Code's named effort levels (`claude-code-desktop` #12) beat ChatGPT's unlabelled slider and its model list hidden behind `›` (`chatgpt-composer-wireframe` #10, #11).
- Model and effort are picked in one surface with one click each. The segment shows only the levels the selected model offers, and is hidden when it offers none.
- Cost: a long list and the effort control share one popover. The list scrolls while the effort control stays pinned at the foot. Effort is not shown per model in the list.

### 12. One meter for context and usage; a popover with context and usage windows with pace [D10, D17, D24, P7, P20–P22]

- Research: Copilot's ring, percentage, and popover with tokens (`copilot-desktop` #14); Codex's "31% used, 81k / 258k" (`codex-desktop` #8); Happy's usage rings with reset times and "Updated 8 min ago" (`happy-mobile` #18–#20). Claude Code's unlabelled ring is the failure avoided here (`claude-code-desktop` #7).
- Pace: no app shows it. Each usage bar carries a tick at the share of the window elapsed, so fill past the tick means ahead of pace, and the text states it in words with the reset time.
- Warnings surface without opening anything: from 85% context the meter inverts, and a usage window at 90%, or on pace to run out before reset, adds its own chip ("5h 94%").
- Cost: two kinds of data share one entry point. Usage applies to the account, not the session, but it sits where the user already looks for limits.

### 13. Permission requests and questions replace the box [D22, D23, P17–P19, P23, P24]

- Research: Zed's question card docked at the composer with options (zed-1); Claude iOS's blocked-session card with a full-width Approve button (claude-ios-2). No app shows deny-with-reply, multi-select, or "Other", so the design fills those gaps.
- While the agent waits, only the answer moves the session forward, so the card takes the box's place instead of stacking above it. The draft returns afterwards.
- The options are the harness's own, numbered for digit keys on desktop and stacked at full 44pt width on the phone. The optional reply goes with whichever option is chosen, and ↵ in the reply denies with it, the common case of "no, do this instead". Questions go one step at a time with a header marking which are answered, checkboxes or radios as the harness asks, and an "Other…" field that selects itself when typed into.
- Cost: the user cannot write a new message while a request is pending. They answer first, which matches what the agent can accept.

### 14. Locked states say why, in place [D26, D27, P26, P27]

- Research: no capture shows either state. Claude Code's disabled menu row with its reason underneath (`claude-code-desktop` #8) is the pattern; greyed send arrows with no reason (`happy-mobile` #8) are the failure.
- Starting: the draft can be written, and the action shows a spinner with "Starting session…" beside it. Archived: one bar, "Archived", with an Unarchive button. The draft returns on unarchive.
- Cost: none beyond the drawing; the user can write a draft that cannot be sent yet, which is the point.

### 15. Keyboard: Return acts, ⇧Return breaks lines, Esc unwinds [D28]

- Research: Copilot's Enter / Alt+Enter split with printed shortcuts (`copilot-desktop` #15); ChatGPT's shortcut tooltips (`chatgpt-composer-wireframe` #5, #6); Claude Code's Esc to interrupt (terminal).
- Return never sends while an input method is composing; it commits the candidate. Esc closes the nearest thing first: menu, then queued-message edit, then the turn. ⌘⇧M opens the model picker, and every strip control is a Tab stop with arrow-key menus.
- Cost: Esc as stop can end a turn by accident when nothing else is open. The trade buys a one-key stop that terminal users already know.

### 16. Phone: same zones, sheets for pickers, strip rides the keyboard [P5, P9, P14–P16, P20]

- Research: Cursor's composer sheet sitting on the keyboard (`cursor-mobile` #1, #7); Happy's picker anchored above the composer (`happy-mobile` B). Bottom sheets are the iOS convention for a list with search.
- 16px inputs, 44pt targets throughout, visualViewport to follow the keyboard, home-indicator inset only with the keyboard down. Return inserts a new line and the button sends, as in iOS chat apps. Long press on send opens the same send menu as right-click on desktop.
- Cost: with the keyboard up, the queue, box, and strip leave little transcript visible during a long draft. The 40% cap bounds it.

### 17. Narrow desktop window drops detail before controls [D25]

- The strip drops effort and then the meter percent; both stay in their popovers. The mode name and every box control remain.
- Cost: at very narrow widths effort is only visible after opening the picker.

## Gaps the research does not cover

The research shows no rejected attachment, no draft persistence, no usage pace, no creating or archived state, and no input-method handling. The design for each follows from the requirement and from adjacent patterns cited above, not from a shipping app.
