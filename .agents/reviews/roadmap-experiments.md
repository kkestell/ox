# Roadmap experiments on macOS 27.2

Run on the author's Mac (APFS, `~/Applications`) during the first, interrupted pressure test.

## launchd job stop and holder survival

A user launch agent (plain plist, `KeepAlive`, `RunAtLoad`) started three `/bin/sleep 900` children:
`a` called `setsid`, `b` stayed in the job's process group, `c` called `setpgid(0, 0)`.

| Action | a (setsid) | b (job's group) | c (setpgid) |
| --- | --- | --- | --- |
| `launchctl kickstart -k` (job got SIGTERM, relaunched) | alive | dead | alive |
| `launchctl kill SIGKILL` (crash, relaunched by KeepAlive) | alive | — | alive |
| `launchctl bootout` | alive | — | alive |

Survivors were reparented to launchd (PPID 1). The job reported `exit timeout = 5`, `minimum runtime = 10`,
a resource coalition and a jetsam coalition. Not tested: an SMAppService-registered agent.

## kickstart of an unregistered service

`launchctl kickstart -k gui/$UID/<label>` for a label that is not loaded fails with exit code 113
("Could not find service").

## Bundle swap

`renamex_np(new, cur, RENAME_SWAP)` on two ad hoc signed `.app` directories in `~/Applications` returned 0
and swapped them. A process started from `cur.app/Contents/MacOS/spin` kept running after the swap and
after the swapped-out bundle was deleted. `_NSGetExecutablePath` in that process still returned
`cur.app/Contents/MacOS/spin`, the path that now holds the new build. With no target, the swap fails
with `ENOENT`.
