# Slop hunt: `internal/server/` sessions

Area read in full: `internal/server/{session,create,archive,history,title,transcript,server}.go`,
plus their callers (`methods.go`, `mcp.go`, `report.go`, `worktree.go`), their tests
(`history_test.go`, `lifecycle_test.go`, `methods_test.go`, `worktree_test.go`,
`live_test.go`, `mcp_test.go`), `internal/store/store.go`, and the Ox.app side
(`apple/Sources/OxKit/Wire.swift`, `Store.swift`). No code changed. 6 findings,
~13 removable lines.

Dead code was searched for mechanically as well as by hand: `golangci-lint run
--enable-only unused,staticcheck ./internal/server/...` and `--enable-only
unparam ./internal/server/...` both report `0 issues`, and every declaration in
the seven files has a caller (each `func`/`type`/`const`/field was checked). No
dead declaration was found; every finding below is a structural one.

Excluded per the brief: #289, #260, #364, #365 (session creation with its first
prompt, delete's order against archive's, and client-minted message IDs).

---

## SLOP-SS-1 — Duplication: one rule decided at four call sites

`internal/server/session.go:372-376`, `internal/server/session.go:420`,
`internal/server/session.go:476`, `internal/server/archive.go:36-37`,
`internal/server/archive.go:91`

`sess.stop()` only works while the session has an agent (`parked()` dereferences
`sess.agent.Reaped()`), and every caller but one spells out the guard itself.

```go
// stop ends the agent at once; its process exits in the background.
func (sess *session) stop() {
	sess.agent.Stop()
	sess.parked()
}
```

```
$ rg -n -B1 "sess\.stop\(\)" internal/server/archive.go internal/server/session.go
internal/server/archive.go-36-		if <-release && sess.agent != nil {
internal/server/archive.go:37:			sess.stop()
--
internal/server/archive.go-91-	if err == nil && sess.agent != nil {
internal/server/archive.go:92:		sess.stop()
--
internal/server/session.go-126-			sess.parkTimer = nil
internal/server/session.go:127:			sess.stop()
--
internal/server/session.go-420-	if sess.agent != nil {
internal/server/session.go:421:		sess.stop()
--
internal/server/session.go-476-	if sess.agent != nil {
internal/server/session.go:477:		sess.stop()
```

Four of the five callers guard `sess.agent != nil`; the fifth (`session.go:127`)
is inside `case <-park`, which only fires for a timer armed while an agent
existed. AGENTS.md: the case belongs to the state's owner. `stop` should answer
"nothing to stop" itself, and the four guards go.

Estimated removal: 3 lines.

---

## SLOP-SS-2 — Duplication: one heading, two formats

`internal/server/transcript.go:82-90` vs `internal/server/report.go:215-218`
and `report.go:228`

A message from another session, and a set of session reports, are each rendered
twice: once into the text an agent reads as input, once into `read_session`'s
page, with the label and the ID in opposite positions.

`transcript.go`:

```go
			lines := []string{fmt.Sprintf("[%s] Reports:", when)}
			for _, r := range u.Reports {
				lines = append(lines, fmt.Sprintf("%s (%s): %s", r.FromLabel, r.From, r.Text))
			}
...
			return fmt.Sprintf("[%s] Message from %s (%s): %s", when, u.FromLabel, u.From, u.Text), true
```

`report.go`:

```go
// messageHeading names the sending session at the head of a message's input.
func messageHeading(from, label string) string {
	return fmt.Sprintf("Message from Ox session %s (\"%s\")", from, label)
}
...
		fmt.Fprintf(&b, "\n\nSession %s (\"%s\"):\n%s", r.From, r.FromLabel, r.Text)
```

`history.go:107` already routes the input side through `messageHeading`; a
transcript reader gets `Message from Planner (aBc…)` where an agent gets
`Message from Ox session aBc… ("Planner")`, and reports get `Planner (aBc…):`
against `Session aBc… ("Planner"):`. One heading function should serve both.

Estimated removal: 2 lines.

---

## SLOP-SS-3 — Duplication: the ancestor walk written twice

`internal/server/server.go:279-295`

```go
func (s *Server) depthLocked(sess *session) int {
	depth := 0
	for sess.child != nil {
		sess = s.sessions[sess.child.ParentID]
		depth++
	}
	return depth
}

// topLocked is sess's top-level ancestor, or sess itself when it is
// top-level. sess must be a member, as for depthLocked. The caller holds s.mu.
func (s *Server) topLocked(sess *session) *session {
	for sess.child != nil {
		sess = s.sessions[sess.child.ParentID]
	}
	return sess
}
```

`depthLocked` is `len(ancestors(sess))-1` and `topLocked` is the last of the
same chain; the loop over `s.sessions[sess.child.ParentID]` exists twice, and
`depthLocked`'s doc only repeats the membership precondition by pointing at
itself ("as for depthLocked").

