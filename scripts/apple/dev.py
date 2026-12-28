#!/usr/bin/env python3
"""Run the checkout's Mac or iPhone app against a fresh oxd seeded with sample work.

    make dev-mac [SELECT=TITLE]
    make dev-ios [SELECT=TITLE]

The oxd runs agent.py for its agent, so its sessions reply from a script, with
no real model. SCENARIO seeds its workspaces and sessions:
finished and running shell processes, a scheduled job, Git changes, child sessions, an approval,
a session still working, and transcripts with reasoning, code, and long replies.

The Mac app runs as a copy under its own bundle ID, so it never touches the
installed Ox.app or its settings. The iPhone app runs in the simulator named
"Ox Dev", which this creates once and keeps. SELECT opens the session with that
title. oxd stops and its files go when the Mac app quits, or on Ctrl-C. Check
the running Mac app as text with ax.swift.
"""

import argparse
import json
import signal
import struct
import subprocess
import sys
import zlib

import fixtures
from fixtures import APPLE, IOS_BUNDLE_ID, SCRIPTS

MAC_APP = APPLE / "build" / "OxDev.app"
MAC_BUNDLE_ID = "com.kkestell.ox.dev"
IOS_APP = APPLE / "build" / "ios-dev" / "Build" / "Products" / "Debug-iphonesimulator" / "Ox.app"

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


