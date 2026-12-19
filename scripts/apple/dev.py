#!/usr/bin/env python3
"""Run the checkout's Mac or iPhone app against a fresh oxd seeded with sample work.

    make dev-mac [SELECT=TITLE]
    make dev-ios [SELECT=TITLE]

The oxd runs Pi against the stand-in model in fixtures.py, so its sessions
reply from a script, with no real model. SCENARIO seeds its workspaces and
sessions:
finished and running shell processes, child sessions, an approval, a session
still working, and transcripts with reasoning, code, and long replies.

The Mac app runs as a copy under its own bundle ID, so it never touches the
installed Ox.app or its settings. The iPhone app runs in the simulator named
"Ox Dev", which this creates once and keeps. SELECT opens the session with that
title. oxd stops and its files go when the Mac app quits, or on Ctrl-C. Check
the running Mac app as text with ax.swift.
"""

import argparse
import json
import signal
import subprocess
import sys

import fixtures
from fixtures import APPLE, MODELS, REPO, SCRIPTS, rpc, wait_until

MAC_APP = APPLE / "build" / "OxDev.app"
MAC_BUNDLE_ID = "com.kkestell.ox.dev"
IOS_BUNDLE_ID = "com.kkestell.ox"
IOS_APP = APPLE / "build" / "ios-dev" / "Build" / "Products" / "Debug-iphonesimulator" / "Ox.app"
SIMULATOR = "Ox Dev"

GO_SERVER = """package main

import (
\t"log"
\t"net/http"
)

func main() {
\thttp.HandleFunc("/login", login)
\tlog.Fatal(http.ListenAndServe(":8080", nil))
}

func login(w http.ResponseWriter, r *http.Request) {
\tif r.URL.Query().Get("next") == "" {
\t\thttp.Redirect(w, r, "/login?next=/", http.StatusFound)
\t\treturn
\t}
\tw.Write([]byte("ok"))
}
"""

PYTHON_CLIENT = """import json
import urllib.request


def fetch(path, timeout=5):
    \"\"\"Returns the JSON at path on the local server.\"\"\"
    with urllib.request.urlopen(f"http://localhost:8080{path}", timeout=timeout) as reply:
        return json.load(reply)


if __name__ == "__main__":
    print(fetch("/health"))
"""

TSX_HEADER = """import { useState } from "react";
import styles from "./Header.module.css";

type Props = { title: string; onSearch: (query: string) => void };

export function Header({ title, onSearch }: Props) {
  const [query, setQuery] = useState("");
  return (
    <header className={styles.header}>
      <h1>{title}</h1>
      <input value={query} onChange={(e) => setQuery(e.target.value)} />
      <button onClick={() => onSearch(query)}>Search</button>
    </header>
  );
}
"""

CSS_HEADER = """.header {
  display: flex;
  gap: 12px;
  align-items: center;
  padding: 8px 16px;
  border-bottom: 1px solid #d0d7de;
}
"""

REPLY_WITH_CODE = """## The redirect loop

`login` redirects whenever `next` is empty, and the redirect target is itself
`/login`, so a request without `next` bounces forever once a proxy strips the
query string.

```go
func login(w http.ResponseWriter, r *http.Request) {
\tnext := r.URL.Query().Get("next")
\tif next == "" {
\t\tnext = "/"
\t}
\thttp.Redirect(w, r, next, http.StatusFound)
}
```

The client retries on any 3xx, which hides the loop until it times out:

```python
def fetch(path, timeout=5, retries=3):
    for attempt in range(retries):
        reply = urllib.request.urlopen(f"http://localhost:8080{path}", timeout=timeout)
        if reply.status < 300:
            return json.load(reply)
    raise RuntimeError(f"{path}: too many redirects")
```

| Case | Before | After |
| --- | --- | --- |
| `/login` | loops | redirects to `/` |
| `/login?next=/a` | `ok` | redirects to `/a` |

1. Default `next` to `/`.
2. Redirect once.
3. Cap the client's retries."""

REPLY_WITH_STYLES = """Tightened the header: the gap drops to 8 points and the input takes the
remaining width.

```tsx
<header className={styles.header}>
  <h1>{title}</h1>
  <input className={styles.search} value={query} onChange={(e) => setQuery(e.target.value)} />
</header>
```

```css
.header { gap: 8px; }
.search { flex: 1; min-width: 0; }
```

```json
{ "name": "web", "dependencies": { "react": "^19.2.0" } }
```"""

RELEASE_NOTES = "## Release 2.4\n\n" + "\n".join(
    f"- Fixed #{1200 + i}: {topic} no longer {problem}."
    for i, (topic, problem) in enumerate(
        [("the upload queue", "stalls after a retry"), ("search", "drops the last keystroke"),
         ("the settings sheet", "forgets its tab"), ("login", "loops on a stripped query")] * 30))

