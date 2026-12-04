# Slop hunt: `internal/autocheck/` and `cmd/autoeval/`

Area read in full: `internal/autocheck/{autocheck,autocheck_test,model,model_test}.go`,
`cmd/autoeval/{main,main_test,rules}.go`; plus `internal/claude/approval.go`,
`internal/server/history.go`, `internal/ur/engine/{turn,conversation}.go`,
`apple/Sources/OxKit/ApprovalDraft.swift`, `docs/harnesses/claude-code.md`,
`docs/shell-rules.md`. No code changed. 16 findings, ~65 removable lines.

Parser facts used below are from probes against `mvdan.cc/sh/v3@v3.15.0`
(the version in `go.mod`), not from memory.

---

## SLOP-AU-1 — Defensive code for an impossible state

`internal/autocheck/autocheck.go:197-199`

`write`'s `word == nil` guard cannot be reached: every caller passes a word it
has already proven non-nil.

```go
func (c *checker) write(word *syntax.Word, what string) {
	if word == nil {
		return
	}
```

Proof, all five callers:

```
$ rg -n "\.write\(" internal/autocheck
autocheck.go:155:		c.write(r.Word, "redirect")
autocheck.go:452:				c.write(arg, "tee")
autocheck.go:459:				c.write(arg, name)
autocheck.go:533:		c.write(f, "sed -i")
autocheck.go:875:			c.write(args[i+1], name)
```

- `155` is reached only when `slices.Contains(writeOps, r.Op)`, and a probe of
  every write operator (`>`, `>>`, `<>`, `>|`, `&>`, `&>>`, `< >`, `{fd}>`,
  `<<`, `<<-`, `<<<`, `>&`, `<&`, `>&-`) shows `Word` non-nil in all cases —
  heredocs put the delimiter in `Word` and the body in `Hdoc`.
- `452`, `459`, `533` range over `args`, whose elements are `*syntax.Word`
  from the parser, never nil.
- `875` is behind `i+1 < len(args)`.

Removable: 3 lines.

---

## SLOP-AU-2 — Dead guard

`internal/autocheck/autocheck.go:229-231`

`tempPath`'s `len(word.Parts) == 0` guard cannot be reached from its only
caller, because a word with no parts resolves as a literal and never reaches
the guard.

```go
func (c *checker) tempPath(word *syntax.Word) bool {
	if len(word.Parts) == 0 {
		return false
	}
```

Proof:

```
$ rg -n "tempPath\(" internal/autocheck
autocheck.go:203:		if c.tempPath(word)
autocheck.go:228:func (c *checker) tempPath(word *syntax.Word) bool {
```

`203` sits inside `write`'s `if !ok {` branch, and `literal` returns `("", true)`
for a word with zero parts — its loop never runs and it returns `b.String(), true`.
So `!ok` is false for a zero-part word and `tempPath` is never called with one.

Removable: 3 lines.

---

## SLOP-AU-3 — Dead data (shadowed switch cases)

`internal/autocheck/autocheck.go:853`

Three entries of `httpWrites` can never be consulted: the earlier case in the
same switch always returns for them first.

```go
853: var httpWrites = set("-X --request -d --data ... -T --upload-file --post-data --post-file --method --body-data --body-file")
...
865:		case flag == "-X" || flag == "--request" || flag == "--method":
866:			if i+1 < len(args) {
867:				if m, _ := literal(args[i+1]); strings.EqualFold(m, "GET") || strings.EqualFold(m, "HEAD") {
868:					continue
869:				}
870:			}
871:			return Judge, name + " sends a " + flag
872:		case httpWrites[flag]:
```

`-X`, `--request`, and `--method` match the case at 865 unconditionally, so
`httpWrites["-X"]`, `["--request"]`, and `["--method"]` are unreachable.

Removable: 0 lines, 3 tokens.

---

## SLOP-AU-4 — Dead and duplicated entries in `readOnly`

`internal/autocheck/autocheck.go:408-412`

Three programs in `readOnly` are handled by earlier cases in `rule`, and one is
listed twice.

```
408: var readOnly = set(`ls cat head tail wc grep rg egrep fgrep pwd echo printf which type file stat du df
...
412: fd bat sw_vers otool nm file mdls lipo pbpaste mkdir touch`)
```

- `echo`, `printf`: `rule` returns at 424-428 for both (`prints a credential` or
  `Run`), before `if readOnly[name]` at 482.
- `sort`: `rule` returns at 442-448 for every `sort`, before line 482.
- `file` appears at line 408 and again at line 412 (probe over the set's tokens:
  `file 2`, the only duplicate).

Removable: 0 lines, 4 tokens.

---

## SLOP-AU-5 — Inconsistent name and false comment

`internal/autocheck/autocheck.go:407`

The comment says the set only reads, while it contains commands that create
files, change the shell, and wait.

```go
// readOnly programs only read files and print.
var readOnly = set(`ls cat head tail ... mktemp ... wait set shift read exit return ... mkdir touch`)
```