Callers:

```
$ rg -n "depthLocked|topLocked" internal/server/*.go | grep -v _test
internal/server/create.go:257:	if s.depthLocked(parent) >= s.config.MaxChildDepth {
internal/server/create.go:261:		if owner := s.worktreeOwnerLocked(physical); owner != nil && owner != s.topLocked(parent) {
internal/server/server.go:275:// depthLocked is the number of sess's ancestors. Every ancestor is a member
internal/server/server.go:279:func (s *Server) depthLocked(sess *session) int {
internal/server/server.go:288:// topLocked is sess's top-level ancestor, or sess itself when it is
internal/server/server.go:289:// top-level. sess must be a member, as for depthLocked. The caller holds s.mu.
internal/server/server.go:290:func (s *Server) topLocked(sess *session) *session {
internal/server/session.go:354:	top := s.topLocked(sess)
```

Estimated removal: 5 lines.

---

## SLOP-SS-4 — Inconsistent names: one value is both "label" and "title"

`internal/server/title.go:48-58` and `title.go:123-131`; `methods.go:323`;
`internal/store/store.go:334-335`

What a session is shown by is `label` on the wire, in `labelLocked`,
`broadcastLabelLocked`, `session/labeled`, `list_sessions` and `sessionInfo`,
and `title` in the session, the store, and the titling model. `labelLocked`
returns the child's `Title` or the generated `sess.title`, so one value has two
names in the same function's body:

```go
func (sess *session) labelLocked() string {
	switch {
	case sess.child != nil:
		return sess.child.Title
	case sess.title != "":
		return sess.title
	case sess.firstLine != "":
		return sess.firstLine
	}
	return sess.id[:8]
}
```

```
$ rg -n '"session/labeled"|Label +string|sess.title|sess.firstLine' internal/server/*.go | grep -v _test
internal/server/title.go:52:	case sess.title != "":
internal/server/title.go:53:		return sess.title
internal/server/title.go:54:	case sess.firstLine != "":
internal/server/title.go:55:		return sess.firstLine
internal/server/title.go:63:	sess.server.broadcast("session/labeled", struct {
internal/server/title.go:65:		Label     string `json:"label"`
internal/server/methods.go:323:	Label     string       `json:"label"`
internal/server/mcp.go:275:		Label     string `json:"label"`

$ rg -n "SetTitle|func .*Title" internal/store/store.go
334:// SetTitle stores a top-level session's generated title.
335:func (s *Store) SetTitle(sessionID, title string) error {
```

`session.go:58` also names a field `firstLine` while `title.go:16` names the
package function `firstLine(text)`, which `newSession` (`session.go:89`)
shadows with a parameter of the same name.

Estimated removal: 0 lines (a rename; ~10 identifiers change).

---

## SLOP-SS-5 — Hollow test: the same assertion twice, reported with the wrong entry

`internal/server/history_test.go:65-67` repeats `history_test.go:42`, and its
failure message prints `entries[1].Time` while it tested `entries[2].Time`.

```go
	if len(entries) != 3 || entries[1].Text != "Greet them." || entries[2].Text != "hello" || !entries[2].Time.Equal(replyStarted) {
...
	if !entries[2].Time.Equal(replyStarted) {
		t.Fatalf("merged text is not timed by its first fragment: %v", entries[1].Time)
	}
```

Between the two, more updates are recorded and `entries` is re-read, but on the
second read index 2 is still the merged `text_delta:hello` entry, so the second
check asserts the fact the first already asserted (the test's own `want` string
at `:62` pins the same entry). Nothing is lost by deleting it; what it does add
is a message that names the wrong entry.

Estimated removal: 3 lines.

---

## SLOP-SS-6 — Narrating comment: the list of what a transcript hides is wrong

`internal/server/transcript.go:75-76`

```go
// renderEntry renders a history update as one transcript entry; tool results
// and parking are not shown.
```

`history.record` (`history.go:22-25`) persists `tool_result`, `parked`,
`reasoning_delta` and `usage`; `renderEntry`'s cases (`transcript.go:79-113`)
are `prompt`, `text_delta`, `tool_use`, `result` and `exited`, so reasoning and
usage are dropped as silently as tool results. `history.entries` even goes out
of its way to join `reasoning_delta` fragments (`history.go:55-57,70-75`) for a
renderer that never prints them, which is the fact a reader of this comment
needs and is told the opposite of.

```
$ rg -n "case agent.Update" internal/server/transcript.go
80:	case agent.UpdatePrompt:
96:	case agent.UpdateTextDelta:
98:	case agent.UpdateToolUse:
107:	case agent.UpdateResult:
112:	case agent.UpdateExited:
```

No case matches `agent.UpdateReasoningDelta` or `agent.UpdateUsage`.

Estimated removal: 0 lines; the comment names all four kinds instead of two.
