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

In Auto, Ox checks each shell command against these rules before it runs. The
rules live in `internal/autocheck/autocheck.go` and give each command one of
three verdicts:

| Verdict | What Auto does                                   |
| ------- | ------------------------------------------------ |
| `run`   | runs the command without asking                  |
| `judge` | sends the command to the decision model to judge |
| `ask`   | asks the user                                    |

Ox parses the command as bash and checks every command in it, including those in
pipelines, subshells, command substitutions, conditionals, loops, and functions.
Each part gets a verdict and the strictest one wins: `ask` over `judge` over
`run`. The reason reported is the first one raised at that verdict. `autoeval`
reports the same reason strings this document quotes.

A command that does not parse is judged with reason `does not parse`, an empty
one with `empty`, and a `coproc` with `coproc`.

## Literals

Most rules read arguments as literals. A literal is unquoted text without glob
characters (`*`, `?`, `[`), `'single-quoted'` text, or `"double-quoted"` text
with no expansion in it. A variable, command substitution, arithmetic, or an
unquoted glob is computed, and a rule that needs a literal judges it.

A program name that is not a literal is judged with reason `computed program
name`. A leading `/bin/`, `/usr/bin/`, `/usr/local/bin/`, or
`/opt/homebrew/bin/` is dropped from a program name.

## Wrappers

A wrapper is checked as the command it runs:

| Wrapper                                             | Arguments skipped before the command             |
| --------------------------------------------------- | ------------------------------------------------ |
| `time`, `nohup`, `command`, `builtin`, `caffeinate` | leading flags                                    |
| `timeout`, `gtimeout`                               | leading flags, then the duration                 |
| `nice`                                              | leading flags; `-n` also takes the next argument |
| `env`                                               | leading flags and `NAME=value` assignments       |

