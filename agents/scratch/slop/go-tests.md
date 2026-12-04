# Slop hunt: every Go test file

Area read in full: all 31 `*_test.go` under `internal/` and `cmd/` (17,092
lines), including `internal/server/live_test.go`, and the production code a
test needed to judge it (`internal/server/{history,methods,archive,session,
worktree}.go`, `internal/claude/claude.go`, `internal/agent/tracker.go`). No
code changed. 11 findings, ~63 removable lines.

What was checked and came back clean, so a later hunt need not redo it:

- **Dead test helpers.** Every `func` in every test file has a caller:
  `rg -c -w <name> <dir>` gives more than 2 for each, so none is defined and
  unused. Only `itoa` (SLOP-GT-8) has exactly one caller.
- **Duplicate test functions.** Parsed all 430 test-file functions with
  `go/parser` and compared normalized bodies and per-function line sets: no
  identical pair, and no pair above 0.6 line similarity except the three
  `TestRefusesToStart*` (SLOP-GT-5).
- **Narrating comments.** `rg -n '^\s*//.*\b(now|previously|no longer|used
  to|anymore|regression|had been|was fixed)\b'` over every test file finds
  only statements of current behavior ("what the session now uses"), and a
  comment/next-line word-overlap scan finds none that restate the next line.
  Zero findings of this kind.
- **Dead struct fields.** An AST scan of every test package finds one field
  never read (`reply.Method`, SLOP-GT-7). It misses nothing else.
- **Hollow tests that wait for an event and assert on Ox's behavior.** The
  server, Claude, and Ur suites are full of these done right (`until`,
  `reportsTaken`, `startedIn`, `c.update(id, kind)`); they are not slop and
  are not listed.

---

## SLOP-GT-1 — Duplication, and one concept under two names

`internal/server/methods_test.go:1912-1921` and
`internal/server/mcp_test.go:1948-1954`

Two identical types in the same package wrap an agent so a test can hold its
`Reaped` channel closed, under two names.

```go
// internal/server/methods_test.go:1912
// gatedReap is an agent whose processes are reaped only once its gate is
// closed.
type gatedReap struct {
	agent.Agent
	gate <-chan struct{}
}

func (a gatedReap) Reaped() <-chan struct{} {
	return a.gate
}
```

```go
// internal/server/mcp_test.go:1948
// reapGateAgent reports its processes reaped when gate closes.
type reapGateAgent struct {
	agent.Agent
	gate <-chan struct{}
}

func (a reapGateAgent) Reaped() <-chan struct{} { return a.gate }
```

Callers: `methods_test.go:1931` `return gatedReap{a, gate}, err` and
`mcp_test.go:1807` `return reapGateAgent{a, gate}, nil`. Same package, same
field, same method body.

Removable: 7 lines (one copy, and its doc comment).

---

## SLOP-GT-2 — Dead code in a test table, and an assertion that can never fire

`cmd/oxd/main_test.go:286-314`

The table's `want` column is `""` in all seven rows, so half the failure
condition is dead and no row ever checks which error came back.

```go
	for name, c := range map[string]struct {
		cfg  *config.Config
		want string
	}{
		"an effort level for a Claude model that takes none": {offeredClaude(
			config.Model{ID: "claude-haiku-4-5-20251001", Efforts: []config.Option{{ID: "low"}}},
		), ""},
		...
	} {
		err := checkConfig(c.cfg, harnesses)
		if err == nil || c.want != "" && err.Error() != c.want {
			t.Errorf("%s: got %v, want an error %q", name, err, c.want)
		}
	}
```

With `c.want == ""` the condition reduces to `err == nil`: the test cannot
tell "model not configured" from "read Claude's models: timed out", and the
`%q` in the message always prints `""`. Either the column goes, or each row
names the error it expects, as `internal/config/config_test.go:162-187` does
for titling, where every row pairs its input with the whole message.

Removable: 9 lines if the column goes; it becomes a real check if the column
is filled.

---

## SLOP-GT-3 — Hollow test: the expected value is computed from the list the
production code builds from

`internal/claude/claude_test.go:510`

The test checks that `--settings` blanks every overridden variable, and
builds the list of variables from production's own `overrides` slice, which
is the same slice `flagSettings` fills the block from.

Test:

```go
// internal/claude/claude_test.go:510
for _, name := range append([]string{"ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL", "ANTHROPIC_DEFAULT_HAIKU_MODEL", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_EFFORT_LEVEL"}, overrides...) {
	if v, ok := settings.Env[name]; !ok || v != "" {
		t.Errorf("resume %v: --settings does not blank %s: %s", resume, name, args[j])
	}
}
```

Production:

```go
// internal/claude/claude.go:120-136
var flagSettings = func() string {
	env := map[string]string{}
	for _, name := range overrides {
		env[name] = ""
	}
	data, _ := json.Marshal(map[string]any{"crossSessionInbound": "refuse", "apiKeyHelper": "", "env": env})
	return string(data)
}()
```

