# Web client tools, store, and connected shell

## Goal

Deliver the Tools section of
[milestone 1](../../docs/dev/web-ui/milestones/1-foundation.md), except the lint
rule: a React client in `cmd/ox/web` built with Vite; Vitest unit tests;
Playwright tests headless against a stand-in `oxd` through the `ox` relay,
desktop in Chromium and phone in WebKit, in parallel; `make test-web` running
both; `make build-web` rebuilding when any client file changes, deletions
included; and `make compare ONLY=parity-empty PLATFORM=desktop` exiting zero.
The client connects to `oxd` through the relay, loads the listing and catalog
into its store, and renders a minimal shell. The store and line batching it
builds on are the client's lasting state and rendering design, recorded in
`docs/dev/architecture.md`.

## Related code

- `cmd/ox/web/` — `package.json` (Vite 8, Biome, Playwright 1.65, TypeScript
  7), `biome.json` (already ignores `test-results` and `playwright-report`),
  `index.html` (empty body), `tsconfig.json` (includes only `src`). No source.
- `Makefile` — `WEB_SOURCES` lists the client's tracked and untracked files
  through `git ls-files`, filtered by `wildcard`; `$(WEB_DIST)` depends on them,
  so a removed file never triggers a rebuild. `lint-web` runs `npm run lint`.
- `cmd/ox/main.go` — the relay: `GET /events` sends a `connection` event with
  the page's ID, then each `oxd` line as `data:`; `POST /rpc?connection=`
  writes one request, `503` when the connection is gone.
- `scripts/screenshots.py serve <name or path.json>` — serves a scene as a
  stand-in `oxd`, printing `oxd: <socket>`; `load_scene` resolves `base`
  relative to the scene file, so an absolute `base` works from any folder.
  `workspaces` replaces rather than merges.
- `scripts/compare.py`, `scripts/webshot.mjs` — `capture_web` waits for
  `workspace/list` and `harness/list` after load and stops with `NoClient` when
  the page sent nothing; desktop is Chromium 1440×900 at 2×, phone WebKit
  402×778 at 3×, mobile and touch.
- `web-modules` tag, `cmd/ox/web/src/connection.ts` and `scheduler.ts` — the
  earlier client's stream, pending calls, per-frame batches that end at a
  response, and frame-or-timer scheduler. Adapted below; `@ungap/raw-json`,
  resume handling, and the `closed` state are left to later tasks.
- `docs/dev/protocol.md` — `workspace/list`, `harness/list`,
  `workspace/created`, `workspace/removed`.

## Decisions

**State.** One store module owns everything components show, as an immutable
`State` replaced on each change, with unchanged parts kept by reference.
Components read it through `useOx(select)`, built on React's
`useSyncExternalStore`; `select` returns a value held in the state, never a new
object, so a component re-renders only when what it reads changes. No state
library and no React context for state: context re-renders every consumer, and
`useSyncExternalStore` with selectors is the whole of what a library would add.
The store is a module singleton; its logic is `createStore()`, which unit tests
call for a fresh store.

**Streaming bursts.** The connection queues `oxd`'s lines and applies them once
per animation frame while the page is visible and after 50 ms while it is
hidden, as one `store.apply(batch)` that notifies subscribers once. A batch ends
at a response, and the lines after it wait for a task of their own, so the
response's callbacks see every update `oxd` sent before it and none after, which
the snapshot rules of `workspace/list` and `session/get` need. Measured in a
scratch React 19 app (1,000 sidebar rows reading the store through selectors, a
transcript of the streaming session), production build, headless on this Mac:

| Lines/s to the selected session, 5 s | Renders, per line | Renders, per frame | Main-thread task time, per line | per frame |
| ------------------------------------ | ----------------- | ------------------ | ------------------------------- | --------- |
| 200 (Chromium)                       | 1,000             | 301                | 1.48 s                          | 1.04 s    |
| 1,000 (Chromium)                     | 5,000             | 301                | 1.84 s                          | 0.85 s    |

Per-line applies held 60 fps on this Mac, but spent twice the main thread at a
fast stream; on the iPhone that margin is the difference. WebKit showed the same
render counts. Sidebar rows never re-rendered for transcript text in either
mode, which confirms the selector rule.

