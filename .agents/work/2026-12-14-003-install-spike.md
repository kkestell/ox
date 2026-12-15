# Install spike — work log

[Plan](../plans/2026-12-14-003-install-spike.md) · macOS 27.2.1, arm64 · 2026-12-14

**Automated gate passed. Manual gate pending.** `~/Applications/Ur.app` is installed and the agent is registered. The author authorized running the gate unattended with notification and prompt monitoring. No dialog was approved. The temporary captures were deleted.

## Implementation and checks

- `ur-protocol` owns the state and socket paths and the stub handshake. Malformed replies return `InvalidData`; the reader bounds the reply size and sets a socket read timeout.
- `urd` takes the daemon lock, starts both `ur-hold` stand-ins, publishes its listener by rename, and reports its build and PID. Only the control stays in the daemon's process group.
- `ur` places a copy by rename or atomic exchange, registers from the installed bundle, waits for the matching daemon, restarts the client, and only then removes the old bundle. `service.rs` contains the `SMAppService` calls.
- `make bundle` passes one subsecond UTC build identifier to all three binaries, signs both helpers before the bundle, and verifies the result. `make install`, `make uninstall`, and the opt-in `make test-spike` use the real installation.
- `make lint` and `make test` passed. The two bundle placement tests and malformed handshake test passed; the live gate was ignored as intended. Under a temporary home, a second `urd` waited for the first, took over its socket after exit, and a contender that timed out after ten seconds logged the expected error.
- `plutil -lint` passed for both plists. Two `make bundle SIGN_IDENTITY=-` runs produced distinct IDs, matching across the three binaries in each run. Both passed deep, strict signature verification, as did the final Apple Development installation.

## Live gate

The first attempt exposed a test error. `ps -o comm=` reported `Contents/MacOS/urd`, the relative `BundleProgram`, for PID 42710. `/usr/sbin/lsof -a -p 42710 -d txt -Fn` showed the mapped executable at `/Users/kyle/Applications/Ur.app/Contents/MacOS/urd`. The test now matches the full mapped path in addition to checking the launchd PID. The first attempt was uninstalled before rerunning from a clean state.

`make test-spike` passed in 16.95 s. Each handshake matched launchd and the installed executable.

| Step | Build | `urd` PID | Detached PID | Control PID |
| --- | --- | ---: | ---: | ---: |
| Clean install | `9299b4415556-dirty-20261215T041602.594320000Z` | 43336 | 43338 | 43339 |
| Upgrade 1 | `9299b4415556-dirty-20261215T041604.401997000Z` | 43559 | 43338 | 43561 |
| Upgrade 2 | `9299b4415556-dirty-20261215T041606.085051000Z` | 43775 | 43338 | 43777 |
| Upgrade 3 | `9299b4415556-dirty-20261215T041607.745197000Z` | 43991 | 43338 | 43993 |
| After `SIGKILL` | `9299b4415556-dirty-20261215T041607.745197000Z` | 44071 | 43338 | 44073 |

- **Pass — upgrades and control.** All three upgrades changed the build and daemon PID without a source edit. The detached stand-in kept its PID and numbered its lines consecutively. Each previous control PID disappeared. AppKit reported one running client from the installed bundle after the gate. No staging bundle remained.
- **Pass — restart.** Launchd restarted the killed daemon without intervention after about ten seconds. The build was unchanged.
- **Pass — observation.** The very first install produced one **App Background Activity** notification about Ur. It remained visible, unchanged, through the uninstall, clean reinstall, and upgrades 1–3. No further banner or approval prompt was observed during those installs. See the [roadmap](../../docs/roadmap.md#decisions). A separate, post-test `sfltool dumpbtm` diagnostic requested authorization; it was stopped, and the dialog closed without approval.
- **Pending — Login Items.** Author to check for exactly one enabled Ur entry in System Settings → General → Login Items & Extensions.
- **Pending — login.** After the author logs out and back in, verify `launchctl print gui/$(id -u)/org.kkestell.ur` and `nc -U ~/.local/state/ur/urd.sock </dev/null` agree on a running daemon with the last build above.
- **Partial — uninstall and cleanup.** Between attempts, `make uninstall` removed the client and daemon, `launchctl print` returned 113, and the socket refused connections. Removing the test's `spike` directory ended the detached process. After the login check, repeat uninstall, verify the author sees no Ur entry, and remove just `~/.local/state/ur/spike` after recording the current detached PID. Confirm it exits. Leave unrelated state intact.

## `launchctl print` at the end of the passing test

The inherited SSH socket path is redacted.

```text
gui/501/org.kkestell.ur = {
	active count = 1
	path = (submitted by smd.44430)
	type = Submitted
	managed_by = com.apple.xpc.ServiceManagement
	state = running

	program identifier = Contents/MacOS/urd (mode: 2)
	parent bundle identifier = org.kkestell.ur
	parent bundle version = 1
	BTM uuid = 7206C061-B6C5-4316-B8EF-A8908E769021
	inherited environment = {
		SSH_AUTH_SOCK => [redacted]
	}

	default environment = {
		PATH => /usr/bin:/bin:/usr/sbin:/sbin
	}

	environment = {
		OSLogRateLimit => 64
		XPC_SERVICE_NAME => org.kkestell.ur
	}

	LWCR = {
		"reqs" => {
			"signing-identifier" => "org.kkestell.ur.urd"
			"validation-category" => 3
			"team-identifier" => "NX52AP2U8G"
		}
		"vers" => 1
		"comp" => 1
		"ccat" => 0
	}

	domain = gui/501 [100014]
	asid = 100014
	minimum runtime = 10
	exit timeout = 5
	runs = 2
	pid = 44071
	immediate reason = inefficient
	forks = 2
	execs = 1
	initialized = 1
	trampolined = 1
	started suspended = 0
	proxy started suspended = 0
	checked allocations = 0 (queried = 1)
	checked allocations reason = no host
	checked allocations flags = 0x0
	last terminating signal = Killed: 9

	resource coalition = {
		ID = 88518
		type = resource
		state = active
		active count = 1
		name = org.kkestell.ur
	}

	jetsam coalition = {
		ID = 88519
		type = jetsam
		state = active
		active count = 1
		name = org.kkestell.ur
	}

	spawn type = daemon (3)
	jetsam priority = 40
	jetsam memory limit (active) = (unlimited)
	jetsam memory limit (inactive) = (unlimited)
	jetsamproperties category = daemon
	submitted job. ignore execute allowed
	jetsam thread limit = 32
	cpumon = default
	job state = running
	sanitizer flags = 0x0

	properties = partial import | keepalive | runatload | resolve program | has LWCR
}
```
