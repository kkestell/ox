# Transcript subscription and session lifecycle fixes

## Goal

Keep streaming updates inside the [milestone 3 transcript](../../docs/dev/web-ui/milestones/3-transcript.md), clear a session deleted by another client, and send each [read mark](../../docs/dev/architecture.md#unread-and-notifications) only once while it is pending. Type the notification dispatch, make dialog dispatch exhaustive, and share the existing class-name join.

## Related code

Paths under `src/` and `tests/` are relative to `cmd/ox/web/`.

- `src/protocol.ts:71–88` maps methods to params, but `src/connection.ts:33–42` delivers every notification as `{ method: string; params: unknown }`. `src/store.ts:65–79,132–195` and `src/notices.ts:31–36` cast those params back.
- `src/App.tsx:41–48,82–90` subscribes to the whole selected load just to choose a detail. `src/Transcript.tsx` owns open reasoning ordinals; the session key, not the projection reference, sets their lifetime.
- `src/calls.ts:75–78,98–116` clears selection on the local destroy reply and remembers only the most recent pending mark. `src/main.tsx:23–28` already wires store and route changes; `select(undefined)` replaces the URL and `routeChanged` unloads the transcript.

## Decisions

- **Disappearance is a transition.** Compare the selected session's membership before and after a listing change, including replacement by `workspace/list` on reconnect. Absence from the first listing is not a deletion: opening a bad URL must still show the `session/get` error. Use the full listing, not the visible sidebar section. Archiving, filtering, or deleting a different session does not clear this route.
- **Keep wire and client types distinct.** Unknown method names can arrive from `oxd` but never enter the client's handled union. The method check is not a new validator for the daemon's payload schemas.

## Check your assumptions

None.

## Implementation plan

1. In `src/protocol.ts`, derive `Notification` as `{ [M in keyof Notifications]: { method: M; params: Notifications[M] } }[keyof Notifications]`. Give the wire envelope a string method and unknown params. Use one boundary type guard for known methods backed by an own-key lookup checked with `satisfies Record<keyof Notifications, true>` so a map change cannot silently leave the guard behind. In `src/connection.ts`, push only known notifications in `takeBatch`; skip unknowns and continue to the next line without changing response ordering. In `src/store.ts` and `src/notices.ts`, narrow on `method` and use the correlated `params` directly, including the transcript update loop and grouped flag cases. Give the notification builders in `src/store.test.ts` the `Notification` return type so their literals do not widen.
2. In `src/App.tsx`, subscribe only to the matching **failed** load for the error detail, not the loaded or refreshing object. For any other selected ID, mount `<Transcript key={id} id={id} />`. In `src/Transcript.tsx`, use `useOx` to select the matching load's existing `transcript` reference when present, otherwise `undefined`; return `null` without a projection, after the hooks. Preserve the open set, stable toggle callback and memoized rows. Initial loading stays blank, a same-ID refresh keeps the transcript mounted, and the old session's data is never shown under a new ID. No new selector objects or copied React state.
3. In `src/store.ts`, pass the state **before** a change to each subscriber from `set`; existing no-argument subscribers need no adaptation. In `src/calls.ts`, implement `listingChanged(previous: State)` using `store.get()` for current state. Return on unchanged listing reference; if the current route's ID was listed before and is no longer listed, call `select(undefined)`. Subscribe it in `src/main.tsx`. The resulting unload does not change the listing or re-enter the deletion rule; a late load reply is already ignored. Remove the selection side effect from `deleteSession` and keep its failure alert. Both clients now clear on the same listing transition.
4. In `src/calls.ts`, replace the single `marking` slot with a set of in-flight `(session_id, through)` keys (e.g. `${session_id}:${through}`, with the numeric position last). Check and insert before sending; on fulfillment or rejection delete only that key. A newer position need not wait for an older one. Keep `readThrough`, attention gating, and retry on the next change rather than on settlement.
5. In `src/App.tsx`, render one local `SessionDialog` component from the current `Dialog` value, keyed by `kind` when present to preserve remounts between different prompts or confirmations. Switch on all six kinds with an explicit non-optional element return type and no catch-all; an unhandled kind must fail type checking. Keep all existing text, validation, action and close callbacks, and native dialog behavior.
6. Move the join from `src/Button.tsx` to `src/classNames.ts` as `classNames(...names: (string | false | undefined)[])`. Use it in both buttons, both conditional joins in `src/Row.tsx`, and the modal in `src/Dialog.tsx`. Preserve class order and omit falsy entries.

## Test plan

- Extend `src/connection.test.ts`'s existing `takeBatch` response-boundary case: interleave an unknown method and assert that only the known notifications appear in order before settlement and the later lines remain queued. Use real notification params in the shared wire fixtures.
- In a new `src/calls.test.ts` (Vitest/jsdom), use the real store, URL and `subscribeRoute(routeChanged)`. No existing unit test reaches selection, load and RPC together. Wire the listing change subscriber, seed a listed, loaded A, and apply `session/destroyed` from outside `deleteSession`. Assert the hash is empty and the load is absent. Exercise the same transition via a replacement listing; deleting B must leave A selected. Keep the existing missing-link and local-delete browser coverage. This checks the sources of the selection and transcript without a second browser or daemon.
- In the same `src/calls.test.ts`, use a focused, visible document and `connected` with a recording RPC whose mark promises can be settled individually. With A and B listed unread at 10, select and load A, B, A, calling `markRead` after each load and withholding replies. Assert the exact outgoing marks are A:10, B:10, not A:10 twice. Advance A to 11 and verify it sends; settle A:10 and check A:11 remains suppressed. Reject A:11 and verify a subsequent `markRead` can send it again. Unsubscribe and settle outstanding calls in teardown. Existing `readThrough` and browser tests do not hold multiple marks pending across selections.
- Use the existing transcript streaming and reconnect interactions to verify that content still advances and an expanded reasoning row stays open. During a tail-only frame, verify with a temporary render probe or React DevTools that `Transcript` updates and `App` and the mounted layout do not; no production counters or timing threshold. Drive the change at desktop and phone widths and capture the result.

## Documentation updates

In `docs/dev/architecture.md`, **Across components**: `App` alone reads the route and layout and selects shell state; `Transcript` reads its selected projection directly; other components take props. In **State**, describe the two subscription boundaries, including why replacing the growing projection does not render the shell. The existing one-mark-per-session-and-position rule stays unchanged.
