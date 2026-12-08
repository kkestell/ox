# Web client tools, store, and connected shell

## Plan

`.agents/plans/2026-12-08-001-web-client-tools.md`

## Summary

The React client builds with Vite, connects to `oxd` through the relay, loads
the listing and catalog into the store, and renders the shell. `make test-web`
runs Biome and `tsc`, Vitest, and Playwright in both projects; `make build-web`
rebuilds on any added, removed, renamed, or edited client file; and
`make compare ONLY=parity-empty PLATFORM=desktop` exits zero. The plan's goal is
met.

## Departures from the plan

- `Notification` is `{ method: string; params: unknown }`, and the handled
  methods' params live in a `Notifications` map. A union with a
  `method: string` member does not narrow on `method`, so the plan's union would
  have typed every handled notification's params as `unknown` anyway.
- The `README.md` and `Makefile` descriptions of `lint-web` now mention
  TypeScript, since `lint` runs `tsc`.

## Decisions

- A non-`503` HTTP failure of `/rpc` fails the call with a plain `Error`, which
  surfaces as a page error, as any non-`Disconnected` failure does.
- `workspace/removed` for an unknown workspace keeps the same state, so it
  notifies no one.
- The `desktop` Playwright project uses scale 2, matching `make compare`.

## Checks run

- `make test-web` — Biome and `tsc` clean; 14 Vitest tests pass; both
  Playwright projects pass.
- `make test-go` — passes.
- `make compare ONLY=parity-empty PLATFORM=desktop` — exits 0. The side-by-side
  shows the bare "Ox" heading against the reference, as expected before the
  design system and layout tasks.
- Mutation check: with `main.tsx` not requesting `workspace/list`, the
  Playwright test fails at `waitForRequest`.

## Manual verification

1. Build inputs. `/usr/bin/make` is GNU Make 3.81, which compares whole
   seconds, so each step first ages the build outputs and sources by three
   seconds to stand in for the time between edits.

   ```sh
   S=cmd/ox/web/src
   age(){ touch -A -000003 cmd/ox/web/dist/index.html .state/web-files $S/*; }
   r(){ if make build-web 2>&1 | grep "vite build" >/dev/null; then echo rebuilt; else echo up-to-date; fi; }
   make build-web; age; r                       # up-to-date
   age; touch $S/App.tsx; r                     # rebuilt
   age; r                                       # up-to-date
   echo "export {};" > $S/scratch.ts; age; r    # rebuilt (aged file, so web-files alone triggers it)
   age; r                                       # up-to-date
   rm $S/scratch.ts; r                          # rebuilt
   age; r                                       # up-to-date
   ```

   Observed the results in the comments; renaming a file also rebuilt.

## Follow-up work

- An edit within the same second as the last build goes unnoticed under Make
  3.81's one-second timestamps.
