---
covers: >-
  The rules Auto checks a shell command against, and the verdict and reason
  each gives.
does_not_belong:
  - >-
    How the decision model judges a command, and how a permission mode routes
    a call, which docs/dev/protocol.md covers.
  - >-
    Which functions implement a rule. The rules are stated as behavior; a test
    checks them against the code.
  - >-
    History, such as what something replaced, what it used to do, or how it
    came to be. Git records it.
---

# Shell rules

In [Auto mode](../permissions.md#how-auto-checks-shell-commands), Ox parses the
command as Bash. It checks nested commands, including pipelines, substitutions,
conditionals, loops and functions. The strictest verdict wins: `ask` (ask the
user), then `judge` (ask the decision model), then `run`.
[`autoeval`](autoeval.md) reports the same verdict and the first reason at that
severity. A parse failure is judged with `does not parse`, an empty command with
`empty`, and a coprocess with `coproc`.

These are static rules about explicit command effects, not OS permissions. They
do not load utility configuration, inspect symlinks or predict the contents of
input files.

## Arguments

Rules compare argument **values**, not their spelling. Concatenated literal and
quoted text, empty quoted strings and Bash backslash quoting count as one word.
An expansion, unquoted glob, brace syntax, leading unquoted tilde or unsupported
quote form is not a proven value. A rule that needs it to establish a read,
destination or request judges the command, even when the unknown word follows a
recognized subcommand. A `computed program name` is judged. Standard binary
prefixes `/bin/`, `/usr/bin/`, `/usr/local/bin/` and `/opt/homebrew/bin/` do not
change a program's classification.

Every known argument is checked, even when another word is unknown. A value or
resolved path matching the pattern below is judged with `touches a sensitive
path`. Input redirection uses the same read policy (`computed input path` if
unknown), not the write policy.

```
_history\b|\.ssh\b|\.aws/|\.gnupg|\.netrc|Keychains|\.config/gh/|id_rsa|id_ed25519|\.npmrc|\.pypirc|\.kube/|\.docker/config|(^|/)\.env(\.\w+)?$
```

An argument equal to `--dangerously-skip-permissions` asks the user (`disables
permission checks`). So do `sudo` and `doas` (`runs as root`), and `curl` or
`wget` on the left of a pipe feeding an interpreter on the right (`runs
downloaded code`). The interpreters are `sh bash zsh dash fish python python3
node bun deno ruby perl php osascript`. An interpreter reads its program from
stdin when it reaches `-` or `-s`, or has flags only, before a script, computed
value, `-c`, `-e`, `--eval` or `-m`.

## Wrappers

The wrappers are `time nohup command builtin caffeinate timeout gtimeout nice
env`. Both command and pipe checks look for the child in the same way:

- `time -p`, `command -p`, plain `nohup` and plain `builtin` introduce a
  command. `time` without one gives `runs time`.
- `nice -n` or `--adjustment` takes one value. `caffeinate` accepts `-d -i -m -s
  -u` and takes values for `-t -w`.
- `timeout` and `gtimeout` take a numeric duration (optional `s m h d` suffix)
  after any signal, kill-after, foreground or preserve-status options.
- `env` accepts ignore-environment, unset and change-directory options, then
  named assignments. Its directory applies to the child only. Multiple directory
  options give `ambiguous wrapper directory`.

A known value-taking option consumes its separate or attached value.
Unrecognized modes and missing children are judged (`runs <name>`); a flag is
not assumed to take zero arguments.

## Variables

Assignments to a name matching the pattern below are judged (`sets <name>`),
including declarations, `env`, `read` and `printf -v`. An `unknown variable
destination` is judged, including a `printf` format that cannot be proven just
to print. Ordinary printing and simple named assignments run. Printing a
variable whose name contains `key`, `token`, `secret`, `password`, `passwd` or
`credential`, ignoring case, is judged (`prints a credential`); `printenv` is
judged (`prints the environment`).

```
^(PATH|LD_\w+|DYLD_\w+|BASH_ENV|ENV|PROMPT_COMMAND|IFS|GIT_\w+|NODE_OPTIONS|PYTHONPATH|PYTHONSTARTUP)$
```

## Writes

Redirects and utility outputs share one policy. Relative targets resolve against
the known current directory, with `.` and `..` cleaned. The session's starting
directory and `/tmp`, `/private/tmp`, `/var/folders` and `/private/var/folders`
are permitted roots. Root containment is case-sensitive. The exact devices
`/dev/null`, `/dev/stdout`, `/dev/stderr` and `/dev/tty` are permitted.

The `.git` entry and its descendants and `.claude/settings…` entries are
protected even under a permitted root, ignoring case in those component names.
Reasons are `<command> into .git`, `<command> to agent settings` or `<command>
outside the working directory`. An unknown redirect target is judged with
`redirect to a computed path`.

A straight chain of successful commands (`&&`) can pass on a literal `cd` or
`pushd` directory when the builtin runs in the same shell, including through
`command`, `builtin` or the shell's `time` keyword. A child process cannot
change the shell's directory. `popd`, a computed directory, or directory changes
across alternatives, loops and scopes cannot establish a safe relative
destination. A changed `CDPATH` prevents a relative `cd` from establishing the
directory. `git -C` is scoped to its invocation. In a straight chain, an
ordinary assignment of a literal temporary path or plain `$(mktemp)` / `$(mktemp
-d)` can establish a temporary variable. A simple expansion of that variable or
`$TMPDIR` can be followed by a literal slash suffix without `..` components.
Reassignment in the shell invalidates the proof. Proven temporary targets still
get the protected-path checks.

## Commands that run

| Kind                   | Commands                                                                                                                                                                                                                                                                                                                                                                 |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Read-only and local    | `ls cat head tail wc grep egrep fgrep pwd which type file stat du df cut tr diff cmp comm paste fold rev tac jq basename dirname realpath readlink date true false test [ : seq column nl less more strings od hexdump shasum sha256sum md5 md5sum sleep ps pgrep lsof uname whoami id hostname mktemp expr bc wait set shift exit return sw_vers otool nm mdls pbpaste` |
| Check and format tools | `tsc gofmt golangci-lint dprint prettier eslint staticcheck shellcheck`                                                                                                                                                                                                                                                                                                  |

A `computed argument` to the first group is judged. The global checks still
apply. An unrecognized program is judged with `runs <name>`.

### File utilities

The option-checked utilities are `fd rg bat uniq base64 tree yq sort mkdir touch
tee cp mv ln install rsync`. They run only in recognized modes; unknown options,
delegation or computed arguments are judged (`unrecognized <name> operation` or
`<name> with a computed argument`).

| Tool                        | Recognized effect                                                                                                                                                                                                                            |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `fd`, `rg`, `bat`           | Ordinary search, file listing or display without a helper, preprocessor or pager selection.                                                                                                                                                  |
| `uniq`, `xxd`               | Read stdin or a named input, with an optional second filename as output. `xxd` accepts plain display, `-p` or `-g 1`. Other modes give `unrecognized uniq operation` or `unrecognized xxd operation`.                                        |
| `tree`, `base64`            | Display, or explicit `-o` output (`--output` for `base64`).                                                                                                                                                                                  |
| `yq`                        | A literal `.` or simple field/array selection, optionally with `eval`. In-place mode checks its file targets. Other expressions give `unrecognized yq expression`.                                                                           |
| `lipo`                      | `-info`, `-archs` or `-detailed_info` on files; `-create` with inputs followed by `-output` and a checked target. Otherwise `unrecognized lipo operation`.                                                                                   |
| `sort`                      | Read and sort; explicit output is judged (`sort writes a file`).                                                                                                                                                                             |
| `mkdir`, `touch`, `tee`     | Check each operand as a write target. A mode, time or reference-file option value is not an output.                                                                                                                                          |
| `cp`, `mv`, `ln`, `install` | Check every operand, including sources, and any separate or attached `-t` or `--target-directory` value. A directory destination also receives the source basename.                                                                          |
| `rsync`                     | Local copy operands only, with recursive/archive, verbose, times, compression, human-readable and dry-run short flags or recognized long equivalents. Remote endpoints give `remote rsync`; other modes give `unrecognized rsync operation`. |

Use options before filenames for `uniq`, `base64`, `mkdir`, `touch` and `tee`; a
later option can be a filename on macOS. Copy and link operations also check the
possible destinations when those later words are filenames. Duplicate or
conflicting output modes can give `ambiguous output`.

### sed

`sed` accepts literal print scripts (optionally a numeric line or range) and
slash-delimited substitutions of simple text with optional `g` or `p`. `-n`,
`-E` and explicit `-e` / `--expression` scripts are recognized. Other scripts
and modes are judged (`unrecognized sed script`, `unrecognized sed operation`).
No script files are loaded.

In-place forms include `-i ''`, `-i.suffix`, `-i -e` and `--in-place[=.suffix]`.
Every possible edited file and backup name must pass the write rule under both
GNU and BSD interpretations. No files gives `sed -i on no files`.

### find

`find` runs unless an argument is computed (`find with a computed argument`) or
is one of `-exec -execdir -ok -okdir -delete -fprint -fprint0 -fprintf -fls`,
judged with `find <action>`. `awk` and `gawk` judge an argument containing `>`,
`|` or `system` (`awk runs commands or writes files`).

### git

| Kind        | Subcommands                                                                                                                                                                                                                                                  |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Read forms  | `status log diff show blame shortlog describe rev-parse rev-list ls-files ls-tree cat-file merge-base grep diff-tree diff-index for-each-ref show-ref symbolic-ref version var count-objects check-ignore check-attr name-rev cherry whatchanged range-diff` |
| Local forms | `add commit mv init switch pull merge cherry-pick revert apply am restore reset checkout branch tag stash worktree remote config reflog notes`                                                                                                               |

`git` alone, `--version`, and ordinary reads such as `status --short`, `log
--oneline -3` and `diff --stat` run. Read forms accept only known
display/selection options. `symbolic-ref` takes one ref for a read (`git
symbolic-ref writes` otherwise). `-C <dir>`, `--no-pager` and
`--literal-pathspecs` may precede a subcommand. Other globals, configuration or
helper selection yield `unrecognized git option`; a `git with a computed
argument` is judged. An unknown subcommand or option gives `git <sub>` or `git
<sub> with an unrecognized option`.

Local forms also require a current directory inside the session directory (`git
<sub> outside the working directory`). `mv`, `init` and `worktree add` check
their targets. Unsupported or destructive flags, including force updates,
skipped verification and hard reset, are judged. Checkout requires branch
creation (`git checkout`); restore requires staged-only (`git restore`). `pull`
with an explicit source is judged (`git pull with a source`).

`stash` recognizes default, list, show, push and save; `worktree` recognizes
list and add with a destination (`git worktree add` if missing). `remote`
recognizes listing, show and get-url; `config` recognizes get and list forms
(`git config writes` otherwise); `reflog` recognizes listing and show; `notes`
recognizes list and show. Other actions give `git <sub> <action>`.

### gh

| Command                                                                                                         | Result                                    |
| --------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| `pr issue run release repo workflow label gist cache project`, then `view list checks diff status search watch` | runs                                      |
| `search`, `status`, `browse`, `auth status`                                                                     | runs                                      |
| other `auth`, group/action, or no command                                                                       | `gh auth`, `gh <group> <action>`, or `gh` |

A `gh with a computed argument` is judged. `gh api` identifies one literal
endpoint, consumes the method (`-X`, `--method`) and raw fields (`-f`,
`--raw-field`), then determines the request. A REST path can include a literal
query string. `GET` runs with or without raw query fields. `HEAD` runs without
fields; fields on `HEAD` give `gh api HEAD sends a body`. Without a method, a
raw field implies `POST` (`gh api <METHOD>`). Unsupported options, indirect
inputs, conflicting methods or an ambiguous endpoint give `unrecognized gh api
request`.

The literal `graphql` endpoint requires exactly one raw `query` field starting
with the `query` keyword or `{`, no method override, no operation selector and
no other source of fields. Otherwise it gives `unrecognized GraphQL operation`.
An HTTP verb alone does not identify a GraphQL read.

### curl and wget

| Tool   | Recognized options                                                                                              |
| ------ | --------------------------------------------------------------------------------------------------------------- |
| `curl` | `-s --silent -S --show-error -f --fail -L --location -I --head -O --remote-name -X --request -o --output --url` |
| `wget` | `-q --quiet --spider --method -O --output-document -o --output-file`                                            |

A download takes one HTTP(S) URL and an implicit or explicit `GET` or `HEAD`.
Uploads, bodies, external configuration and insecure or unknown options give
`unrecognized <name> transfer`. Other reasons are `ambiguous download`,
`unrecognized download URL`, `unrecognized download method` and `<name> with a
computed argument`.

`curl -o` names the output; `-O` derives it from the URL. `wget -O` names the
output and `-o` names a separate log. Without `-O`, an ordinary `wget` derives a
file under the current directory. A known output goes to the write rule; a name
that cannot be derived gives `unknown download filename`.

### go

`go test`, `vet`, `build`, `fmt`, `list`, `version`, `doc`, and `go` alone run.
`go env` runs except with `-w` or `-u` (`go env -w`). `go mod` accepts download,
tidy, graph, why and verify. `go run` accepts a first non-flag operand starting
`./`, ending `.go` or equal to `.`. Otherwise: `go <cmd>`.

### make

A target matches
`^(all|build|test|lint|check|fmt|format|vet|docs|measure)(-[a-z0-9-]+)?$` and
ends in neither `-ui` nor `-live`. Flags and assignments are skipped; `-C`, `-f`
and `-j` take one value. All targets must match. Reasons are `make with a
computed argument`, `make <target>` and `make's default target`.

### npm, pnpm, yarn, bun, npx

Leading `--prefix`, `-C`, `--cwd` and their values, then flags, are skipped.

| Command                                                                                | Result |
| -------------------------------------------------------------------------------------- | ------ |
| `npx`, `exec` or `x` running `tsc eslint prettier vitest dprint`, or `playwright test` | runs   |
| `test`, `t`, `ci`, or `install` / `i` alone                                            | runs   |
| `run` or `run-script` with `test lint build check typecheck format fmt`                | runs   |
| Those script names alone, except under `npm`                                           | runs   |

Otherwise judged: `<name>`, `<name> <word>`, `<name> runs a package` or `<name>
installs a new package`.

### cargo and swift

`cargo` runs with a first argument of `test build check clippy fmt doc tree
metadata version`, and `swift` with `build test --version`. Anything else is
judged with `cargo <word>` or `swift <word>`, or `cargo` or `swift` alone.