`mkdir`, `touch`, `mktemp`, `wait`, `set`, `shift`, `exit`, `return`, and
`sleep` are in the set. `docs/shell-rules.md` names this group "Read-only and
local", so the doc and the identifier disagree on the same concept.

Removable: 1 line (correct the comment; the identifier is the second place the
same fact is stated).

---

## SLOP-AU-6 — Duplicated check within one function

`internal/autocheck/autocheck.go:390-398`

`env`'s case checks for an empty remainder twice.

```go
390:		if len(rest) == 0 {
391:			return nil
392:		}
393:	default:
394:		return nil
395:	}
396:	if len(rest) == 0 {
397:		return nil
398	}
```

The `env` case's check is redundant: control leaving the switch reaches the
same check three lines later with the same `rest`.

Removable: 3 lines.

---

## SLOP-AU-7 — Same loop written twice

`internal/autocheck/autocheck.go:249-257` and `261-278`

The "is this path this root or below it" loop is written twice, once per
function.

```go
251:	for _, root := range tempRoots {
252:		if path == root || strings.HasPrefix(path, root+"/") {
253:			return true
254:		}
255:	}
...
272:	for _, root := range append([]string{c.dir}, tempRoots...) {
273:		if path == root || strings.HasPrefix(path, root+"/") {
274:			return true
275:		}
276:	}
```

`inTemp` is only ever called to answer "in a temporary root" (`173`), which
`inRoots` with `c.dir` replaced by the roots set would answer. One helper
`under(path string, roots ...string) bool` replaces both loops.

Removable: ~4 lines.

---

## SLOP-AU-8 — Defensive check for a state JSON cannot produce

`internal/autocheck/model.go:195`

`math.IsNaN` can never be true for a value produced by `json.Unmarshal` into
`float64`.

```go
195:		if !ok || a.Noul == nil || math.IsNaN(*a.Noul) {
```

Proof (probe run against `encoding/json`):

```
{"n":NaN}        err=invalid character 'N' looking for beginning of value nan=false
{"n":1e999}      err=json: cannot unmarshal number 1e999 into Go struct field .n of type float64 nan=false
{"n":"NaN"}      err=json: cannot unmarshal string into Go struct field .n of type float64 nan=false
```

The only source of `*a.Noul` is the `json.Unmarshal` at 189, so the NaN branch
belongs to a state the code that fills the field rules out. `math` is imported
only for this line.

Removable: 2 lines (the condition and the `math` import).

---

## SLOP-AU-9 — Function written twice

`internal/autocheck/model.go:228-233` and `cmd/autoeval/main.go:385-390`

`clip` is byte-for-byte the same function in both packages.

```go
// internal/autocheck/model.go
func clip(s string, n int) string {
	if len(s) > n {
		return s[:n] + " …[truncated]"
	}
	return s
}

// cmd/autoeval/main.go
func clip(s string, n int) string {
	if len(s) > n {
		return s[:n] + " …[truncated]"
	}
	return s
}
```

`cmd/autoeval` already imports `autocheck`, so one copy serves both.

Removable: 6 lines.

---

## SLOP-AU-10 — Same "add what is new" loop twice

`cmd/autoeval/main.go:157-161,172-176` and `193-197,198-203`

`mine` and `merge` each build the same ID set and append only unknown calls.

```go
// mine
157:	known := map[string]bool{}
158:	for _, c := range calls {
159:		known[c.ID] = true
160:	}
...
172:				if !known[c.ID] {
173:					known[c.ID] = true
174:					calls = append(calls, c)
175:				}

// merge
193:	known := map[string]bool{}
194:	for _, c := range calls {
195:		known[c.ID] = true
196:	}
...
199:		if !known[c.ID] {
200:			known[c.ID] = true
201:			calls = append(calls, c)
202:		}
```

`merge`'s `before := len(calls)` and `logTotals` tail repeat too. One
`addCalls(calls, more []Call, keep func(Call) bool) ([]Call, int)` removes both.

Removable: ~6 lines.

---

## SLOP-AU-11 — Fields written and stored, never read

`cmd/autoeval/main.go:49` and `61`

`Call.Session` and `Score.Cost` are populated and serialized, but nothing in
the repository reads either.

```
$ rg -n "\.Session|\.Cost" cmd/autoeval
(no matches)
```

They are only written positionally or by key (`Session: filepath.Base(path)` at
329, `Score{c.ID, model, autocheck.PromptVersion(), answers, cost}` at 464).
Confidence: low — both are provenance in a data file a person may sum by hand;
the code itself never uses them. `Cost` is also the only record of spend per
call, so the honest fix may be to use it (`score` could resume under `-cap`
without re-spending) rather than delete it.

Removable: 2 lines.

---

## SLOP-AU-12 — Entry for a tool that does not exist

`internal/autocheck/model.go:206`

`readOnlyTools["LS"]` names no tool Claude Code offers, so it never matches a
real call.