def png(width, height):
    """A picture that fades from blue to orange."""
    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))

    row = b"\0" + b"".join(bytes([40 + 200 * x // width, 120, 220 - 180 * x // width]) for x in range(width))
    return b"".join([b"\x89PNG\r\n\x1a\n", chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)),
                     chunk(b"IDAT", zlib.compress(row * height)), chunk(b"IEND", b"")])


LOGO = png(480, 300)


def shell(command, description):
    """A step that calls Ox's shell tool."""
    return ["call", "shell", dict(command=command, description=description)]


def child(name, message):
    """A step that starts a child session."""
    return ["call", "create_session", dict(name=name, message=message)]


def say(text):
    return ["say", text]


SCENARIO = dict(
    workspaces=[
        dict(name="api", committed={"main.go": GO_SERVER, "client.py": PYTHON_CLIENT, "README.md": "# api\n",
                                    "samples/request2.json": '{ "next": "/a" }\n',
                                    "samples/request10.json": '{ "next": "/" }\n', "docs/logo.png": LOGO},
             files={"web/src/Header.tsx": TSX_HEADER, "docs/notes.zip": b"PK\0\0"}),
        dict(name="web", files={"src/Header.tsx": TSX_HEADER, "src/Header.module.css": CSS_HEADER,
                                "package.json": '{ "name": "web" }\n'}),
        dict(name="notes", files={"todo.md": "- ship it\n"}),
    ],
    # Each session's turns run in order: a prompt, the first of which titles the session, and the
    # steps of agent.py's that answer it. An unfinished session's last turn is left running or
    # waiting for approval when the app opens.
    sessions=[
        dict(workspace="api", turns=[
            ("Fix the login redirect loop", [
                ["reason", "The handler redirects to /login itself.\nCheck what happens without next."],
                ["call", "read", dict(path="main.go")],
                ["call", "grep", dict(pattern="Redirect|Handle")],
                shell("ls testdata", "List the fixtures"),
                ["call", "edit", dict(path="main.go", old_string="\t\thttp.Redirect(w, r, \"/login?next=/\", http.StatusFound)\n\t\treturn\n",
                                      new_string="\t\thttp.Redirect(w, r, \"/\", http.StatusFound)\n\t\treturn\n")],
                say(REPLY_WITH_CODE),
            ]),
        ]),
        dict(workspace="api", turns=[
            ("Run the API locally", [
                shell("while true; do date; sleep 2; done", "Serve the API"),
                shell("seq 1 60", "Count requests"),
                shell("sleep 86400", "Watch for changes"),
                ["call", "cron", dict(action="create", schedule="*/5 * * * *", command="grep -c ' 500 ' server.log",
                                      description="Watch the server log for errors")],
                say("The server is running, and a watcher restarts it when a file changes."),
            ]),
        ]),
        dict(workspace="web", turns=[
            ("Tighten the header layout", [
                ["call", "read", dict(path="src/Header.tsx")],
                ["call", "write", dict(path="src/Header.module.css", content=CSS_HEADER.replace("12px", "8px"))],
                ["call", "glob", dict(pattern="**/*.css")],
                say(REPLY_WITH_STYLES),
            ]),
            ("Get it reviewed and update the snapshot.", [
                child("review", "Check the header at narrow widths."),
                child("tests", "Update the header snapshot."),
                say("Started a review and a snapshot update."),
            ]),
        ]),
        dict(workspace="web", mode="manual", unfinished=True, turns=[
            ("Bump the dependencies", [shell("npm outdated", "Check for outdated packages")]),
        ]),
        dict(workspace="notes", turns=[
            ("Draft the release notes", [say(RELEASE_NOTES)]),
            ("mixed 2", None),
        ]),
        dict(workspace="notes", unfinished=True, turns=[
            ("Investigate the flaky upload", [say("Looking at the upload logs first.")]),
            ("slow 3600", None),
        ]),
        dict(workspace="notes", turns=[
            ("Plan the next milestone", [say(PLAN)]),
        ]),
    ],
)


def seed(fixture):
    """Starts SCENARIO's sessions on fixture, whose workspaces are set up, and returns their IDs by title."""
    ids = {}
    for want in SCENARIO["sessions"]:
        prompts = [prompt for prompt, _ in want["turns"]]
        id = fixture.start_session(want["workspace"], prompts[0], want.get("mode", "yolo"))
        for prompt in prompts[1:]:
            fixture.wait_idle(id)
            fixtures.request(fixture.socket, "send", session=id, text=prompt, images=[], queued=False)
        if not want.get("unfinished"):
            fixture.wait_idle(id)
        ids[prompts[0]] = id
    return ids


def run_mac(fixture, select):
    subprocess.run([SCRIPTS / "build.sh"], check=True)
    fixtures.copy_app(MAC_APP, MAC_BUNDLE_ID)
    args = ["--socket", str(fixture.socket), "-ApplePersistenceIgnoreState", "YES"]
    if select:
        args += ["-select", str(select)]
    print("Quit Ox to stop oxd.", flush=True)
    # -W waits until the app quits.
    subprocess.run(["open", "-n", "-W", MAC_APP, "--args", *args], check=True)


def run_ios(fixture, port, select):
    udid = fixtures.simulator("Ox Dev")
    # Xcode 27 shows simulators in DeviceHub, which replaced Simulator.app.
    subprocess.run(["open", "-b", "com.apple.dt.Devices"], check=True)
    subprocess.run([
        "xcodebuild", "-project", APPLE / "Ox.xcodeproj", "-scheme", "Ox",
        "-destination", f"platform=iOS Simulator,id={udid}", "-derivedDataPath", APPLE / "build" / "ios-dev",
        "CODE_SIGNING_ALLOWED=NO", "-quiet", "build",
    ], check=True)
    subprocess.run(["xcrun", "simctl", "install", udid, IOS_APP], check=True)
    args = ["-pairing", fixture.pairing("127.0.0.1", port)]
    if select:
        args += ["-select", str(select)]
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
    titles = [session["turns"][0][0] for session in SCENARIO["sessions"]]
    if args.select and args.select not in titles:
        parser.error(f"no seeded session is titled {args.select!r}; choose from: {', '.join(titles)}")
    # SIGTERM, as from a script that started this one, still stops oxd.
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(143))
    fixtures.build_oxd()
    port = fixtures.free_port()
    fixture = fixtures.Fixture(port)
    try:
        print("Seeding oxd…", flush=True)
        turns = {prompt: steps for session in SCENARIO["sessions"] for prompt, steps in session["turns"] if steps}
        fixture.setup(dict(workspaces=SCENARIO["workspaces"], turns=turns))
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