**Long lists.** Measured in the same app: 300, 1,000, and 3,000 simple
memoized rows mount in 33, 33, and ~60 ms (two-frame floor 33 ms), Chromium and
WebKit alike. The sidebar and file tree render every row. The transcript lays
out a window of its newest rows that grows upward as the reader nears its top,
correcting the scroll offset so rows in view stay put, since its rows are
Markdown and highlighted code far heavier than the measured ones; milestone 3
settles the step and profiles it. Nothing is built for long lists now.

**Store contents now.** `State` holds `listing` (the `workspace/list`
workspaces) and `catalog` (the `harness/list` reply), each absent until its
reply arrives. `apply` handles `workspace/created` and `workspace/removed` on a
loaded listing; before the listing arrives it ignores them, because the reply
that follows reflects them. Other notifications leave the state as it is.

**Connection now.** On each `connection` event the client asks for
`workspace/list` and `harness/list` and puts the replies in the store. When the
event stream errors, pending calls fail with `Disconnected` and unapplied lines
are dropped; `EventSource` reopens on its own and the next `connection` event
asks again. A call that fails with `Disconnected` is dropped quietly; any other
failure is thrown, so it surfaces as a page error. Reconnecting indicator,
reload offer, refused streams, and iOS resume belong to the Connection task.

**Shell.** `App` renders `<main>` holding the heading "Ox", with
`aria-busy` true until the listing has loaded. That is the shell's first store
reader and what the Playwright test perceives.

**Build inputs.** `.state/web-files` holds the list of client files. A rule
that always runs rewrites it only when the list changes, and `$(WEB_DIST)`
depends on it, so adding, removing, or renaming a file rebuilds as editing one
does. `test-results/` and `playwright-report/` under `cmd/ox/web` are
gitignored, so a test run never makes the build stale.

**Playwright harness.** `globalSetup` runs `make build-web` and builds `ox` into
a temporary folder, passing its path to workers in `OX_RELAY`, so
`npx playwright test` alone tests the current client. A test-scoped `oxd`
fixture takes the test's `scene` option (a scene object, default `{}`), writes
it to the test's output folder with `base` set to the absolute
`docs/screenshots/_base.json`, starts `scripts/screenshots.py serve` on it,
starts `ox -socket <socket> -config <socket folder>/config.json -web-address
127.0.0.1:0`, and overrides `baseURL` with the address `ox` prints. Teardown
stops both. Projects: `desktop`, Chromium 1440×900; `phone`, WebKit 402×778,
scale 3, mobile and touch, matching `make compare`. `fullyParallel`, no
retries, trace kept on failure. Vitest includes only `src/**/*.test.ts` so it
never runs Playwright specs.

## Check your assumptions

None.

## Test plan

No tests exist for the client; each new test fails today because there is no
client.

- `src/store.test.ts` (new, node): `workspace/created` appends the workspace,
  with no sessions, to a loaded listing; `workspace/removed` drops it; either
  before the listing loads leaves `listing` absent; a batch of several changes
  notifies a subscriber once; a batch that changes nothing (such as a
  `session/update`) notifies none and keeps the same `State`; setting the
  catalog keeps the listing's reference. Guards the batch and selector rules
  that keep re-renders to what changed.
- `src/connection.test.ts` (new, node): `takeBatch` on notification,
  notification, response, notification returns the two notifications and the
  response and leaves the last line queued; on notifications alone it takes
  them all; a response to no pending call is skipped. Guards the ordering
  `workspace/list` and `session/get` rely on.
- `src/scheduler.test.ts` (new, `// @vitest-environment jsdom`, Vitest fake
  timers, which fake `requestAnimationFrame`): several `schedule` calls while
  visible run once, on the next frame; while hidden, once after 50 ms; a run
  scheduled for a frame moves to the timer when the page hides; `soon` replaces
  a scheduled run with one in a task of its own; `cancel` drops it. Guards
  application of bursts in visible and hidden pages.
