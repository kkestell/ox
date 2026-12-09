# Unread and notifications

## Goal

Deliver task 7 of 8 of
[milestone 2](../../docs/dev/web-ui/milestones/2-sidebar.md), its "Unread and
notifications" section, built on tasks 1–6 (through commit 36f0738):

- The selected session is marked read while the page is visible and focused.
- While the page is hidden, an approval or an unread turn posts a notification,
  withdrawn once read. Clicking it opens that session.

Task 3 already applies `session/unread` and `session/read` to the listing, and
the rows show the Unread mark. No scene shows this task, and nothing it adds
renders in the page.

What each platform supports:

| Where the client runs                                                   | Marked read | Notifications                                                                                                                                                                  |
| ----------------------------------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A desktop browser on the Mac running Ox, at `localhost` or `127.0.0.1`  | Yes         | Yes, once the user allows them. A loopback origin is a secure context.                                                                                                         |
| Any browser reaching the relay over the tailnet                         | Yes         | No. The relay serves plain HTTP there, and browsers offer notifications only in a secure context.                                                                              |
| Safari on the iPhone, in a tab                                          | Yes         | No. Safari on iOS defines `Notification` only for a Home Screen web app.                                                                                                       |
| Safari on the iPhone, as a Home Screen app                              | Yes         | No. Beyond the secure context, iOS needs a manifest with a `display` mode, notifications sent from a service worker, and, since iOS suspends a hidden page, Web Push from `oxd`. |

