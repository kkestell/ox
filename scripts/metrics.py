#!/usr/bin/env python3
"""Print size, cognitive complexity, and lint suppressions of every tracked Go
file, as staged in the index, as markdown.

Needs cloc and Go.
"""

import json
import re
import subprocess
import sys
import tempfile
from pathlib import Path

COMPLEXITY_THRESHOLD = 15
FILE_THRESHOLD = 500
GOCOGNIT = "github.com/uudashr/gocognit/cmd/gocognit@v1.3.0"
SUPPRESSION = "nolint"
ROOT = Path(__file__).resolve().parent.parent


def run(*args, cwd=ROOT, input=None):
    result = subprocess.run(args, cwd=cwd, input=input, capture_output=True, text=True)
    if result.returncode != 0:
        sys.exit(f"{' '.join(map(str, args))} failed:\n{result.stderr}")
    return result.stdout


def go_complexity(snapshot, files):
    out = run("go", "run", GOCOGNIT, "-json", "-test=false", *(snapshot / f for f in files))
    return [
        (f["Complexity"], f["FuncName"], f"{Path(f['Pos']['Filename']).relative_to(snapshot)}:{f['Pos']['Line']}")
        for f in json.loads(out) or []
    ]


def table(header, rows):
    if not rows:
        return "None.\n"
    rows = [[str(c) for c in row] for row in rows]
    numeric = [all(re.fullmatch(r"[\d,]+", row[i]) for row in rows) for i in range(len(header))]
    lines = ["| " + " | ".join(header) + " |", "|" + "|".join("---:" if n else "---" for n in numeric) + "|"]
    lines += ["| " + " | ".join(row) + " |" for row in rows]
    return "\n".join(lines) + "\n"


def main():
    with tempfile.TemporaryDirectory() as tmp:
        snapshot = Path(tmp)
        # Measure the index, so the numbers match the commit even when the
        # working tree has other changes.
        run("git", "checkout-index", "--all", f"--prefix={snapshot}/")
        # Map each Go file to whether it is a test.
        measured = {p: p.endswith("_test.go") for p in run("git", "ls-files", "*.go").splitlines()}

        by_file = json.loads(run("cloc", "--quiet", "--json", "--by-file", "--skip-uniqueness", "--list-file=-",
                                 cwd=snapshot, input="\n".join(measured)))
        size = {test: {"files": 0, "comment": 0, "code": 0} for test in (False, True)}
        suppressions = 0
        for path, test in measured.items():
            group = size[test]
            group["files"] += 1
            group["comment"] += by_file[path]["comment"]
            group["code"] += by_file[path]["code"]
            suppressions += (snapshot / path).read_text().count(SUPPRESSION)

        production = [p for p, test in measured.items() if not test]
        functions = [
            f for f in go_complexity(snapshot, production) if f[0] > COMPLEXITY_THRESHOLD
        ]

    size_rows = [
        (f"{size[False]['files']:,}", f"{size[False]['comment']:,}",
         f"{size[False]['code']:,}", f"{size[True]['code']:,}")
    ]
    complexity_rows = [
        (complexity, f"`{name}`", f"`{location}`")
        for complexity, name, location in sorted(functions, key=lambda f: (-f[0], f[2]))
    ]
    large_rows = [
        (f"{by_file[p]['code']:,}", f"`{p}`")
        for p in sorted(measured, key=lambda p: (-by_file[p]["code"], p))
        if not measured[p] and by_file[p]["code"] > FILE_THRESHOLD
    ]
    suppression_rows = [(f"`{SUPPRESSION}`", suppressions)]

    markdown = (
        "# Metrics\n\n"
        "Printed by `make measure-go` from the files in the index.\n\n"
        "## Size\n\n"
        "Lines counted by cloc. Files, Comment, and Code cover production files; Tests is the code in "
        "`*_test.go`.\n\n"
        + table(("Files", "Comment", "Code", "Tests"), size_rows)
        + "\n## High complexity\n\n"
        f"Production functions with cognitive complexity over {COMPLEXITY_THRESHOLD}, "
        "scored by gocognit.\n\n"
        + table(("Complexity", "Function", "Location"), complexity_rows)
        + "\n## Long files\n\n"
        f"Production files with over {FILE_THRESHOLD} lines of code.\n\n"
        + table(("Code", "File"), large_rows)
        + "\n## Lint suppressions\n\n"
        "Comments that silence a linter, in production and test files.\n\n"
        + table(("Comment", "Suppressions"), suppression_rows)
    )
    print(markdown, end="")


if __name__ == "__main__":
    main()
