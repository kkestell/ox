# Planned handoff

[Milestone 2, Task 3](../../docs/roadmap-2.md#3-planned-handoff) at `e884f14`. Transfer ownership, not the agent. Keep the old daemon serving if preparation fails or the installer disconnects.

| Files | Change |
| --- | --- |
| `crates/ur-protocol/src/{message,lib}.rs`, `crates/ur/src/install.rs` | Add a versioned Prepare request covering the live holder and adapter format. Stage the copy first, require acceptance before exchanging bundles with a running daemon, and keep the connection through registration. Test refusal against a temporary bundle and socket. |
| `crates/urd/src/server.rs`, `crates/urd/src/conversation/run.rs` | Exclude mutating requests during preparation without serializing ordinary commands. Ask each session loop to pause between batches. Refuse if a command, startup, interrupt, shutdown, write or prompt reply is pending. Save all paused sessions together before replying. On disconnect discard the handoff before releasing loops and commands. |
| `crates/urd/src/conversation/{pi,session,store}.rs`, `crates/urd/src/conversation.rs` | Persist only live state, open items and the last complete stdout boundary, not the partial line or a second history. Restore item positions, work numbering and Pi bookkeeping. Consume the handoff once under the daemon lock; retain unprepared crash recovery. |
| `crates/urd/src/{holders,conversation/run}.rs` | Route restored sessions to the existing loop with a follower at the saved offset, no startup command or replay, and a writer that need not connect to a dead child. Keep one reader per holder and the separate counter and abandoned-agent paths. |
| `crates/urd/tests/sessions.rs`, `crates/urd/tests/fixtures/pi/pi` | Use controlled pauses in private roots. Check refused and abandoned installs, streamed text and running tools, a split record across segments, output and exit while offline, same holder and child, exact items and prompt log, follow-up and one-shot recovery. |

Run `make lint`, `make test` (including the replacement ticker watch), `make test-pi`, `make test-skip-adoption` and `make test-load`. Inspect the full diff and check process cleanup. No installed daemon, signing, launchd, actual install or UI changes.