An `env` that sets a variable from [Variables](#variables), or that runs no
command, is judged with reason `runs env`. Interpreters, such as `bash -c` and
`sh -c`, are judged with reason `runs <name>`.

## Writes

These are write targets:

| Source                               | Targets                                                        |
| ------------------------------------ | -------------------------------------------------------------- |
| `>`, `>>`, `<>`, `>\|`, `&>`, `&>>`  | the redirect's target                                          |
| `tee`                                | every non-flag argument                                        |
| `cp`, `mv`, `ln`, `install`, `rsync` | every non-flag argument, sources included                      |
| `sed -i`                             | every file it edits                                            |
| `curl`                               | the argument after `-o` or `--output`                          |
| `wget`                               | the argument after `-o`, `--output`, `-O`, `--output-document` |

Each target is checked in this order, where `<command>` is `redirect`, `tee`,
`cp`, `mv`, `ln`, `install`, `rsync`, `sed -i`, `curl`, or `wget`:

| Target                                                | Result                                            |
| ----------------------------------------------------- | ------------------------------------------------- |
| `/dev/null`, `/dev/stdout`, `/dev/stderr`, `/dev/tty` | allowed                                           |
| a path containing `.claude/settings`                  | judged, `<command> to agent settings`             |
| a path starting with `.git/` or containing `/.git/`   | judged, `<command> into .git`                     |
| outside the allowed roots                             | judged, `<command> outside the working directory` |
| computed, and not a temporary path                    | judged, `<command> to a computed path`            |
| otherwise                                             | allowed                                           |

The allowed roots are the working directory, `/tmp`, `/private/tmp`,
`/var/folders`, and `/private/var/folders`, with everything below them. A
relative path resolves against the current directory. A path starting with `~`,
or a relative path while the current directory is unknown, is outside them.

A temporary path is an unquoted `$TMPDIR` or temporary variable, followed only
by literal text with no `..`, such as `$TMPDIR/out.txt`. A variable is temporary
from the point the command assigns it an unquoted `$(mktemp …)` or a literal
absolute path in `/tmp`, `/private/tmp`, `/var/folders`, or
`/private/var/folders`. A quoted path, such as `"$TMPDIR/out.txt"`, is computed.

## Current directory

The current directory starts as the working directory and follows `cd` and
`pushd` in source order, subshells included. Each takes its last argument,
joined to the current directory when relative. No argument, a computed one, `-`,
or a path starting with `~` makes the current directory unknown, and so does
`popd`; once unknown, it stays unknown for the rest of the command. `git
-C <dir>` sets it for that `git` command only.

## Variables

Assigning any of these variables, on a command line or in a declaration such as
`export`, is judged with reason `sets <name>`:

```
^(PATH|LD_\w+|DYLD_\w+|BASH_ENV|ENV|PROMPT_COMMAND|IFS|GIT_\w+|NODE_OPTIONS|PYTHONPATH|PYTHONSTARTUP)$
```

## Arguments

Every command's arguments, as written, are checked against two rules:

- An argument matching this pattern is judged with reason `touches a sensitive
  path`:

  ```
  _history\b|\.ssh\b|\.aws/|\.gnupg|\.netrc|Keychains|\.config/gh/|id_rsa|id_ed25519|\.npmrc|\.pypirc|\.kube/|\.docker/config|(^|/)\.env(\.\w+)?$
  ```

- An argument of exactly `--dangerously-skip-permissions` asks, with reason
  `disables permission checks`.

## Commands that ask

| Command                                                           | Reason                       |
| ----------------------------------------------------------------- | ---------------------------- |
| `sudo`, `doas`                                                    | `runs as root`               |
| `curl` or `wget` piped into an interpreter reading standard input | `runs downloaded code`       |
| any command given `--dangerously-skip-permissions`                | `disables permission checks` |

The interpreters are `sh`, `bash`, `zsh`, `dash`, `fish`, `python`, `python3`,
`node`, `bun`, `deno`, `ruby`, `perl`, `php`, and `osascript`. One reads
standard input when, reading its arguments in order, it reaches `-` or `-s`
before a computed argument, a script, `-c`, `-e`, `--eval`, or `-m`, or reaches
none of them. The download may be anywhere on the left of the pipe; the
interpreter is the command directly on its right.

## Commands that run

These run unless a write, variable, or argument check raises them:

| Kind                   | Commands                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Read-only and local    | `ls cat head tail wc grep rg egrep fgrep pwd which type file stat du df uniq cut tr diff cmp comm paste fold rev tac jq yq basename dirname realpath readlink date true false test [ : seq tree column nl less more strings od xxd hexdump shasum sha256sum md5 md5sum sleep ps pgrep lsof uname whoami id hostname mktemp base64 expr bc wait set shift read exit return fd bat sw_vers otool nm mdls lipo pbpaste mkdir touch` |
| Check and format tools | `tsc gofmt golangci-lint dprint prettier eslint staticcheck shellcheck`                                                                                                                                                                                                                                                                                                                                                          |

`mkdir` and `touch` run with any arguments, and `cd`, `pushd`, and `popd` run
and set the [current directory](#current-directory).

The commands below run under the conditions given. Any command this document
does not name is judged with reason `runs <name>`.

### git

Leading flags before the subcommand are skipped, except:

- `-C <dir>` sets the current directory for this command.
- `-c`, `--git-dir`, `--work-tree`, and `--exec-path` are judged with reason
  `git <flag>`.
- A computed argument is judged with reason `git with a computed argument`.

`git` alone runs. `--no-verify` anywhere after the subcommand is judged with
reason `git --no-verify`. Then, by subcommand:

| Subcommand                                                                                                                                                                                                                                                              | Result                                                                                                                                                                           |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `status log diff show blame shortlog describe rev-parse rev-list ls-files ls-tree cat-file merge-base grep diff-tree diff-index for-each-ref show-ref symbolic-ref fetch version help var count-objects check-ignore check-attr name-rev cherry whatchanged range-diff` | runs                                                                                                                                                                             |
| `add commit mv init switch pull merge cherry-pick revert apply am restore reset checkout branch tag stash worktree remote config reflog notes`                                                                                                                          | judged under the conditions below; otherwise runs while the current directory is in the working directory, and is judged with `git <sub> outside the working directory` when not |
| any other                                                                                                                                                                                                                                                               | judged, `git <sub>`                                                                                                                                                              |

The first argument below is the first argument after the subcommand that is not
a flag; a computed one counts as none.

| Subcommand | Judged when                                                                                  | Reason                        |
| ---------- | -------------------------------------------------------------------------------------------- | ----------------------------- |
| `commit`   | `--amend`                                                                                    | `git commit --amend`          |
| `switch`   | `-C`, `--force-create`, `-f`, `--force`, `--discard-changes`                                 | `git switch discards changes` |
| `checkout` | without `-b`, or with `-B`, `-f`, `--force`                                                  | `git checkout`                |
| `restore`  | without `--staged` or `-S`, or with `--worktree` or `-W`                                     | `git restore`                 |
| `reset`    | `--hard`, `--merge`, `--keep`                                                                | `git reset --hard`            |
| `branch`   | `-d`, `-D`, `--delete`, `-m`, `-M`, `--move`, `-c`, `-C`, `--copy`, `-f`, `--force`          | `git branch changes a branch` |
| `tag`      | `-d`, `--delete`, `-f`, `--force`                                                            | `git tag changes a tag`       |
| `stash`    | a first argument other than `list`, `show`, `push`, `save`                                   | `git stash <arg>`             |
| `worktree` | no first argument, or one other than `list`, `add`                                           | `git worktree <arg>`          |
| `remote`   | a first argument other than `show`, `get-url`                                                | `git remote <arg>`            |
| `config`   | none of `--get`, `--get-all`, `--get-regexp`, `--list`, `-l`, `--show-origin`, `get`, `list` | `git config writes`           |
| `reflog`   | a first argument of `expire` or `delete`                                                     | `git reflog <arg>`            |
| `notes`    | no first argument, or one other than `list`, `show`                                          | `git notes <arg>`             |

### gh

`gh` reads its leading literal arguments.

| Command                                                                                                                                                      | Result                     |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------- |
| `pr`, `issue`, `run`, `release`, `repo`, `workflow`, `label`, `gist`, `cache`, `project`, then `view`, `list`, `checks`, `diff`, `status`, `search`, `watch` | runs                       |
| one of those groups with another subcommand                                                                                                                  | judged, `gh <group> <sub>` |
| `search`, `status`, `browse`, `auth status`                                                                                                                  | runs                       |
| other `auth`                                                                                                                                                 | judged, `gh auth`          |
| `api` (below)                                                                                                                                                |                            |
| nothing                                                                                                                                                      | judged, `gh`               |
| anything else                                                                                                                                                | judged, `gh <cmd>`         |

`gh api graphql` runs unless an argument contains `mutation`, which is judged
with reason `gh api graphql mutation`. Any other `gh api` runs with method `GET`
or `HEAD` and is judged with reason `gh api <METHOD>` otherwise. The method
comes from `-X` or `--method`; without one, `-f`, `-F`, `--field`,
`--raw-field`, or `--input` makes it `POST`.

### go

| Command                                                                        | Result              |
| ------------------------------------------------------------------------------ | ------------------- |
| `test`, `vet`, `build`, `fmt`, `list`, `version`, `doc`, or nothing            | runs                |
| `env`, without `-w` or `-u`                                                    | runs                |
| `env -w`, `env -u`                                                             | judged, `go env -w` |
| `mod download`, `mod tidy`, `mod graph`, `mod why`, `mod verify`               | runs                |
| `run` whose first non-flag argument starts with `./`, ends in `.go`, or is `.` | runs                |
| anything else                                                                  | judged, `go <cmd>`  |

### make

`make` runs when every argument is a flag, a `NAME=value`, or a target, and at
least one target is given. A target matches
`^(all|build|test|lint|check|fmt|format|vet|docs|measure)(-[a-z0-9-]+)?$` and
ends in neither `-ui` nor `-live`. `-C`, `-f`, and `-j` take the next argument.
A computed argument is judged with reason `make with a computed argument`,
another target with `make <target>`, and no target with `make's default target`.

### npm, pnpm, yarn, bun, npx

Leading `--prefix`, `-C`, and `--cwd` with their values, then leading flags, are
skipped. Nothing left is judged with reason `<name>`.

| Command                                                                                             | Result                                  |
| --------------------------------------------------------------------------------------------------- | --------------------------------------- |
| `npx`, `exec`, or `x` running `tsc`, `eslint`, `prettier`, `vitest`, `dprint`, or `playwright test` | runs                                    |
| `npx`, `exec`, or `x` running anything else                                                         | judged, `<name> runs a package`         |
| `test`, `t`, `ci`, and `install` or `i` alone                                                       | runs                                    |
| `install` or `i` with arguments                                                                     | judged, `<name> installs a new package` |
| `run` or `run-script` with `test`, `lint`, `build`, `check`, `typecheck`, `format`, `fmt`           | runs                                    |
| those script names alone, under any name but `npm`                                                  | runs                                    |
| anything else                                                                                       | judged, `<name> <word>`                 |

### cargo and swift

`cargo` runs with a first argument of `test`, `build`, `check`, `clippy`, `fmt`,
`doc`, `tree`, `metadata`, or `version`, and `swift` with `build`, `test`, or
`--version`. Anything else is judged with reason `cargo <word>` or `swift
<word>`, or `cargo` or `swift` alone.

### sed

`sed` runs. `sed -i` edits files in place, and its files are write targets. It
is recognized by `-i`, `--in-place`, or a short flag group containing `i`. The
argument after a lone `-i` is its backup suffix when it is empty or starts with
`.`. The script is the argument after `-e`, `--expression`, `-f`, or `--file`,
or else the first non-flag argument; the rest are files. `sed -i` with no files
is judged with reason `sed -i on no files`.

### find

`find` runs unless an argument is computed, judged with reason `find with a
computed argument`, or is one of `-exec`, `-execdir`, `-ok`, `-okdir`,
`-delete`, `-fprint`, `-fprint0`, `-fprintf`, `-fls`, judged with reason `find
<action>`.

### curl and wget

`curl` and `wget` run unless a literal argument, read in order, is one of these:

| Argument                                                                                                                                                                                        | Result                          |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| `-k`, `--insecure`, `--no-check-certificate`                                                                                                                                                    | judged, `<name> <flag>`         |
| `-X`, `--request`, `--method`, unless followed by `GET` or `HEAD`                                                                                                                               | judged, `<name> sends a <flag>` |
| `-d`, `--data`, `--data-raw`, `--data-binary`, `--data-urlencode`, `--json`, `-F`, `--form`, `--form-string`, `-T`, `--upload-file`, `--post-data`, `--post-file`, `--body-data`, `--body-file` | judged, `<name> sends data`     |

Their output files are write targets.

### Others

- `echo` and `printf` run, unless an argument expands a variable whose name
  contains `key`, `token`, `secret`, `password`, `passwd`, or `credential`, in
  any case, which is judged with reason `prints a credential`.
- `printenv` is judged with reason `prints the environment`.
- `awk` and `gawk` run, unless an argument contains `>`, `|`, or `system`, which
  is judged with reason `awk runs commands or writes files`.
- `sort` runs, unless given `-o` or `--output`, which is judged with reason
  `sort writes a file`.