```
$ rg -n '`LS' docs/harnesses/claude-code.md
(no matches)
$ rg -n --fixed-strings '"LS"' --glob '!agents/**' .
./internal/autocheck/model.go:206:	"Read": true, "Grep": true, "Glob": true, "LS": true, "TodoWrite": true,
```

`docs/harnesses/claude-code.md` §13 lists the built-in tool names for 2.1.319
and has no `LS`; every other entry in `readOnlyTools` (`Read`, `Grep`, `Glob`,
`TodoWrite`, `ToolSearch`, `TaskGet`, `TaskList`, `view_image`) appears there or
in Ox's `shell` tools.

Removable: 0 lines, 1 token.

---

## SLOP-AU-13 — Hollow test: the timeout it is named for is never exercised

`internal/autocheck/model_test.go:112-128`

`TestDeciderGivesUpOnSilence` passes its own 50 ms context and asserts that
`net/http` honors it; `autocheck.Timeout`, the behavior the test name claims,
is never used by any test.

```go
122:	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
...
125:	if runs || !errors.Is(err, context.DeadlineExceeded) {
```

```
$ rg -n "\bTimeout\b" internal/autocheck cmd/autoeval
internal/autocheck/model.go:128:	Timeout      = 10 * time.Second
internal/autocheck/model.go:140:// key and a reply that takes longer than Timeout, returns false with the
internal/autocheck/model.go:147:	ctx, cancel := context.WithTimeout(ctx, Timeout)
```

The assertion restates a guarantee the dependency documents (a request returns
when its context ends), while the deadline that `Decider.Runs` sets itself is
untested; a caller context with no deadline would never see the 10 s limit end.

Removable: 17 lines, or rewrite against a slow `Decider.URL` with a caller
context that has no deadline.

---

## SLOP-AU-14 — Retry for a failure with no reproduction

`cmd/autoeval/main.go:452-456`

`score` retries any error three times, including permanent ones (a bad key
answers 401 every time) and errors that already cost money.

```go
452:				for range 3 {
453:					if answers, cost, err = autocheck.Score(context.Background(), autocheck.DecisionsURL, key, model, s); err == nil {
454:						break
455:					}
456:				}
```

`AGENTS.md` asks for retries only when a current requirement earns them; here
the loop has no backoff, no error classification, no test, and no note saying
which failure it was written for. It also spends money on each attempt while
`spent` only counts the last attempt's cost (457).

Removable: 5 lines.

---

## SLOP-AU-15 — Same computation run twice per call

`cmd/autoeval/main.go:494` and `555`

`report` checks every call, then hands the same calls to `pipeline`, which
checks them again — the same parse and the same rule decision twice per call.

```go
494:		r := autocheck.Check(c.Command, c.Dir)
...
555:		switch autocheck.Check(c.Command, c.Dir).Verdict {
```

The `report` run at `main.go:121` therefore pays for `Check` twice per call on
a dataset that holds every Bash call in the user's history. Passing the
verdicts — or a slice of them — makes the rule decision once, in one place.

Removable: ~8 lines (a `[]Result` computed once and passed to both).

---

## SLOP-AU-16 — Same constant pair in two packages (outside my area)

`internal/server/history.go:83-86` and `internal/ur/engine/conversation.go:156-159`

Found from `autocheck.Situation`'s callers, not from the files I own; recorded
here so it is not lost if no other area covers it.

```go
// internal/server/history.go
83: const (
84:	recentMessages = 3
85:	recentActions  = 5
86: )

// internal/ur/engine/conversation.go
156: const (
157:	recentMessages = 3
158:	recentActions  = 5
159: )
```

"How many messages and actions the decision model sees" is one fact kept in two
packages, so the two harnesses can drift and give the same model different
inputs.

Removable: ~8 lines (one exported pair in `autocheck` beside `Situation`).

---

## Checked and rejected

- `Verdict`'s `"unknown"` fallback (`autocheck.go:43`): `.golangci.yml` enables
  the `exhaustive` linter, which requires a default; and a Go switch needs a
  trailing return regardless.
- `assigns`' `a.Name == nil` and `a.Value == nil` guards
  (`autocheck.go:164,170`): reachable — a probe of `declare -a x`, `export =`,
  `declare $x`, and `x=` produces assigns with a nil `Name` and/or `Value`.
- `visit`'s `len(n.Args) > 0` guard (`autocheck.go:97`) and `pipe`'s
  `len(call.Args) > 0` (`110,120`): reachable — `x=` and `x=""` parse as a
  `CallExpr` with zero args.
- `ActionText`'s `shell.Command == nil` check (`model.go:221`): reachable — the
  `Edit` test case is a tool input with no `command`.
- `writeJSONL`'s temp-file-and-rename (`main.go:694-714`): the comment at 151-152
  says Claude Code deletes transcripts, so a partial rewrite loses calls the
  dataset can never mine again. The cost is earned.
- The `readOnly` set versus the `tsc, gofmt, ...` case (`autocheck.go:477`):
  `docs/shell-rules.md` keeps them in two separate tables, so the code's split
  matches the document.
- No narrating comments in the area (`rg -n "//.*\b(now|previously|no longer|used to)\b" -i internal/autocheck cmd/autoeval` → no matches).
