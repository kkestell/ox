#!/usr/bin/env python3
"""Print size, complexity, and lint suppressions of every tracked Go and Swift
file, as staged in the index, as markdown.

Needs cloc, Go, and uv.
"""

import csv
import io
import json
import re
import subprocess
import sys
import tempfile
from pathlib import Path, PurePath

COMPLEXITY_THRESHOLD = 15
FILE_THRESHOLD = 500
GOCOGNIT = "github.com/uudashr/gocognit/cmd/gocognit@v1.3.0"
LIZARD = "lizard==1.26.1"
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


def swift_complexity(snapshot, files):
    out = run("uvx", "--from", LIZARD, "lizard", "--languages", "swift", "--csv", *files, cwd=snapshot)
    # Columns: NLOC, CCN, tokens, parameters, length, location, file, function, ...
    return [(int(row[1]), row[7], f"{row[6]}:{row[9]}") for row in csv.reader(io.StringIO(out))]


# Each language maps to its git pathspec, whether a path is a test, and its
# complexity scorer.
LANGUAGES = {
    "Go": ("*.go", lambda p: p.endswith("_test.go"), go_complexity),
    "Swift": ("*.swift", lambda p: any(part.endswith("Tests") for part in PurePath(p).parts), swift_complexity),
}


def table(header, rows):
    if not rows:
        return "None.\n"
    rows = [[str(c) for c in row] for row in rows]
    numeric = [all(re.fullmatch(r"[\d,]+", row[i]) for row in rows) for i in range(len(header))]
    lines = ["| " + " | ".join(header) + " |", "|" + "|".join("---:" if n else "---" for n in numeric) + "|"]
    lines += ["| " + " | ".join(row) + " |" for row in rows]
    return "\n".join(lines) + "\n"


def complexity_rows(functions):
    return [
        (complexity, f"`{name}`", f"`{location}`")
        for complexity, name, location in sorted(functions, key=lambda f: (-f[0], f[2]))
        if complexity > COMPLEXITY_THRESHOLD
    ]


def main():
    with tempfile.TemporaryDirectory() as tmp:
        snapshot = Path(tmp)
        # Measure the index, so the numbers match the commit even when the
        # working tree has other changes.
        run("git", "checkout-index", "--all", f"--prefix={snapshot}/")
        # Map each file to its language and whether it is a test.
        measured = {
            p: (language, is_test(p))
            for language, (pathspec, is_test, _) in LANGUAGES.items()
            for p in run("git", "ls-files", pathspec).splitlines()
        }

        by_file = json.loads(run("cloc", "--quiet", "--json", "--by-file", "--skip-uniqueness", "--list-file=-",
                                 cwd=snapshot, input="\n".join(measured)))
        size = {language: {"files": 0, "comment": 0, "code": 0, "tests": 0} for language in LANGUAGES}
        suppressions = 0
        for path, (language, test) in measured.items():
            group = size[language]
            if test:
                group["tests"] += by_file[path]["code"]
            else:
                group["files"] += 1
                group["comment"] += by_file[path]["comment"]
                group["code"] += by_file[path]["code"]
            if language == "Go":
                suppressions += (snapshot / path).read_text().count(SUPPRESSION)

        functions = {
            language: score(snapshot, [p for p, (l, test) in measured.items() if l == language and not test])
            for language, (_, _, score) in LANGUAGES.items()
        }

    size_rows = [
        (language, f"{s['files']:,}", f"{s['comment']:,}", f"{s['code']:,}", f"{s['tests']:,}")
        for language, s in size.items()
    ]
    large_rows = [
        (f"{by_file[p]['code']:,}", f"`{p}`")
        for p in sorted(measured, key=lambda p: (-by_file[p]["code"], p))
        if not measured[p][1] and by_file[p]["code"] > FILE_THRESHOLD
    ]
    suppression_rows = [(f"`{SUPPRESSION}`", suppressions)]

    markdown = (
        "# Metrics\n\n"
        "Printed by `make measure` from the files in the index.\n\n"
        "## Size\n\n"
        "Lines counted by cloc. Files, Comment, and Code cover production files; Tests is the code in "
        "`*_test.go` and under Swift `*Tests` directories.\n\n"
        + table(("Language", "Files", "Comment", "Code", "Tests"), size_rows)
        + "\n## Go complexity\n\n"
        f"Production functions with cognitive complexity over {COMPLEXITY_THRESHOLD}, "
        "scored by gocognit.\n\n"
        + table(("Complexity", "Function", "Location"), complexity_rows(functions["Go"]))
        + "\n## Swift complexity\n\n"
        f"Production functions with cyclomatic complexity over {COMPLEXITY_THRESHOLD}, "
        "scored by lizard.\n\n"
        + table(("Complexity", "Function", "Location"), complexity_rows(functions["Swift"]))
        + "\n## Long files\n\n"
        f"Production files with over {FILE_THRESHOLD} lines of code.\n\n"
        + table(("Code", "File"), large_rows)
        + "\n## Lint suppressions\n\n"
        "Comments that silence a linter, in Go production and test files.\n\n"
        + table(("Comment", "Suppressions"), suppression_rows)
    )
    print(markdown, end="")


if __name__ == "__main__":
    main()
