# Slop hunt: internal/ur, internal/ur/engine, internal/ur/wire, cmd/ur

Area read in full: `cmd/ur/main.go`, `internal/ur/{agent,ask,harness}.go`,
`internal/ur/wire/wire.go`, `internal/ur/engine/{main,engine,conversation,turn,stream,shell,mcp,view_image,instructions}.go`,
`internal/ur/engine/{engine_test,shell_test}.go`, `internal/ur/ur_test.go` (2538 lines),
plus `internal/agent/tracker.go`, `internal/process/process.go`, `internal/claude/{ask,approval,instructions}.go`,
`internal/fake/fake.go`, `internal/autocheck/model.go` where needed to judge a finding.

Session creation (#289/#260) and issues #364/#365 are skipped.

---

## SLOP-UR-1

**Kind:** dead code (a case for a state that cannot arrive)
**Where:** `internal/ur/engine/engine.go:178-180`
**Claim:** `handle`'s `case inputEnded, forwarderExited:` never runs, because its only caller is the loop's
type switch, which takes both of those events before its `default` arm.

**Proof:**
```
$ rg -n 'e\.handle\(|handle\(ev' internal/ur/engine
internal/ur/engine/engine.go:147:				if err := e.handle(ev); err != nil {
internal/ur/engine/engine.go:158:func (e *engine) handle(ev event) error {
internal/ur/engine/engine_test.go:130:		err := e.handle(delta{turn: &turn{}, text: "late"})
internal/ur/engine/engine_test.go:138:		err := e.handle(streamed{turn: &turn{}, err: errors.New("context canceled")})
internal/ur/engine/engine_test.go:147:		err := e.handle(ran{turn: &turn{}, outcome: outcome{text: "Terminated by signal: 9", isError: true}})
```
The one production call sits in the `default` of the loop's switch, after both cases that stop ur:
```go
// engine.go:138-151
switch ev := ev.(type) {
case inputEnded:
	return ev.err
case forwarderExited:
	...
	return errors.New("ox-mcp exited")
default:
	if err := e.handle(ev); err != nil {
```
and `handle` itself says so:
```go
// engine.go:178-180
case inputEnded, forwarderExited:
	// The loop stops on these before it would handle them.
```
The tests call `handle` only with `delta`, `streamed`, and `ran`, so nothing reaches the case.

**Removable:** 3 lines (the case and its narrating comment).

---

## SLOP-UR-2

**Kind:** defensive code for an impossible state
**Where:** `internal/ur/engine/main.go:51`
**Claim:** `os.NewFile(3, "key")` never returns nil, so `if keyFile != nil` guards a value that cannot be nil;
reading an unopened fd 3 fails with an error that is already ignored, and ends at the same place.

**Proof:**
```go
// engine/main.go:49-55
keyFile := os.NewFile(3, "key")
var key []byte
if keyFile != nil {
	key, _ = io.ReadAll(keyFile)
	keyFile.Close()
}
return run(args, string(key), os.Stdin, os.Stdout, os.Stderr)
```
```
$ rg -n "func newFileFromNewFile" -A 4 /opt/homebrew/Cellar/go/1.27.4/libexec/src/os/file_unix.go
88:func newFileFromNewFile(fd uintptr, name string) *File {
89-	fdi := int(fd)
90-	if fdi < 0 {
91-		return nil
92-	}
```
The only nil return is for a negative descriptor, and the descriptor here is the constant 3. If fd 3 were
closed, `io.ReadAll` returns EBADF, which is discarded, and the key is empty, which `run` already reports
("no OpenRouter API key on fd 3", `engine_test.go:100`).

**Removable:** 2 lines (the `if` and one level of indentation).

---

## SLOP-UR-3

**Kind:** duplication (one rule decided in two places)
**Where:** `internal/ur/agent.go:330` against `internal/ur/agent.go:290-294`
**Claim:** `Stop` re-derives "idle" from `Tracker.State()` while every other caller takes `Agent.Idle()`'s
answer; ur never reports `background`, so the two spellings can only disagree by being edited apart.

**Proof:**
```go
// agent.go:327-334
func (a *Agent) Stop() {
	a.proc.Terminate(killAfter)
	reason := ""
	if a.tracker.State() != agent.StateIdle {
		reason = "stopped"
	}
	a.end(reason)
}
```
```go
// agent.go:290-294
// Idle is the tracker's: ur has reported idle and holds no input, and ur
// starts a turn only with an input.
func (a *Agent) Idle() bool {
	return a.tracker.Idle()
}
```
Every other caller takes the method:
```
$ rg -n "State\(\) !=|tracker.Idle\(\)|a.Idle\(\)" internal/ur/agent.go
279:	if a.exited || a.tracker.Idle() {
293:	return a.tracker.Idle()
303:	if !a.Idle() {
322:	return a.Idle()
330:	if a.tracker.State() != agent.StateIdle {
```
`background` cannot occur here: `Tracker.State` returns it only when `tasks > 0`, `SetTasks` is never called
in this package (`rg -n SetTasks internal/ur` → no matches), and `handle` accepts only three states:
```go
// agent.go:149-153
case agent.StateRunning, agent.StateRequiresAction, agent.StateIdle:
default:
	return fmt.Errorf("state %q", e.State)
```
So the rule is written twice and must be read twice to see it is the same.

**Removable:** 2 lines (`if !a.Idle() {` in place of the `State()` comparison).

---

## SLOP-UR-4

**Kind:** duplication (three copies of "the request's messages, minus/only the system message")
**Where:** `internal/ur/ur_test.go:323-344`, `internal/ur/ur_test.go:1127-1136`, `internal/ur/ur_test.go:1396-1405`
**Claim:** `field`, `messages`, and `systemMessages` each write the same loop over
`body["messages"]`, filtering on `role == "system"`; `field` and `systemMessages` are both derivable from
`messages`.

**Proof:**
```go
// ur_test.go:331-344
// field is the given field of each of a request's conversation messages that
// has it; the system message is not part of the conversation.
func field(body map[string]any, name string) []string {
	var values []string
	for _, m := range body["messages"].([]any) {
		if m.(map[string]any)["role"] == "system" {
			continue
		}
		if value, ok := m.(map[string]any)[name].(string); ok {
			values = append(values, value)
		}
	}
	return values
}
```
```go
// ur_test.go:1396-1405
// messages is a request's conversation messages, without the system message.
func messages(body map[string]any) []map[string]any {
	var ms []map[string]any
	for _, m := range body["messages"].([]any) {
		if m.(map[string]any)["role"] != "system" {
			ms = append(ms, m.(map[string]any))
		}
	}
	return ms
}
```
```go
// ur_test.go:1127-1136
// systemMessages is the content of each system message in a request.
func systemMessages(body map[string]any) []string {
	var values []string
	for _, m := range body["messages"].([]any) {
		if m := m.(map[string]any); m["role"] == "system" {
			values = append(values, m["content"].(string))
		}
	}
	return values
}
```
`field` can be `for _, m := range messages(body) { ... }`; `systemMessages` likewise (one system message,
`rg -c systemMessages internal/ur/ur_test.go` → 5 uses, all after asserting there is exactly one).

**Removable:** ~10 lines.

---

## SLOP-UR-5

**Kind:** duplication (byte-identical test helpers in two packages)
**Where:** `internal/ur/ur_test.go:2006-2026` = `internal/ur/engine/shell_test.go:31-51`;
`internal/ur/ur_test.go:1408-1420` = `internal/ur/engine/engine_test.go:23-35`
**Claim:** `gone` and `waitFile` are copied verbatim between the `ur` and `engine` test packages.

**Proof:**
```
$ diff <(sed -n '2006,2026p' internal/ur/ur_test.go) <(sed -n '31,51p' internal/ur/engine/shell_test.go) && echo "gone: identical"
gone: identical
$ diff <(sed -n '1408,1420p' internal/ur/ur_test.go) <(sed -n '23,35p' internal/ur/engine/engine_test.go)
(no output; only the doc comment's article differs: "waits for a command" vs "waits for the command")
```
Both copies of `gone` also carry the same comment ("A killed child is reaped by init once its parent shell
is gone; give it a moment."), so a change to the reaping rule has to be made twice.

**Removable:** ~36 duplicated lines; a shared helper package would spend ~20 lines to replace them, so the
net saving is small — the value is one copy of the rule, not the lines.

---

## SLOP-UR-6

**Kind:** duplication (one user-visible string written once per harness)
**Where:** `internal/ur/engine/turn.go:432`, `internal/claude/agent.go:308`, `internal/fake/fake.go:301`
**Claim:** the interrupted turn's result text, which the transcript and `internal/server/live_test.go` assert,
is a literal in all three harnesses with nothing tying them together.

**Proof:**
```
$ rg -n "\"Interrupted\"" --glob '!bin' -g '!.git' .
internal/fake/fake.go:301:		a.finish(agent.Result{Text: "Interrupted", IsError: true})
internal/claude/agent.go:308:		result.Text = "Interrupted"
internal/ur/engine/turn.go:432:		e.finish(agent.Result{Text: "Interrupted", IsError: true})
internal/server/live_test.go:628:		if u := l.c.update(a, "result"); !u.Result.IsError || u.Result.Text != "Interrupted" || u.MessageID != sent.MessageID {
internal/server/live_test.go:1496:	if result := c.update(id, "result").Result; !result.IsError || result.Text != "Interrupted" {
```
`internal/agent` already owns the shared instruction text (`Style`, `Sessions`), so the constant has a home.

**Removable:** 2 lines (one in each of the two harnesses that write the literal; the third stays as
`agent.Interrupted`).

---

## SLOP-UR-7

**Kind:** over-engineering (work on the normal path whose result is thrown away)
**Where:** `internal/ur/engine/turn.go:237`
**Claim:** `next` parses the call's arguments with `shown` and discards that result whenever parsing
succeeded, which is every well-formed call, so every tool call is unmarshalled twice for nothing.

**Proof:**
```go
// turn.go:236-241
	}
	shownInput, _ := shown(arguments)
	if err == nil {
		shownInput, _ = json.Marshal(parsed) // strings and integers always marshal
	}
	e.publish(agent.Update{Type: agent.UpdateToolUse, ToolUseID: p.call.ID, ToolName: name, Input: shownInput})
```
```go
// turn.go:314-320
func shown(arguments string) (json.RawMessage, bool) {
	var object map[string]json.RawMessage
	if json.Unmarshal([]byte(arguments), &object) != nil || object == nil {
		return json.RawMessage("{}"), false
	}
	return json.RawMessage(arguments), true
}
```
`shown`'s bool is discarded here and used only by `callOx` (`turn.go:340`). The two paths could be one
`if err != nil { shownInput, _ = shown(arguments) } else { shownInput, _ = json.Marshal(parsed) }`.

**Removable:** 1–2 lines, plus one wasted unmarshal per tool call.

---

## SLOP-UR-8

**Kind:** over-engineering (one fact in two places)
**Where:** `internal/ur/engine/mcp.go:28-29` (filled at `mcp.go:114-115`, read at `mcp.go:160` and `engine.go:290`)
**Claim:** `forwarder` keeps the tools' names and their definitions as two parallel slices built from the same
list, so a name without a definition is a state the type allows and nothing rules out.

**Proof:**
```go
// mcp.go:28-29
	definitions []json.RawMessage // the tools' function definitions, which every request offers
	names       []string          // the tools' names, which the model calls them by
```
```go
// mcp.go:109-116
	for _, tool := range list.Tools {
		// Strings and valid JSON always marshal.
		definition, _ := json.Marshal(map[string]any{"type": "function", "function": map[string]any{
			"name": tool.Name, "description": tool.Description, "parameters": tool.InputSchema,
		}})
		f.definitions = append(f.definitions, definition)
		f.names = append(f.names, tool.Name)
	}
```
```
$ rg -n "\.names|\.definitions" internal/ur/engine
internal/ur/engine/engine.go:290:		tools = append(tools, e.ox.definitions...)
internal/ur/engine/mcp.go:115:		f.names = append(f.names, tool.Name)
internal/ur/engine/mcp.go:160:	return f != nil && slices.Contains(f.names, name)
```
Two appends in one loop is the only thing keeping them in step. One slice of `{name, definition}` pairs would
let `offers` and `tools` read the same value.

**Removable:** ~3 lines net (the second field and second append), and it removes the mismatch state.

---

## Not findings (checked, rejected)

- `checkEfforts(model string, efforts []string)` ignores `model`, but `agent.Harness.CheckEfforts` has that
  signature (`internal/ur/harness.go:23`), so the parameter is not removable.
- `Agent.first` (`agent.go:184-189`) guards `Tracker.Take`/`DropFirst`, which index `t.queued[0]` unguarded
  (`internal/agent/tracker.go:80,93`); a ur that names the wrong input reaches it, and
  `ur_test.go:2059` drives that path. Not defensive.
- `forwarder.offers`'s nil-receiver check (`mcp.go:159-161`) is reached whenever ur runs without `-mcp`
  (`turn.go:220`).
- `Agent.approve`'s `e.turn != nil` / `onAnswered`'s `e.turn == nil` handle approvals and forwarder answers
  that arrive after an interrupt or stop (`ur_test.go:2151`).
- `provider.AllowFallbacks` (`stream.go:165`) is never assigned, but it exists to send
  `"allow_fallbacks": false`, which `ur_test.go:406` asserts; a field with one value is still the JSON shape.
- Per-harness dispatch of `autocheck`'s Run/Judge/Ask verdict (`turn.go:247-254` vs
  `internal/claude/approval.go:53-60`) is each harness mapping the verdict onto its own asynchronous flow,
  not one rule decided twice.
- No unexported function, type, constant, or field in the area is dead. A count of every unexported
  function name over `*.go` put the least-used at 3, and each of those was checked by hand (`callOx`,
  `finishError`, `onAnswered`, `onJudged`, `onRan`, `onStreamed`, `openConversation`, `parseViewImage`,
  `readImage`, `sseData`, `standInForwarder`, `startNext`, `statusError`); `isEvent` and `isStep` are marker
  methods for their sum types. The only dead code is SLOP-UR-1.