- `tests/shell.spec.ts` (new, both projects): with `scene: { workspaces: [] }`,
  opening `/` sends `workspace/list` and `harness/list` to `/rpc` (watched with
  `page.waitForRequest` on the POST body's `method`), and `main` reaches
  `aria-busy="false"`. Guards the client connecting through the relay and
  loading what the shell reads.
- Build inputs, checked by hand in the work log: `make build-web` twice
  rebuilds once; touching, adding, and deleting a file under `cmd/ox/web/src`
  each rebuild.
- `make compare ONLY=parity-empty PLATFORM=desktop` exits zero and its
  side-by-sides are read.

## Implementation plan

1. Dependencies in `cmd/ox/web`: add `react`, `react-dom`, and dev
   dependencies `@types/react`, `@types/react-dom`, `@vitejs/plugin-react`,
   `vitest`, `jsdom`, current releases compatible with Vite 8, through
   `npm install` so `package-lock.json` follows.
2. `package.json` scripts: `build` `vite build`; `lint` `biome check . && tsc`;
   `test` `vitest run && playwright install --only-shell chromium webkit &&
   playwright test`.
3. `vite.config.ts`: the React plugin, and `test.include: ["src/**/*.test.ts"]`.
   `tsconfig.json`: `"jsx": "react-jsx"`, `"types": ["vite/client", "node"]`,
   include `src`, `tests`, and the root `*.ts` configs.
4. `index.html`: `<div id="root">` and `<script type="module"
   src="/src/main.tsx">`.
5. `src/protocol.ts`: `Workspace` (`workspace_id`, `path`, `created_at`,
   `sessions`), `ListedSession` and `Child` as the protocol lists them,
   `Catalog` (`harness/list`'s result), `Methods` with `workspace/list` and
   `harness/list`, and `Notification` with `workspace/created`,
   `workspace/removed`, and a `{ method: string; params: unknown }` member for
   the rest. Later tasks add what they use.
6. `src/scheduler.ts`: `createScheduler(run)` with `schedule`, `soon`,
   `visibilityChanged`, `cancel`, as in the Decisions.
7. `src/connection.ts`: `RpcError`, `Disconnected`, `Rpc`, exported pure
   `takeBatch(lines, pending)`, and `connect({ onConnect, onNotifications })`:
   `EventSource("/events")`, `connection` event → `onConnect(rpc)`, `rpc`
   posting to `/rpc?connection=<id>` and failing with `Disconnected` on `503`
   or a failed fetch, lines queued and applied through the scheduler with
   `takeBatch`, error → fail pending and drop queued lines, and a
   `visibilitychange` listener calling `visibilityChanged`.
8. `src/store.ts`: `State`, `createStore()` (`get`, `subscribe`,
   `apply(notifications)`, `setListing`, `setCatalog`, notifying only when the
   state changed), the singleton `store`, and `useOx(select)`.
9. `src/App.tsx` and `src/main.tsx`: `main.tsx` connects, on each connection
   requests the listing and catalog into `store`, dropping `Disconnected`, and
   renders `App`, which reads `useOx((s) => s.listing !== undefined)`.
10. `playwright.config.ts`, `tests/global-setup.ts`, `tests/oxd.ts` (the
    extended `test` with the `scene` option and `oxd` fixture), and the unit
    and Playwright tests above.
11. `Makefile`: `.state/web-files` rule and `$(WEB_DIST)` prerequisite;
    `test-web: lint-web` running `npm --prefix $(WEB) test`, added to
    `.PHONY`. `.gitignore`: `/cmd/ox/web/test-results/`,
    `/cmd/ox/web/playwright-report/`.
12. Run `make test-web`, `make test-go`, the build-input checks, and the
    compare run.

## Documentation updates

- `docs/dev/architecture.md`: a "Web client" section after "Web relay" with the
  State, Streaming bursts, and Long lists decisions, stated declaratively with
  their one-line reasons, without the measurement tables.
- `docs/dev/documentation.md`: one paragraph: the client's Playwright tests in
  `cmd/ox/web/tests` serve a scene of their own, written onto `_base.json`,
  through the stand-in `oxd` and `ox`, as `make compare` does.
- `README.md`: `make test-web  # run the web client's lint, unit, and Playwright
  tests`.
