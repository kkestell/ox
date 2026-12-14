"""Capture only the synthetic scenes, using GPUI Kit's debug driver."""
import json
import os
import sys
from pathlib import Path
from subprocess import PIPE, Popen
from time import monotonic


def capture(scene, width):
    with Popen(
        ["target/debug/ox-spike", "--demo", scene],
        stdin=PIPE, stdout=PIPE, text=True,
        env=dict(os.environ, GPUI_KIT_DRIVER="stdin", GPUI_KIT_DRIVER_SIZE=f"{width}x780"),
    ) as app:
        def command(line):
            print(line, file=app.stdin, flush=True)
            result = json.loads(app.stdout.readline())
            assert result["ok"], result
            return result.get("elements", [])

        def visible(selector):
            return [e for e in command("find " + selector) if e["visible"]]

        try:
            if scene == "session":
                command("click label:Shell")
                assert visible("label:Shell")[0]["expanded"]
                assert not visible("label:Reasoning")[0]["expanded"]
                assert not visible("label:Read")[0]["expanded"]
            if scene == "stream":
                deadline = monotonic() + 5
                while "half as long" not in visible("role:listitem")[-1]["label"]:
                    assert monotonic() < deadline
            for theme in ("dark", "light"):
                command("appearance " + theme)
                command(f"move {width - 8} 8")
                command("frame")
                rows = visible("role:listitem")
                sessions = visible("role:treeitem")
                print(scene, width, theme, len(sessions), len(rows), flush=True)
                if scene == "empty":
                    assert not rows
                else:
                    assert rows and sessions[0]["selected"]
                    field = visible("label:Message")[0]["bounds"]
                    assert all(r["bounds"]["x"] == field["x"] for r in rows)
                    assert rows[-1]["bounds"]["y"] + rows[-1]["bounds"]["height"] <= field["y"]
                    if scene == "stream":
                        assert visible("label:Stop")
                path = Path("screenshots", f"{scene}-{width}x780-{theme}.png").resolve()
                command(f"screenshot '{path}'")
        finally:
            command("quit")


for name in sys.argv[1:] or ("empty", "session", "stream", "sidebar"):
    for size in (1100, 640):
        capture(name, size)