PLAN = "\n\n".join(
    f"**Week {week}.** " + " ".join(
        ["Ship the smallest slice that proves the idea, measure it against last month's numbers,",
         "and cut whatever the numbers do not support before starting the next slice."] * 3)
    for week in range(1, 13))


def shell(command, description):
    """A response that calls Ox's shell tool."""
    return [("call", "mcp__ox__shell", dict(command=command, description=description))]


def child(name, title, message):
    """A response that starts a child session with Ox's create_session tool."""
    return [("call", "mcp__ox__create_session", dict(name=name, title=title, message=message))]


def say(text):
    return [("text", text)]


SCENARIO = dict(
    workspaces=[
        dict(name="api", files={"main.go": GO_SERVER, "client.py": PYTHON_CLIENT, "README.md": "# api\n"}),
        dict(name="web", files={"src/Header.tsx": TSX_HEADER, "src/Header.module.css": CSS_HEADER,
                                "package.json": '{ "name": "web" }\n'}),
        dict(name="notes", files={"todo.md": "- ship it\n"}),
    ],
    # Each session's turns run in order: a prompt, and the stand-in model's
    # responses to each request of its turn. An unfinished session's last turn
    # is left running or waiting for approval when the app opens.
    sessions=[
        dict(workspace="api", title="Fix the login redirect loop", turns=[
            ("Why does /login redirect forever?", [
                [("reasoning", "The handler redirects to /login itself.\nCheck what happens without next."),
                 *shell("cat main.go", "Read the handler")],
                shell("ls testdata", "List the fixtures"),
                say(REPLY_WITH_CODE),
            ]),
        ]),
        dict(workspace="api", title="Run the API locally", turns=[
            ("Start the API and watch for changes.", [
                shell("while true; do date; sleep 2; done", "Serve the API"),
                shell("seq 1 60", "Count requests"),
                shell("sleep 86400", "Watch for changes"),
                say("The server is running, and a watcher restarts it when a file changes."),
            ]),
        ]),
        dict(workspace="web", title="Tighten the header layout", turns=[
            ("The header wastes space on narrow windows.", [
                shell("cat src/Header.tsx", "Read the header"),
                say(REPLY_WITH_STYLES),
            ]),
            ("Get it reviewed and update the snapshot.", [
                child("review", "Review: header spacing", "Check the header at narrow widths."),
                child("tests", "Test: header snapshot", "Update the header snapshot."),
                say("Started a review and a snapshot update."),
            ]),
        ]),
        dict(workspace="web", title="Bump the dependencies", permission_mode="manual", unfinished=True, turns=[
            ("Which packages are out of date?", [shell("npm outdated", "Check for outdated packages")]),
        ]),
        dict(workspace="notes", title="Draft the release notes", turns=[
            ("Draft the notes for 2.4.", [say(RELEASE_NOTES)]),
            ("Show me the sections as you go.", [[("mixed", 2)]]),
        ]),
        dict(workspace="notes", title="Investigate the flaky upload", unfinished=True, turns=[
            ("Uploads fail now and then. Find out why.", [say("Looking at the upload logs first.")]),
            ("Keep digging through the retries.", [[("slow", 3600)]]),
        ]),
        dict(workspace="notes", title="Plan the next milestone", turns=[
            ("Sketch a plan for the next quarter.", [say(PLAN)]),
        ]),
    ],
)


# Emits fixed subscription usage windows through Pi's event bus so Ox's
# extension forwards them to oxd, giving dev sessions realistic usage bars.
USAGE_EXTENSION = """const now = Math.floor(Date.now() / 1000);
const status = {
  v: 1,
  status: "ready",
  windows: [
    { usedPercent: 78, windowMinutes: 300, resetsAt: now + 2 * 3600 + 14 * 60 },
    { usedPercent: 22, windowMinutes: 10080, resetsAt: now + 4 * 86400 + 9 * 3600 },
  ],
};
export default function (pi) {
  const emit = () => pi.events.emit("subscription-usage/status/v1", status);
  pi.on("session_start", () => setTimeout(emit, 0));
  pi.on("turn_end", emit);
}
"""


def write_usage_extension(fixture):
    extensions = fixture.root / "pi-agent" / "extensions"
    extensions.mkdir(parents=True, exist_ok=True)
    (extensions / "usage.js").write_text(USAGE_EXTENSION)


def results(sock, id):
    """The number of turns the session at id has finished."""
    history = rpc(sock, "session/get", session_id=id)["history"]
    return sum(1 for event in history if event["type"] == "result")