Sources checked in this session: MDN's
[secure contexts](https://developer.mozilla.org/en-US/docs/Web/Security/Secure_Contexts)
and
[Using the Notifications API](https://developer.mozilla.org/en-US/docs/Web/API/Notifications_API/Using_the_Notifications_API),
[browser-compat-data's `Notification`](https://github.com/mdn/browser-compat-data/blob/main/api/Notification.json)
(Safari on iOS 16.4+: undefined outside a Home Screen app, constructor
unsupported; desktop Safari: `tag` has no effect), and WebKit's
[Web Push for Web Apps on iOS](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/).
Playwright's Chromium and WebKit report `isSecureContext` true with
`Notification` defined at both `http://127.0.0.1` and `http://localhost`.

## Related code

- `cmd/ox/web/src/main.tsx`: wires `connect` to `connected`, `store.apply`, and
  `store.setLink`, and `subscribeRoute` to `routeChanged`.
- `cmd/ox/web/src/connection.ts`: applies batches through `onNotifications`;
  on `visibilitychange` to visible it replaces the stream, failing pending calls,
  and the new connection reloads the listing and the selected session.
- `cmd/ox/web/src/scheduler.ts`: a hidden page applies batches after 50 ms, so
  notices post promptly while hidden.
- `cmd/ox/web/src/calls.ts`: the one caller of `oxd`; `loadSelected`,
  `connected`, `routeChanged`, `quiet`.
- `cmd/ox/web/src/store.ts`: `State.load` (`loading`, `loaded`, `failed`),
  `reduce` for `session/unread`, `session/read`, `session/destroyed`, and
  `session/update` `state`; `sessionLabel`, read only by `App`.
- `cmd/ox/web/src/protocol.ts`: `Methods` has no `session/mark_read`;
  `Notifications["session/update"]` has only `state` and `parked`.
- `cmd/ox/web/src/navigation.ts`: `select(id)` replaces the entry; on the phone
  an outside selection jumps to the detail.
- [protocol](../../docs/dev/protocol.md#sessionmark_read): `session/mark_read`
  takes `session_id` and `through` from the client's held `unread`, and
  announces `session/read` before replying. Every harness publishes `state`
  `requires_action` before its `approval` update (`internal/agent/approvals.go`
  `Ask`).
- `scripts/screenshots.py`: the stand-in already answers `session/mark_read`,
  announcing `session/read` when `through` covers the live `unread`; it runs no
  harness, so nothing announces a turn or an approval.
- `cmd/ox/web/tests/oxd.ts`: the `oxd` fixture; `start` reads the stand-in's
  socket path from its `oxd: ` line.
- `cmd/ox/web/tests/connection.spec.ts`: overrides `document.visibilityState`
  with `Object.defineProperty` and dispatches `visibilitychange`, the pattern
  the new stub extends.
- Prior art: the earlier web client's `notify.ts` (`git show
  31e2775:cmd/ox/web/src/notify.ts`) and Ox.app's `Store.notify`, `notifyTurn`,
  `markSeen`, and `settleListing` (`git show
  d27281b^:apple/Sources/OxKit/Store.swift`, lines 1654–1815).

## Decisions

**Attention.** A new `attention.ts` reads one value from the document, its
only source:

```ts
// Attention is how the page stands with the user: visible with its window
// focused, visible behind another window, or hidden.
export type Attention = "focused" | "visible" | "hidden";

export function attention(): Attention {
  if (document.visibilityState !== "visible") return "hidden";
  return document.hasFocus() ? "focused" : "visible";
}

// subscribeAttention calls listener when the page's attention may have
// changed.
export function subscribeAttention(listener: () => void) {
  document.addEventListener("visibilitychange", listener);
  addEventListener("focus", listener);
  addEventListener("blur", listener);
}
```

Marking read takes `"focused"`; notices post on `"hidden"`. Each rule reads
the value in one place, so widening notices to "not focused" changes one
comparison.

**Marking read.** `store.ts` decides the position, as a pure function the unit
tests reach:

```ts
// readThrough is the position to mark the session id read through: its listed
// unread position, while the page is focused and the session's session/get has
// answered, so what the page shows holds that turn.
export function readThrough(state: State, id: string, attention: Attention): number | undefined {
  if (attention !== "focused" || state.load?.id !== id || state.load.status !== "loaded") return undefined;
  return listedSession(state, id)?.unread;
}
```

`listedSession(state, id): ListedSession | undefined` replaces `sessionLabel`;
`App` reads `listedSession(s, id)?.label`.

`calls.ts` sends it:

```ts
// marking is the session/mark_read in flight, so each mark goes out once. A
// refusal or a lost connection leaves the session unread until the next change
// marks it again.
let marking: { session_id: string; through: number } | undefined;

// markRead marks the selected session read through readThrough's position.
export function markRead() {
  const session_id = selectedSession(currentRoute());
  if (session_id === undefined) return;
  const through = readThrough(store.get(), session_id, attention());
  if (through === undefined || (marking?.session_id === session_id && marking.through === through)) return;
  const mark = { session_id, through };
  marking = mark;
  const done = () => {
    if (marking === mark) marking = undefined;
  };
  call("session/mark_read", mark).then(done, done);
}
```

`main.tsx` runs `markRead` on every store change and every attention change.
A selection change always passes through the store (`loading`, then `loaded`),
so it needs no route subscription. `oxd` announces `session/read` before
replying, and a batch applies its notifications before settling the reply, so
`marking` clears only after the row reads read. A failed `session/get` never
marks.

**Notices.** A new `notices.ts`:

```ts
// Notice is a notification outside the page: a session's latest unread turn,
// or the approval it waits on. A session has at most one of each kind, so a
// later notice replaces the earlier one.
export type Notice = {
  readonly kind: "turn" | "approval";
  readonly session_id: string;
  readonly title: string;
  readonly body: string;
};

// Show shows a notice outside the page and returns what withdraws it.
export type Show = (notice: Notice) => () => void;

export function createNotices(show: Show) {
  const shown = new Map<string, { notice: Notice; withdraw: () => void }>();
  ...
  return {
    // received shows the notices batch announces while the page is hidden;
    // state is the state the batch left.
    received(batch: readonly Notification[], state: State, attention: Attention) { ... },
    // changed withdraws each shown notice state no longer calls for.
    changed(state: State) { ... },
  };
}
```

- Private `noticesIn(batch, state)`: a `turn` notice for each `session/unread`,
  and an `approval` notice for each `session/update` of type `approval`, for a
  session `listedSession` finds. The title is the session's label; the body is
  "Turn ended" or "Waiting for approval", as Ox.app's turn notice read. The
  approval's harness request is not read; milestone 4 owns its wording.
- Private `lapsed(notice, state)`: the session is gone, a `turn` notice's
  session has no `unread`, or an `approval` notice's session is not
  `requires_action`. `received` skips a lapsed notice, so a turn read in the
  same batch posts nothing.
- The map key is `${kind}:${session_id}`. `received` withdraws the key's earlier
  notice before showing the new one. Desktop Safari ignores `tag`, so
  replacement is the client's own close, and no `tag` is set.
- Withdrawal derives from the store: `changed` runs on every store change, so
  `session/read`, a state leaving `requires_action`, `session/destroyed`, and a
  reconnect's fresh listing all withdraw through one rule, matching the
  sidebar's Unread and Waiting marks. An approval notice is per session, not
  per request: it stands while the row reads Waiting. A listing posts nothing.
- `browserShow(select)` is the browser's `Show`:

```ts
// browserShow shows notices as the browser's notifications, in a secure
// context that has the Notification API. It asks permission at the user's
// first click or key, since browsers ask only in response to one. A click on a
// notification brings the page forward and selects its session.
export function browserShow(select: (session_id: string) => void): Show {
  if (!isSecureContext || !("Notification" in window)) return () => () => {};
  if (Notification.permission === "default") {
    const ask = () => {
      removeEventListener("pointerdown", ask, true);
      removeEventListener("keydown", ask, true);
      void Notification.requestPermission();
    };
    addEventListener("pointerdown", ask, true);
    addEventListener("keydown", ask, true);
  }
  return (notice) => {
    if (Notification.permission !== "granted") return () => {};
    const notification = new Notification(notice.title, { body: notice.body });
    notification.addEventListener("click", () => {
      focus();
      select(notice.session_id);
      notification.close();
    });
    return () => notification.close();
  };
}
```

**Wiring.** `main.tsx`:

```ts
const notices = createNotices(browserShow(select));
connect({
  onConnect: connected,
  onNotifications(batch) {
    store.apply(batch);
    notices.received(batch, store.get(), attention());
  },
  onLink: store.setLink,
});
subscribeRoute(routeChanged);
store.subscribe(() => {
  notices.changed(store.get());
  markRead();
});
subscribeAttention(markRead);
```

**Protocol types.** `Methods` gains
`"session/mark_read": [{ session_id: string; through: number }, Empty]`.
`Notifications["session/update"]` gains
`| { type: "approval"; request_id: string; request: unknown }`; `reduce` still
ignores it.

**The stand-in.** It runs no harness, so a test plays `oxd`'s side through a
stand-in-only method, `stand-in/notify` with `{ method, params }`: it sends every
connection that notification, and keeps the `unread` a `session/unread` sets
and clears it on `session/read`, so `session/mark_read` and later listings
agree. `tests/oxd.ts` keeps the socket path from `start` and adds
`notify(method, params)` to `Ox`: it connects to the socket with `node:net`,
writes the `stand-in/notify` request, and resolves on the reply with its ID,
skipping the notification lines before it.

## Check your assumptions

1. **The iPhone gets no notifications.**
   - **Plan:** Notifications show only in a desktop browser on the Mac running
     Ox, opened at `localhost` or `127.0.0.1`. Safari on the iPhone, in a tab or
     from the Home Screen, and any browser reaching Ox over the tailnet show
     none; the selected session is still marked read on every one. Browsers
     allow notifications only on a secure origin, and the relay serves plain
     HTTP over the tailnet; iOS also suspends a hidden page within seconds, so
     only a push sent by `oxd` could reach a backgrounded iPhone.
   - **Alternative:** iPhone notifications as a project of their own: HTTPS on
     the tailnet, a web app manifest and service worker, and Web Push sent by
     `oxd` through Apple's push service, with its keys and stored
     subscriptions, a dependency on that service, and Home Screen installs
     only.
   - **Recommendation:** keep the plan, and file an `enhancement` issue for
     iPhone Web Push.
   - **Answered:** as planned. Notifications show only in a desktop browser at
     `localhost` or `127.0.0.1`, and every platform marks the selected session
     read.
2. **A desktop notification posts only while Ox is hidden.**
   - **Plan:** As the milestone says, a notification posts only while the page
     is hidden: another tab in front, the window minimized, or the browser
     reporting it hidden. With Ox visible but in the background, such as on a
     second display while the user works in another app, nothing posts; the row
     shows Waiting or Unread, and the session is marked read once the user
     clicks back into Ox.
   - **Alternative:** Post whenever Ox is not the focused window, as Ox.app did.
     The user hears about an approval while working in another app with Ox on
     screen, at the cost of a notification for something Ox already shows
     beside them.
   - **Recommendation:** the alternative, to match Ox.app; it changes one
     comparison in `notices.ts`.
   - **Answered:** as planned. A notification posts only while the page is
     hidden.
3. **The browser asks to allow notifications at the first click or key in
   Ox.**
   - **Plan:** The first click or key press anywhere in Ox, on a browser that
     can show notifications, brings up the browser's permission prompt once;
     the browser remembers the answer. Browsers show the prompt only in
     response to a click or key.
   - **Alternative:** A control such as "Turn On Notifications", in the sidebar
     now or in Settings in milestone 6. No prompt arrives unasked, but
     notifications stay off until the user finds the control, and it adds a
     control the milestone does not list.
   - **Recommendation:** keep the plan.
   - **Answered:** as planned. The first click or key press asks for permission
     once.

## Test plan

- `cmd/ox/web/src/store.test.ts`, new test "readThrough is the selected
  session's unread position once its load answers and the page is focused". No
  existing test reaches the new function. With a listed session `s` at
  `unread: 7` and `loaded("s")`: `readThrough(state, "s", "focused")` is 7; it
  is `undefined` for `"visible"`, for `"hidden"`, while `loading`, after
  `failed`, for another ID, and once `session/read` clears `unread`.
- `cmd/ox/web/src/notices.test.ts` (new): `createNotices` with a `show` that
  records each notice shown and each withdrawn, over states built with
  `createStore`, `setListing`, and `apply`. A new module, so no existing test
  reaches it:
  - A hidden batch with `session/unread` for `s` and an `approval` update for
    `t` shows a `turn` notice titled with `s`'s label, body "Turn ended", and an
    `approval` notice titled with `t`'s label, body "Waiting for approval". The
    same batch with `"visible"` or `"focused"` shows nothing.
  - A second `session/unread` for `s` withdraws the first notice and shows the
    second.
  - A `session/unread` for a session the listing does not hold, or one followed
    by its `session/read` in the same batch, shows nothing.
  - `changed` withdraws the `turn` notice after `session/read`, keeping the
    `approval` notice; withdraws the `approval` notice after a `state` update to
    `running`; withdraws both after `session/destroyed`; and withdraws a `turn`
    notice when `setListing` gives a listing where its session has no `unread`.
- `cmd/ox/web/tests/unread.spec.ts` (new). No existing test controls the page's
  visibility and focus or observes notifications, and each test needs the
  stand-in to announce turns and approvals. Its `stub(page, { visible, focused,
  permission })` init script, after `connection.spec.ts`'s pattern, overrides
  `document.visibilityState` and `document.hasFocus`, and replaces
  `Notification` with an `EventTarget` subclass that records each notification's
  title, body, and whether it was closed, and counts `requestPermission` calls,
  granting. A page function changes visibility and focus, dispatching
  `visibilitychange` and the window's `focus` or `blur`. Both projects run
  each test.
  - "marks the selected session read while the page is visible and focused":
    scene with "Unread one" (`unread: 4`) and "Unread two" (`unread: 6`). Start
    hidden and unfocused at `#<one>`; make the page visible, then focused. The
    `recorded` `session/mark_read` params equal `[{ session_id: <one>, through:
    4 }]`, "Unread one" no longer has the description "Unread", and "Unread
    two" still has it. Selecting "Unread two" (after Back on the phone) adds `{
    session_id: <two>, through: 6 }`.
  - "an unread turn while the page is hidden posts a notification, withdrawn
    once read, and a click opens its session": scene with "Fix the parser" and
    "Tidy the docs", none unread. Start visible and focused at `/` with
    permission `default`. Clicking the Active radio asks once; a key press
    after it asks no more. Hide and unfocus the page. `oxd.notify` of
    `session/unread` for the parser at 3 shows one open notification, "Fix the
    parser" / "Turn ended"; again at 5 closes the first and leaves one open; at
    2 for the docs opens a second. Clicking the parser's open notification
    closes it and the URL ends `#<parser>`. Making the page visible and focused
    sends `session/mark_read` `{ session_id: <parser>, through: 5 }`.
    `oxd.notify` of `session/read` for the docs closes its notification. Then,
    visible and focused, `session/unread` for the parser at 6 sends
    `session/mark_read` through 6 and opens no notification.
  - "an approval while the page is hidden posts a notification, withdrawn once
    the session no longer waits": start hidden with permission `granted` at
    `/`, and wait for the row "Fix the parser". `oxd.notify` of a `state`
    update to `requires_action` and an `approval` update opens "Fix the parser"
    / "Waiting for approval"; `approval_answered` and a `state` update to
    `running` close it. The page stays hidden throughout, so no reconnect
    reloads the stand-in's declared state.
- Each test above fails on the code before the change.
- By hand, at a relay on `127.0.0.1`, serving a scene with
  `scripts/screenshots.py serve`: in Chrome and in Safari on the Mac, the first
  click prompts to allow notifications; with Ox in a background tab, a
  `stand-in/notify` request for `session/unread`, written to the stand-in's
  socket with `nc -U`, shows a system notification titled with the session;
  clicking it brings Ox forward with that session selected, and the
  notification goes. In Safari in the iOS Simulator, opening an unread session
  clears its Unread mark, which confirms iOS reports the page focused.

## Implementation plan

1. `scripts/screenshots.py`: the `stand-in/notify` case in `answer`.
2. `cmd/ox/web/tests/oxd.ts`: keep the socket path; add `notify` to `Ox` and
   the fixture.
3. `cmd/ox/web/src/protocol.ts`: `session/mark_read` in `Methods`; the
   `approval` variant of `session/update`.
4. `cmd/ox/web/src/attention.ts` (new): `Attention`, `attention`,
   `subscribeAttention`.
5. `cmd/ox/web/src/store.ts`: `listedSession` in place of `sessionLabel`;
   `readThrough`.
6. `cmd/ox/web/src/App.tsx`: the title reads `listedSession(s, id)?.label`.
7. `cmd/ox/web/src/calls.ts`: `marking` and `markRead`.
8. `cmd/ox/web/src/notices.ts` (new): `Notice`, `Show`, `noticesIn`,
   `lapsed`, `createNotices`, `browserShow`.
9. `cmd/ox/web/src/main.tsx`: the wiring above.
10. `cmd/ox/web/src/store.test.ts`, `cmd/ox/web/src/notices.test.ts` (new),
    `cmd/ox/web/tests/unread.spec.ts` (new).
11. The documentation updates below; `make format-docs`.

## Documentation updates

- `docs/dev/architecture.md`, Web client:
  - Module table: rows for `attention.ts` ("Whether the page is visible with its
    window focused, visible behind another window, or hidden") and `notices.ts`
    ("Which notices a batch posts while the page is hidden, when each is
    withdrawn, and showing them as the browser's notifications"); the
    `calls.ts` row adds "marking the selected session read".
  - Owner table: `notices.ts` owns the notices shown and not yet withdrawn,
    posted from each batch and withdrawn on each store change.
  - A new "Unread and notifications" subsection after Navigation: the marking
    rule, the notice rules, and that notifications show in a desktop browser on
    the Mac running Ox at a loopback address, since browsers offer them only in
    a secure context and Safari on the iPhone only to a Home Screen app with a
    service worker.
- `docs/dev/documentation.md`: the stand-in also answers `stand-in/notify`,
  which tests use to send every connection a notification as `oxd` would.