The loop is tautological: it asserts that a map built from `overrides` has
the keys of `overrides`. Its only possible failure is `flagSettings` and
`overrides` drifting apart; it cannot catch a variable *missing* from
`overrides`, which is the regression that matters — a settings file's `env`
could then set `ANTHROPIC_MODEL` or `CLAUDE_CODE_USE_BEDROCK` and Ox would
never notice. `TestClaudeStartsWithOxsChoices` (`claude_test.go:387-392`)
covers the environment with a hardcoded list, but nothing covers the
settings-file `env` block that way.

Removable: 0 lines; the assertion must name the variables it expects rather
than reading `overrides`.

---

## SLOP-GT-4 — A branch that asserts nothing

`internal/server/live_test.go:1466-1477`

`reasoned` is computed from the transcript, and the only thing done with it
is a log line when it is false.

```go
	reasoned := false
	for _, m := range c.received(id) {
		var u agent.Update
		json.Unmarshal(m.Params, &u)
		if u.Type == "tool_use" {
			break
		}
		reasoned = reasoned || (u.Type == "reasoning_delta" && u.Text != "")
	}
	if !reasoned {
		t.Log("the model did not reason before its call, so its follow-up request returned no reasoning")
	}
```

The `if` cannot fail the test, so this is a twelve-line scan whose whole
effect is a note; the comment above it ("When the model reasoned before its
call, the follow-up request returned that reasoning, and the turn's success
shows OpenRouter accepted it") already explains why the assertion right
above, `if result := c.update(id, "result").Result; result.IsError`, is the
real check.

Removable: 14 lines, or 3 by keeping the scan and dropping the dead branch.

---

## SLOP-GT-5 — Duplication: the same daemon-start refusal written three times

`cmd/oxd/main_test.go:365`, `:393`, `:430`

`TestRefusesToStartWithoutForwarder`, `TestRefusesToStartWithoutUr`, and
`TestRefusesToStartWithoutClaude` differ only in which binaries are placed in
the directory and which message is expected; the setup, the timeout, and the
three assertions are copied.

```go
// cmd/oxd/main_test.go:367-389
	dir, err := os.MkdirTemp("", "oxd")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	socket := filepath.Join(dir, "oxd.sock")
	...
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	oxd := exec.CommandContext(ctx, os.Args[0], "-socket="+socket, "-db="+filepath.Join(dir, "ox.db"), "-config="+filepath.Join(dir, "none.json"))
	oxd.Env = append(os.Environ(), "OXD_TEST_MAIN=1")
	out, err := oxd.CombinedOutput()
	if ctx.Err() != nil {
		t.Fatalf("oxd started without ox-mcp:\n%s", out)
	}
	if err == nil || !strings.Contains(string(out), "ox-mcp") {
		t.Fatalf("oxd without ox-mcp: %v\n%s", err, out)
	}
	if _, err := os.Stat(socket); !errors.Is(err, fs.ErrNotExist) {
		t.Errorf("oxd without ox-mcp left its socket: %v", err)
	}
```

`:393-426` is the same block with `"ur not found beside oxd"`, and `:430-463`
with `"read Claude's models"`; only `:400-408` (copy the test binary to
`oxd` and `ox-mcp`) and `:441-445` (also write `ur`) differ in the fixture.

Removable: ~30 lines as one table of `{name, binaries, want}`.

---

## SLOP-GT-6 — Defensive structure for a state that cannot happen: `else`
after `t.Fatalf`

`internal/server/mcp_test.go:415-419`, `:420-424`, `:425-429`,
`internal/server/methods_test.go:1182-1186`

`t.Fatalf` calls `runtime.Goexit`, so nothing after it in the same block
runs; the `else` branches below are unreachable-as-written and each one
exists only to keep an assignment out of the failure path.

```go
// internal/server/mcp_test.go:415-419
	if child := createChild(map[string]string{"name": "other", "title": "Other", "message": "hi", "model": "n"}); child.Model != "n" || child.Effort != "medium" {
		t.Fatalf("a child on model n got %+v", child)
	} else {
		other = child.SessionID
	}
```

```go
// internal/server/methods_test.go:1182-1186
	if titling := nextAsk(); titling.text != strings.Repeat("é", titleInputRunes) {
		t.Fatalf("titling asked %d runes, not the long prompt's first %d", utf8.RuneCountInString(titling.text), titleInputRunes)
	} else {
		titling.reply <- reply{err: errors.New("titling failed")}
	}
```

Removable: ~8 lines (the `else` and two braces at each of four sites, with
the body moved after the `if`).

---

## SLOP-GT-7 — Dead field

`cmd/ox-mcp/main_test.go:53`

`reply.Method` is decoded and never read. `reply` is only ever a decode
target (`json.Unmarshal(scanner.Bytes(), &m)` at `:74`, `l.ch <-`), and every
read of a `.Method` in the package is on a `notice`, not a `reply`.

```go
type reply struct {
	ID     json.RawMessage `json:"id"`
	Method string          `json:"method"`
	Result json.RawMessage `json:"result"`
	...
```

```
$ rg -n '\.Method' cmd/ox-mcp
main_test.go:530: return n.Method == "session/update" && ...
main_test.go:676: return n.Method == "session/created" && ...
```

`n` at both lines is the `notice` passed to `watcher.next`
(`main_test.go:499`, `:528`), a different struct. ```
$ rg -n 'm\.Result|m\.Error|\.Error != nil' cmd/ox-mcp/main_test.go
188: if r.Error != nil {
634: if r.Error != nil || json.Unmarshal(r.Result, &created) != nil {
642: if r := p.call("session/send", ...); r.Error != nil {
```

A `reply` value is read only as `ID`, `Result`, and `Error`.

Removable: 1 line.

---

## SLOP-GT-8 — Over-engineering: a helper with one caller that adds nothing

`cmd/ox-mcp/main_test.go:137`

```go
func itoa(n int) string { b, _ := json.Marshal(n); return string(b) }
```

```go
// main_test.go:131
		if string(m.ID) == itoa(id) {
```

One caller, and its body is a slower `strconv.Itoa` with the error thrown
away (`strconv` is not otherwise imported in this file). An inline
`fmt.Sprint(id)` does the job; `fmt` is already imported.

Removable: 1 line.

---

## SLOP-GT-9 — Test asserts unexported state, not behavior

`internal/claude/configure_test.go:270`

```go
	a.Handle(controlTimeout{first})
	a.Handle(controlTimeout{"stale"})
	if _, configuring := a.phase.(*configuring); !configuring || len(reported) != 1 {
		t.Fatalf("a timeout for an acknowledged request stopped the configuration: %+v", reported)
	}
```

The behavior the test names — "a timeout for an acknowledged request did not
stop the configuration" — is observable from outside the type: the
configuration's `done` is not called, and the second request is still
acknowledgeable (this test goes on to assert exactly that at `:276-296`). The
type assertion pins `Agent.phase`'s concrete type into the test, so a
renamed or restructured phase type breaks a test about timeouts. Nothing else
in the claude suite reads `a.phase` (`rg -n 'a\.phase' internal/claude/*_test.go`
gives this line only).

Removable: 0 lines; the assertion should drop and leave `len(reported) != 1`.

---

## SLOP-GT-10 — A helper call used for its side effect under a filter that
means "nothing"

`internal/server/methods_test.go:184`

```go
		c.received("")
		if len(c.backlog) != 0 {
			t.Errorf("%s: a request without an ID was answered: %+v", name, c.backlog)
		}
```

`received(sessionID)` (`client_test.go:128-137`) drains the client and
collects notifications *for that session*; `""` is not a session ID, so the
call is a drain written as a query. The package has `c.drain()`
(`client_test.go:153`) for exactly this, and uses it correctly at
`methods_test.go:1900`. As written, the line reads as a check on a session
named "".

Removable: 0 lines; `c.drain()` makes the intent true.

---

## SLOP-GT-11 — The test's oracle restates oxd's refusal rules

`internal/server/lifecycle_test.go:629-651`

`TestLifecycle` predicts whether oxd accepts or refuses `session/destroy`,
`session/archive`, and `session/unarchive` with a hand-written copy of the
rules, in a different place from where oxd decides them.

```go
// internal/server/lifecycle_test.go:629
func (l *lifecycle) refusal(method string, target *lifecycleSession) string {
	switch method {
	case "session/destroy":
		if slices.ContainsFunc(l.sorted(), func(other *lifecycleSession) bool { return other.parent == target.id }) {
			return "session has child sessions"
		}
		if target.dirty {
			return "worktree has uncommitted changes"
		}
	case "session/archive":
		if l.busy(target) {
			return "session is busy"
		}
		...
	case "session/unarchive":
		if parent := l.sessions[target.parent]; parent != nil && parent.archived {
			return "parent session is archived"
		}
	}
	return ""
}
```

The rules it copies live in four other files:
`internal/server/session.go:412` (`errors.New("session has child sessions")`),
`internal/server/methods.go:196` (`session is busy` from `agent.ErrBusy`),
`internal/server/archive.go:159` (`parent session is archived`), and
`internal/server/worktree.go:280` (`worktree has uncommitted changes`).

This is the one finding I would not fix by deleting lines: a model-based test
needs an oracle written separately from the code. Its cost is drift — a rule
changed in oxd and not here makes the model wrong in the safe direction (the
test fails) unless the copy and the code are changed together, which is why
the refusal messages are quoted, not referenced. Recorded so the next reader
does not mistake it for an independent check of the rule itself: it checks
that oxd applies the rules, not that the rules are right.

Removable: 0 lines.