def seed(fixture):
    """Starts SCENARIO's sessions on fixture, whose workspaces are set up, and returns their IDs by title."""
    sock = fixture.socket
    for want in SCENARIO["sessions"]:
        fixtures.Script.turns.update(want["turns"])
    ids = {}
    for want in SCENARIO["sessions"]:
        prompts = [prompt for prompt, _ in want["turns"]]
        finished = len(prompts) - 1 if want.get("unfinished") else len(prompts)
        created = rpc(sock, "session/create", workspace_id=fixture.workspaces[want["workspace"]]["id"],
                      harness="pi", model=MODELS[0]["id"], effort="",
                      permission_mode=want.get("permission_mode", "yolo"), text=prompts[0])
        id = created["session_id"]
        # The generated title replaces one given before it arrives.
        wait_until(lambda: fixture.label(id).startswith("Titled"), "the title")
        rpc(sock, "session/rename", session_id=id, title=want["title"])
        for done, prompt in enumerate(prompts[1:], start=1):
            # A turn that just ended can leave the session idle before the
            # next one starts, so count finished turns instead.
            wait_until(lambda: results(sock, id) >= done, f"turn {done} of {want['title']}", 30)
            rpc(sock, "session/send", session_id=id, text=prompt)
        wait_until(lambda: results(sock, id) >= finished, f"the turns of {want['title']}", 30)
        ids[want["title"]] = id
    return ids


def run_mac(fixture, select):
    subprocess.run([SCRIPTS / "build.sh"], check=True)
    fixtures.copy_app(MAC_APP, {MAC_APP: MAC_BUNDLE_ID})
    args = ["--socket", str(fixture.socket), "-ApplePersistenceIgnoreState", "YES"]
    if select:
        args += ["-select", select]
    print("Quit Ox to stop oxd.", flush=True)
    # -W waits until the app quits.
    subprocess.run(["open", "-n", "-W", MAC_APP, "--args", *args], check=True)


def simulator_udid():
    """The UDID of the "Ox Dev" simulator, created if missing, booted, and shown in DeviceHub."""
    listed = json.loads(subprocess.run(["xcrun", "simctl", "list", "devices", "-j"],
                                       capture_output=True, text=True, check=True).stdout)
    udid = next((d["udid"] for devices in listed["devices"].values() for d in devices
                 if d["name"] == SIMULATOR and d["isAvailable"]), None)
    if udid is None:
        udid = subprocess.run(["xcrun", "simctl", "create", SIMULATOR, fixtures.IPHONE],
                              capture_output=True, text=True, check=True).stdout.strip()
    subprocess.run(["xcrun", "simctl", "bootstatus", udid, "-b"], check=True, stdout=subprocess.DEVNULL)
    # Xcode 27 shows simulators in DeviceHub, which replaced Simulator.app.
    subprocess.run(["open", "-b", "com.apple.dt.Devices"], check=True)
    return udid


def run_ios(fixture, port, select):
    udid = simulator_udid()
    subprocess.run([
        "xcodebuild", "-project", APPLE / "Ox.xcodeproj", "-scheme", "Ox",
        "-destination", f"platform=iOS Simulator,id={udid}", "-derivedDataPath", APPLE / "build" / "ios-dev",
        "CODE_SIGNING_ALLOWED=NO", "-quiet", "build",
    ], check=True)
    subprocess.run(["xcrun", "simctl", "install", udid, IOS_APP], check=True)
    args = ["-pairing", fixtures.pairing(fixture.socket, "127.0.0.1", port)]
    if select:
        args += ["-select", select]
    subprocess.run(["xcrun", "simctl", "launch", "--terminate-running-process", udid, IOS_BUNDLE_ID, *args],
                   check=True, stdout=subprocess.DEVNULL)
    print("Press Ctrl-C to stop oxd.", flush=True)
    try:
        signal.pause()
    finally:
        subprocess.run(["xcrun", "simctl", "terminate", udid, IOS_BUNDLE_ID], capture_output=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("platform", choices=["mac", "ios"])
    parser.add_argument("--select", metavar="TITLE", help="open the seeded session with this title")
    args = parser.parse_args()
    titles = [s["title"] for s in SCENARIO["sessions"]]
    if args.select and args.select not in titles:
        parser.error(f"no seeded session is titled {args.select!r}; choose from: {', '.join(titles)}")
    # SIGTERM, as from a script that started this one, still stops oxd.
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(143))
    subprocess.run(["make", "build-go"], cwd=REPO, check=True)
    port = fixtures.free_port()
    with fixtures.serve():
        fixture = fixtures.Fixture(fixtures.Handler.endpoint, prefix="oxdev.")
        try:
            print("Seeding oxd…", flush=True)
            config = dict(remote_port=port) if args.platform == "ios" else {}
            fixture.setup(dict(workspaces=SCENARIO["workspaces"], config=config))
            write_usage_extension(fixture)
            ids = seed(fixture)
            print(f"oxd: {fixture.socket}", flush=True)
            for title, id in ids.items():
                print(f"  {id}  {title}", flush=True)
            select = ids.get(args.select)
            if args.platform == "mac":
                run_mac(fixture, select)
            else:
                run_ios(fixture, port, select)
        except KeyboardInterrupt:
            pass
        finally:
            fixture.close()


if __name__ == "__main__":
    main()
