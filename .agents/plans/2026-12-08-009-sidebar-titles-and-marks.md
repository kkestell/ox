# Row titles and trailing marks in the sidebar

## Goal

Deliver task 3 of 8 of
[milestone 2](../../docs/dev/web-ui/milestones/2-sidebar.md), its Rows section,
built on tasks 1 and 2 (commits b54bc37 and e74b49f). A title is one line and
fades over its end when cut short. It is bold when the session is pinned,
waiting, or unread, and waiting and unread titles shimmer in step, stopping
under `prefers-reduced-motion`. Each row ends in one mark: waiting, running,
unread, background, or age, the first that applies. Archived rows show only
unread or age, and parked rows look idle. Ages update every minute.

Menus and dialogs (tasks 4–6) and marking the selected session read and
notifications (task 7) are later work.

Scenes: `parity-sidebar-marks`, `parity-sidebar-priority`,
`parity-sidebar-archived`, `parity-sidebar-active`.

## Related code

- `cmd/ox/web/src/sidebar.ts`: groups and rows per section. It owns the
  sidebar's rules and gains the mark, emphasis, and age rules.
- `cmd/ox/web/src/sidebar.test.ts`: its `session(id, fields)` helper builds a
  `ListedSession`.
- `cmd/ox/web/src/protocol.ts`: `ListedSession.unread` is the history position
  of the latest unread turn, absent when read. `Notifications` lacks
  `session/unread` and `session/read`
  ([protocol](../../docs/dev/protocol.md#workspace-and-session-events)).
- `cmd/ox/web/src/store.ts`: `reduce` applies session notifications through
  `changeSession`. `store.test.ts`: "applies pins, archives, labels, and
  parking without losing other fields" and "keeps the same state and notifies
  none for a batch that changes nothing".
- `cmd/ox/web/src/Row.tsx`, `Row.module.css`: the shared row. The select
  button holds the bare title and clips it (`overflow: hidden`,
  `white-space: nowrap`); its `::after` covers the row; the chevron follows the
  title.
- `cmd/ox/web/src/Sidebar.tsx`: memoized `SessionRow` renders `Row`; `Sidebar`
  takes its data and callbacks from `App`.
- `cmd/ox/web/src/App.tsx`: the one component that reads state; architecture
  assigns it the minute clock.
- `cmd/ox/web/src/tokens.css`: `--duration-loop: 1s`, `--easing`,
  `--color-warning`, `--color-accent`, `--color-on-accent`, `--weight-bold`,
  `--space-7`, `--icon-size`.
- `cmd/ox/web/tests/sidebar.spec.ts`: asserts row order with
  `getByRole("listitem")` and `toHaveText`, which an age inside the list item
  would break.
- `scripts/screenshots.py`: the stand-in `oxd` takes `unread` on any session
  and stamps `created_at` `ago` minutes plus 30 seconds before it starts.
- `scripts/webshot.mjs`: `make compare` captures with
  `animations: "disabled"`.
- `docs/dev/architecture.md`, "Sidebar": `App` owns the minute clock and passes
  the time to each row; the shimmer is a CSS animation started at the document
  timeline's origin.
- `git show web-modules:cmd/ox/web/src/sidebarModel.ts`: `sessionMark`,
  `callsForUser`, and `shortAge`, adapted below.
- `git show 31e2775:cmd/ox/web/src/sidebar.css`: the earlier client's fade, a
  scroll-driven animation on the title, and its shimmer gradient and timing.

## Decisions

**The rules.** `sidebar.ts` adds:

```ts
// SessionMark is what a session's row shows at its trailing edge.
export type SessionMark = "waiting" | "running" | "unread" | "background" | "age";

// sessionMark is the first that applies of waiting, running, unread,
// background, and age. An archived session shows only unread or age, and a
// parked one reads as idle.
export function sessionMark(session: ListedSession): SessionMark {
  const unread = session.unread !== undefined;
  if (session.archived) return unread ? "unread" : "age";
  if (session.state === "requires_action") return "waiting";
  if (session.state === "running") return "running";
  if (unread) return "unread";
  return session.state === "background" ? "background" : "age";
}

// TitleEmphasis is how a row's title stands out: bold, or bold with a shimmer.
export type TitleEmphasis = "bold" | "shimmer";

// titleEmphasis shimmers a title whose mark is waiting or unread, and bolds a
// pinned session's.
export function titleEmphasis(session: ListedSession): TitleEmphasis | undefined;

// shortAge is the time from createdAt, an RFC 3339 time, to now, in
// milliseconds, in its largest whole unit: "now" under a minute, then "Nm",
// "Nh", "Nd", "Nw", and "Ny".
export function shortAge(createdAt: string, now: number): string;
```

Waiting and unread mean the mark, not the state alone: a running session with
an unread turn shows the spinner and a plain title, as `parity-sidebar-priority`
shows. `shortAge` follows the earlier module's thresholds (under 60 minutes,
24 hours, 7 days, 365 days); a time ahead of the clock reads `now`. Age counts
from `created_at`, the only time `workspace/list` gives.

**Unread follows the listing.** `protocol.ts` adds
`"session/unread": { session_id: string; unread: number }` and
`"session/read": { session_id: string }`. `reduce` sets `unread` on the first
and removes the field on the second, keeping the state when nothing changes.
The mark is then right while the page stays open; task 7 adds the call that
marks a session read.

**The minute clock.** A new `src/clock.ts` exports `useMinuteClock(): number`,
`Date.now()` held in state and refreshed by a 60-second `setInterval`. `App`
calls it and passes `now` to `Sidebar`, which passes it to every `SessionRow`,
so each row re-renders once a minute, the cost architecture records.

**The row.** `Row` gains two props:

```ts
// emphasis bolds the title, or bolds it and sweeps a shimmer across it.
emphasis?: "bold" | "shimmer";
// mark sits at the row's trailing edge and describes the select button.
mark?: ReactNode;
```

- The select button holds
  `<span className={styles.title}><span className={shimmer} onAnimationStart={alignShimmer}>{title}</span></span>`,
  so its accessible name stays the title. The clip and `white-space: nowrap`
  move from `.select` to `.title`, a block.
- The fade: `.title` runs `animation: cut linear both` with
  `animation-timeline: scroll(self inline)`, whose keyframes set
  `mask-image: var(--mask-fade-end)`. A scroll timeline is active only while
  the title overflows, so only a cut title fades. The fade is on the outer span
  because a mask on the select button would also mask its `::after` focus
  ring.
- Bold: either emphasis sets `font-weight: var(--weight-bold)` on `.title`.
- The shimmer, all inside `@media (prefers-reduced-motion: no-preference)`:
  `.shimmer` is a block with `color: transparent`, a background of
  `linear-gradient(90deg, var(--color-label) 40%, var(--color-label-secondary) 50%, var(--color-label) 60%)`
  at `90% 0 / 300% 100% no-repeat`, clipped to the text with
  `background-clip: text` (add `-webkit-background-clip: text` if WebKit needs
  it in the visual check), and
  `animation: shimmer var(--duration-shimmer) infinite`. Its keyframes move
  `background-position-x` from 90%, eased by `var(--easing)`, to 10% at 54%
  (a 1.4 s sweep), and hold 10% to 100% (a 1.2 s pause). The shimmer sits on
  the inner span so its animation is the only one there; reduced motion leaves
  a bold, plain title.
- `alignShimmer`, a module function in `Row.tsx`, sets `startTime = 0` on each
  of `event.currentTarget.getAnimations()`, starting every sweep at the
  document timeline's origin. `animationstart` fires whenever the animation
  starts, on mount, when a row starts to shimmer, and when reduced motion is
  turned off, so every case lands in step without an effect or ref.
- The mark: when `mark` is set, `Row` renders it after the disclosure in
  `<span id={useId()} className={styles.mark}>`, `flex: none`,
  `margin-inline-start: auto`, `--color-label-secondary`, and gives the select
  button `aria-describedby` that id.

**The marks.** `Sidebar.tsx` renders a `Mark` for each `SessionRow` from
`sessionMark`:

| Mark         | Shows                                                                                                                       | Accessible name   |
| ------------ | --------------------------------------------------------------------------------------------------------------------------- | ----------------- |
| `waiting`    | Lucide `CircleAlert`, filled `--color-warning`, its inner strokes `--color-on-accent`                                       | "Waiting"         |
| `running`    | Lucide `Loader`, turning one spoke at a time: `animation: spin var(--duration-loop) steps(8) infinite`, `rotate` to `1turn` | "Running"         |
| `unread`     | Lucide `MessageSquare`, filled `--color-accent`                                                                             | "Unread"          |
| `background` | Lucide `Clock`                                                                                                              | "Background Work" |
| `age`        | `shortAge(session.created_at, now)` as text, `--text-subheading`, `font-variant-numeric: tabular-nums`                      | its text          |

Each icon is wrapped in `<span role="img" aria-label=…>` with the icon
`aria-hidden`. Icon size comes from an existing token, chosen against the
references in the visual check. The spinner keeps turning under reduced motion,
as the system's activity indicators do; only the shimmer stops.

`SessionRow` takes `now` and passes `emphasis={titleEmphasis(session)}` and
`mark={<Mark session={session} now={now} />}`. `Sidebar` takes `now`.

**Tokens.** `tokens.css` gains `--duration-shimmer: 2.6s` under Motion, and
under a new Masks group
`--mask-fade-end: linear-gradient(to right, #000 calc(100% - var(--space-7)), transparent)`,
commented that a mask reads only alpha, so it has no dark value.

## Check your assumptions

None.

## Test plan

- `src/sidebar.test.ts`, three new tests for the three new rules, which no
  existing test reaches:
  - "marks a row with the first of waiting, running, unread, background, and
    age": `requires_action` with `unread` → `waiting`; `running` with `unread`
    → `running`; `background`, `idle`, and `parked` with `unread` → `unread`;
    `background` → `background`; `idle` and `parked` → `age`; archived
    `requires_action` → `age`, archived `running` with `unread` → `unread`,
    archived `background` → `age`.
  - "bolds pinned, waiting, and unread titles, and shimmers only waiting and
    unread ones": `requires_action`, `idle` with `unread`, and archived
    `parked` with `unread` → `shimmer`; pinned `idle` and pinned `running` with
    `unread` → `bold`; pinned `requires_action` → `shimmer`; `running` with
    `unread`, `background`, `parked`, and archived `requires_action` →
    `undefined`.
  - "writes an age in its largest whole unit", from
    `"1970-01-01T00:00:00.000Z"`: 59 s → `now`; −5 min → `now`; 2 min → `2m`;
    59 min 59 s → `59m`; 4 h 30 min → `4h`; 2 d 23 h → `2d`; 15 d → `2w`;
    364 d → `52w`; 800 d → `2y`.
- `src/store.test.ts`:
  - "applies pins, archives, labels, and parking without losing other fields",
    renamed to include unread: the first batch adds `session/unread` with
    `unread: 7`, which shows in the next two expectations; the last batch adds
    `session/read`, and the final expectation has no `unread`.
  - "keeps the same state and notifies none for a batch that changes nothing":
    the batch adds `session/read` for `s`, which is not unread.
- `tests/sidebar.spec.ts`:
  - Replace the list-item row helpers with one top-level helper, since a row's
    age is now text in its list item:
    ```ts
    // titles are a workspace group's row titles, top to bottom: the buttons in
    // its list other than family chevrons.
    const titles = (page: Page, workspace: string) =>
      page
        .getByRole("region", { name: workspace })
        .getByRole("list")
        .getByRole("button", { name: /^(?!(Show|Hide) Child Sessions$)/ });
    ```
    Every existing `toHaveText` and `toHaveCount` on rows uses it, with the
    same expectations.
  - New describe "marks", both projects. It guards marks and ages, which no
    scene in the file carries. Scene, workspace `basalt` (ago 9000), ages in
    minutes: "Approve the migration" (`requires_action`, unread 4, 50),
    "Running and unread" (`running`, unread 4, 40), "Background and unread"
    (`background`, unread 4, 30), "Background alone" (`background`, 20),
    "Parked" (`parked`, 400), "Idle" (`idle`, 0), "Shelved and unread"
    (`running`, archived, unread 4, 60), "Shelved waiting"
    (`requires_action`, archived, 3000).
    - "shows one trailing mark per row": each title's button has the
      accessible description "Waiting", "Running", "Unread",
      "Background Work", "6h", and "now". Radio "Archived": "Shelved and
      unread" reads "Unread" and "Shelved waiting" reads "2d".
    - "updates ages every minute": `page.clock.install()` before `goto`;
      "Idle" reads "now"; after `page.clock.fastForward("01:00")` it reads
      "1m".
- Bold, shimmer, its phase and reduced motion, the fade, and the spinner are
  how a row looks; the visual check covers them.

## Implementation plan

1. `src/sidebar.ts`: `SessionMark`, `sessionMark`, `TitleEmphasis`,
   `titleEmphasis`, `shortAge`; `src/sidebar.test.ts`.
2. `src/protocol.ts` and `src/store.ts`: `session/unread` and `session/read`;
   `src/store.test.ts`.
3. `src/tokens.css`: `--duration-shimmer`, `--mask-fade-end`.
4. `src/Row.tsx` and `src/Row.module.css`: the title spans, fade, bold,
   shimmer, `alignShimmer`, and the mark slot.
5. `src/clock.ts`: `useMinuteClock`. `src/Sidebar.tsx` and
   `src/Sidebar.module.css`: `Mark`, `SessionRow`'s `now`, `emphasis`, and
   `mark`, `Sidebar`'s `now`. `src/App.tsx`: the clock and `now`.
6. `tests/sidebar.spec.ts`: `titles` and the "marks" describe.
7. `make test-web`.
8. Visual check: `make compare ONLY="parity-sidebar-marks
   parity-sidebar-priority parity-sidebar-archived parity-sidebar-active"`,
   reading every side-by-side for the marks, bold titles, and ages. The capture
   disables animations, so check in the running client at desktop and phone
   widths that a long title fades over its end with no ellipsis while a short
   one does not fade, that waiting and unread titles shimmer in step (every
   shimmer animation's `startTime` is 0), that none shimmers with reduced
   motion emulated, and that the spinner turns. Check the phone layout in
   Safari in the iOS Simulator.
9. `docs/dev/architecture.md`, then `make format-docs`.

## Documentation updates

- `docs/dev/architecture.md`, "Web client":
  - Module table: add `clock.ts`, "The minute clock that row ages read";
    `sidebar.ts` also owns each session row's mark, title emphasis, and age;
    the shared components' row reads "selectable rows that can open and close
    the rows beneath them, with a title that fades when cut short, can be bold
    or shimmer, and a trailing mark".
  - "Sidebar": each memoized session row also takes the minute clock's time;
    the shimmer's start time is set to the document timeline's origin each time
    its animation starts.
