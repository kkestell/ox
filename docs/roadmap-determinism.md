# Deterministic execution

Between [Milestone 2](roadmap-2.md) tasks 5 and 6, rewrite how Ur runs and
how we test it. Every behavioral decision must be testable without running
Ur. Keep the product, wire protocols, holder layout, database, handoff format
and compatibility unchanged. Keep working pure code. Leave the
remaining Milestone 2 changes, including unknown tool outcomes, for their tasks.

## Decisions

The production owner of a decision takes events as values, updates its state
and returns actions as values. It has no clock, files, sockets, processes,
threads, database connection, GUI or runtime. The I/O code translates observed
facts into events and carries out actions, returning results as events. It
doesn't decide what happens next. Test the owner, not a second implementation,
a mock runtime or a script that tries to win a race.

Wire the decisions into production and replace their live behavior tests in
that commit. Maintain coverage of required behavior across tasks as owners
change. In the work log state where each required behavior is checked.

## Workflow

For this milestone only, run the three tasks in order without `/ox-task`.
Give each task one `/ox-plan` and one `/ox-work`, each in its own child
session. Match the early Ur plans in detail: specify types and signatures,
state ownership, event and action order, production wiring, failure paths,
implementation order and exact test assertions. The coordinator verifies the
staged change against the plan and work log, runs the required checks and
commits the task, marking it done here, before starting the next. Keep the
[project checks, permissions and verification rules](../AGENTS.md#checks).

Defer all code review until all three implementations are committed. Run one
review phase across the whole milestone with four fresh `/ox-review` sessions:
two `claude` / `claude-opus-5-5` and two `pi` / `openai/gpt-6.3-astra`, all
at high effort. The coordinator assigns scopes covering all three tasks and
their interactions, and lets only one reviewer edit the checkout at a time.

## Tasks

Test each gate directly against state and ordered actions.

### 1. Holder and ticker (`ur-hold`)

**State:** Done.

- **Child lifetime (`serve`).** Stop requests TERM once, then
   KILL only on expiry while unreaped. An input failure checks for exit before
   stopping. Deliver exit and each pipe EOF in either order; hold a pipe open.
   Save the stderr tail then publish one exit with the final stdout offset
   after drain or grace expiry, before lock release.
- **Holder traffic (`serve`, `ur-ticker`).** Partial writes and a full
   buffer preserve writer order without blocking output or Stop. A disconnect
   doesn't close child stdin. Split control lines, stall a watcher and rotate
   segments. Check complete offset lines, exact bytes and stderr exclusion.
   Flag input failure only if it caused the stop. No tick follows the exit echo.
- **Publication and following (`start`, `list`, `holder`, `layout`, `follow`).**
   Register before launch, publish only when usable, resolve a late
   rename once and clean abandoned starts. Reject old formats without deletion.
   Follow across rotation from retained offsets; request no segment read while
   caught up. With neither first notification nor EOF, lock release still
   leads to a final read. Distinguish exit, loss and corrupt metadata.

### 2. Protocol and daemon (`ur-protocol`, `urd`)

- **Wire and handshake (`ur-protocol`).** Drive framing with bytes,
   including split and adjacent lines, malformed input and the 1 MiB limit
   including LF. Distinguish refusal, EOF and silence; a welcome ends the
   handshake timeout without losing buffered replies. Keep path resolution
   testable from supplied environment values.
- **Daemon lifetime and clients (`urd/main`, `lock`, `server`).** A
   lock waiter takes over or times out, never serves before ownership and
   replaces a stale socket. Check shutdown on each signal, version refusal,
   registration and removal including a failed welcome. A malformed request
   or blocked write affects only its connection. Check reply IDs.
- **Adoption (`urd/holders`).** Route each holder once, including late
   publication. Reserve restored holders for sessions, stop unprepared agents
   and drain only counters from the first retained byte. Retire consumed
   segments but keep the latest. Check watch snapshots and updates through
   offline exit, rotation and loss. A failed drain leaves a live counter
   stoppable and its directory intact. Run `make test-skip-adoption`.
- **Session execution (`urd/conversation/run`, `session`, `pi`).** Drive
   launch, commands, recorded Pi output, write results and exit as events.
   Two Sends start one turn; stale Interrupt can't reach the next. Assert the
   order of saves, publications, writes, replies and segment retirement through
   complete records only. End drains through exit. A blocked or failed session
   doesn't stall another. No failed command is resent.
- **History and handoff (`conversation/store`, `run`, `server`).**
   Block commands during preparation. Refuse pending writes, unready sessions
   and incompatible live handoffs, not streaming answers or running tools.
   Accept only after commit. On abandonment discard before resuming. Restore
   once before drains, from the saved boundary through a split record, offline
   output and exit. Check answer and tool continuity without duplication. Drop
   memory without preparation: keep committed history and never replay input.
   Check incompatible schema refusal without mutation.
- **Delivery (`urd/server/watch`, session subscriptions).** Subscribe
   before and after an update. Summaries and items cross the snapshot boundary
   once, in order. Replace a watch mid-delivery. Split large escaped items and
   appends within the encoded line limit. A full queue disconnects the slow
   reader without blocking commands, other readers or preparation.

### 3. Client, window, service and installation (`ur`)

- **Client connection (`client`, `transport`).** Drive connect, retry,
   disconnect and shutdown, including a silent peer, blocked writer and full
   reply queue. Reassemble only matching item fragments. Losing a pending
   reply reports an unknown outcome; reconnect requests fresh streams,
   never another copy of a command.
- **Window synchronization (`client/watch`, `conversation`, `window`).**
   Without GPUI, deliver a start reply and summary in either order,
   switch during a snapshot and reconnect mid-answer. Check selection,
   transcript, composer, available actions, focus and scroll decisions.
   Stale replies can't change the new selection. Reopening and reconnecting
   yield the same items. Keep native interaction and rendering checks.
- **Installation (`install`, `service`, client shutdown).** First install
   needs no handoff. A refusal or busy offline lock prevents exchange;
   acceptance keeps the connection through replacement. Check approval and
   timeout paths. Verify the new daemon build before relaunching the client.
   Run `make test-upgrade` and `make test-skip-setsid` under the
   [signed check rules](../AGENTS.md#checks).

## Milestone gate

Review the workspace for decisions left in I/O code and for behavioral tests
that still need a running stack. Neither remains. Keep narrow boundary checks
for facts such as signal delivery, descriptor inheritance, lock release,
socket shutdown, rename and SQLite transactions. Keep the named Pi, native
window, adoption, signed install and cross-build checks for what only those
environments prove. One run of each required check must suffice. No load or
repetition gate. The coordinator verifies the review fixes, runs all required
checks on the final result and commits the fixes before marking the milestone
done in the Milestone 2 table and resuming at task 6.
