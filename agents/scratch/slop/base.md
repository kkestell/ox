# Slop hunt: internal/store, internal/config, internal/paths, internal/skills, internal/openrouter, internal/children, internal/fake, internal/jsonrpc, cmd/oxd, cmd/ox-mcp, cmd/ur

Area read in full: `internal/store/{store,store_test}.go`, `internal/config/{config,config_test}.go`,
`internal/config/default.json`, `internal/paths/paths.go`, `internal/skills/{skills,skills_test}.go`,
`internal/openrouter/{key,key_test,keychain_darwin,keychain_other}.go`, `internal/children/children.go`,
`internal/fake/fake.go`, `internal/jsonrpc/jsonrpc.go`, `cmd/oxd/{main,main_test,menubar}.go`,
`cmd/ox-mcp/{main,main_test}.go`, `cmd/ur/main.go`, plus the callers and Ox.app code needed to judge each
(`internal/server/{methods,mcp,create,session,history,title,server}.go`, `apple/Sources/OxKit/{Wire,NewSession}.swift`).

Session creation (#289/#260) and issues #364/#365 are skipped. Overlaps with open issues #325 and #320 are
listed at the end and not counted.

Quoted code keeps the lines that carry the finding; where a body is collapsed, `...` marks the elision.

`go run golang.org/x/tools/cmd/deadcode@latest ./...` reports nothing unreachable in this area except the whole
of `internal/fake`, which is the test harness every server test starts (38 `fake.Start` call sites); that is
not dead code.

---

## SLOP-BA-1

**Kind:** duplication (one rule decided in oxd and again in Ox.app)
**Where:** `internal/config/config.go:257-273` and `apple/Sources/OxKit/NewSession.swift:44-51`
**Claim:** "choosing a model keeps the effort when the model offers it, else takes the model's first effort,
else none" is implemented twice, once in Go for every session oxd creates or configures and once in Swift for
Ox.app's new-session form.

**Proof:**
```go
// internal/config/config.go:257-273
// Effort is the effort a session takes with model, given its current effort:
// current when model offers it, else model's first effort level, or empty
// for a model that has none.
func (h Harness) Effort(model, current string) string {
	for _, m := range h.Models {
		if m.ID != model { continue }
		if has(m.Efforts, current) { return current }
		if len(m.Efforts) > 0 { return m.Efforts[0].ID }
	}
	return ""
}
```
```swift
// apple/Sources/OxKit/NewSession.swift:44-51
// choose picks a harness's model. The effort stays when the new model
// offers it, else becomes the model's first, else empty.
public mutating func choose(harness: String, model: String, in catalog: Catalog) {
    self.harness = harness
    self.model = model
    let efforts = efforts(in: catalog)
    if !efforts.contains(where: { $0.id == effort }) { effort = efforts.first?.id ?? "" }
}
```
oxd already decides it for the request the app sends:
```
$ rg -n 'harness.Effort\(' internal/server
internal/server/create.go:310:		effort = harness.Effort(model, caller.settings.Effort)
internal/server/session.go:212:		if effort := harness.Effort(*patch.Model, sess.settings.Effort); effort != sess.settings.Effort {
```
The requirement is `docs/functional-requirements.md:198` ("Effort across models"). A change to the rule
(a model's default effort, say) has to be made in both languages, and the app's copy sends a session/create
whose effort the same rule already covers.

**Removable:** ~3 lines in `NewSession.swift` plus the Swift test that pins `choose`; ~10 if the form sends no
effort and lets oxd choose.

---

## SLOP-BA-2

**Kind:** duplication, and the defensive half in Ox.app
**Where:** `internal/config/config.go:180-182` and `apple/Sources/OxKit/Wire.swift:598,604`
**Claim:** oxd normalises a model with no effort levels to an empty `efforts` list "which is how it is served",
and Ox.app independently decodes a missing or null `efforts` as `[]`, so the Swift fallback handles a catalog
oxd never serves.

**Proof:**
```go
// internal/config/config.go:180-182
		if m.Efforts == nil {
			m.Efforts = []Option{}
		}
```
```swift
// apple/Sources/OxKit/Wire.swift:598-605
    enum CodingKeys: String, CodingKey { case id, name, efforts }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = try c.decode(String.self, forKey: .name)
        efforts = try c.decodeIfPresent([Option].self, forKey: .efforts) ?? []
    }
```
`harness/list` serves `s.config.Harnesses` (`internal/server/methods.go:43-45`), every model of which has gone
through `check`, and the Go test pins that shape:
```
$ rg -n 'null' internal/config/config_test.go
265:	if data, _ := json.Marshal(cfg.Harnesses); strings.Contains(string(data), "null") {
266:		t.Errorf("a model without effort levels is served null: %s", data)
```
So `decodeIfPresent([Option].self, ...) ?? []` can only fire for a catalog Ox.app's own stand-in oxd
(`apple/macOS/test.py`) wrote, not for one from oxd.

**Removable:** ~5 lines in `Wire.swift` (the custom `init(from:)` and its `CodingKeys`), once `efforts` is a
required key both sides rely on.

---

## SLOP-BA-3

**Kind:** dead code in a test, hollow assertion
**Where:** `cmd/oxd/main_test.go:286-289`, `:290-308`, `:311-312`
**Claim:** `TestConfigOffersOnlyWhatHarnessesTake`'s `want` field is never set, so the message comparison that
uses it is dead and the table only asserts that `checkConfig` returned some error.

**Proof:**
```
$ rg -n "want string" cmd/oxd/main_test.go
104:	for _, c := range []struct{ given, want string }{
288:		want string
$ rg -n "want:" cmd/oxd/main_test.go
no matches
```
Every case literal passes `""` for it:
```go
// cmd/oxd/main_test.go:290-308
		"an effort level for a Claude model that takes none": {offeredClaude(
			config.Model{ID: "claude-haiku-4-5-20251001", Efforts: []config.Option{{ID: "low"}}},
		), ""},
		"a provider order on a Claude model": {offeredClaude(
			config.Model{ID: "claude-haiku-5-5", Providers: []string{"anthropic"}},
		), ""},
```
```go
// cmd/oxd/main_test.go:311-312
		if err == nil || c.want != "" && err.Error() != c.want {
			t.Errorf("%s: got %v, want an error %q", name, err, c.want)
```
`c.want != ""` is always true-to-false, so the condition is `err == nil`: a `checkConfig` that refused a
provider order with "unknown harness \"nope\"" would pass the "a provider order on a Claude model" case.

**Removable:** ~9 lines (the field, and one `, ""` per case).

---

## SLOP-BA-4

**Kind:** duplication
**Where:** `internal/store/store.go:445-469` and `473-496`
**Claim:** `UserPrompts` and `LatestEvents` are the same iterator body twice: query, `defer rows.Close`,
scan, `yield`, stop on false, `rows.Err` as a final yield, differing only in the SQL and the payload type.

**Proof:**
```go
// store.go:445-469
func (s *Store) UserPrompts(sessionID string) iter.Seq2[string, error] {
	return func(yield func(string, error) bool) {
		rows, err := s.db.Query(`SELECT coalesce(json_extract(data, '$.text'), '') FROM events WHERE session_id = ?
			AND ... ORDER BY id`, sessionID)
		if err != nil { yield("", err); return }
		defer rows.Close()
		for rows.Next() {
			var text string
			if err := rows.Scan(&text); err != nil { yield("", err); return }
			if !yield(text, nil) { return }
		}
		if err := rows.Err(); err != nil { yield("", err) }
	}
}
// store.go:473-496
func (s *Store) LatestEvents(sessionID, eventType string) iter.Seq2[[]byte, error] {
	return func(yield func([]byte, error) bool) {
		rows, err := s.db.Query(`SELECT data FROM events WHERE session_id = ?
			AND json_extract(data, '$.type') = ? ORDER BY id DESC`, sessionID, eventType)
		if err != nil { yield(nil, err); return }
		defer rows.Close()
		for rows.Next() {
			var data string
			if err := rows.Scan(&data); err != nil { yield(nil, err); return }
			if !yield([]byte(data), nil) { return }
		}
		if err := rows.Err(); err != nil { yield(nil, err) }
	}
}
```
The "caller makes no other store call until it stops" contract, which the single connection
(`db.SetMaxOpenConns(1)`, `store.go:185`) makes load-bearing, is also stated twice.

**Removable:** ~18 lines.

---

## SLOP-BA-5

**Kind:** duplication
**Where:** `internal/store/store.go:354-361`, `500-508`, `524-531`
**Claim:** "run one statement per item in a transaction" is written three times, for archived sessions,
added images, and deleted images.

**Proof:**
```go
// store.go:354-361 (SetArchived)
	return withTx(s.db, func(tx *sql.Tx) error {
		for _, id := range ids {
			if _, err := tx.Exec(query, id); err != nil { return err }
		}
		return nil
	})
// store.go:500-508 (AddImages)
	return withTx(s.db, func(tx *sql.Tx) error {
		for _, image := range images {
			if _, err := tx.Exec(`INSERT INTO images (id, session_id, mime_type, data) VALUES (?, ?, ?, ?)`,
				image.ID, sessionID, image.MimeType, image.Data); err != nil { return err }
		}
		return nil
	})
// store.go:524-531 (DeleteImages)
	return withTx(s.db, func(tx *sql.Tx) error {
		for _, id := range ids {
			if _, err := tx.Exec(`DELETE FROM images WHERE id = ?`, id); err != nil { return err }
		}
		return nil
	})
```

**Removable:** ~12 lines.

---

## SLOP-BA-6

**Kind:** duplication
**Where:** `internal/store/store.go:349-353` and `365-369`
**Claim:** `SetArchived` and `SetPinned` both build the same "a boolean flag is a row that exists" statement
from a bool, differing only in the table name and in looping over a list.

**Proof:**
```go
// store.go:349-353
func (s *Store) SetArchived(ids []string, archived bool) error {
	query := `DELETE FROM archived WHERE session_id = ?`
	if archived {
		query = `INSERT OR IGNORE INTO archived (session_id) VALUES (?)`
	}
// store.go:365-369
func (s *Store) SetPinned(id string, pinned bool) error {
	query := `DELETE FROM pinned WHERE session_id = ?`
	if pinned {
		query = `INSERT OR IGNORE INTO pinned (session_id) VALUES (?)`
	}
```
The same row-present-means-flag rule is in the schema (`store.go:114-119`) and read back by two
`a.session_id IS NOT NULL` / `p.session_id IS NOT NULL` columns (`store.go:224-225`).

**Removable:** ~6 lines, more with SLOP-BA-5's loop shared.

---

## SLOP-BA-7

**Kind:** defensive code for an impossible state
**Where:** `internal/skills/skills.go:74`
**Claim:** `len(lines) == 0` can never be true, because `strings.Split` returns at least one element.

**Proof:**
```go
// internal/skills/skills.go:73-76
	lines := strings.Split(strings.ReplaceAll(text, "\r\n", "\n"), "\n")
	if len(lines) == 0 || strings.TrimRight(lines[0], " \t") != "---" {
		return nil
	}
```
```
$ go run /tmp/splitchk.go
len(strings.Split("", "\n")) = 1
len(strings.Split("\n", "\n")) = 2
len(strings.Split("a", "\n")) = 1
len(strings.Split("\n\n", "\n")) = 3
```

**Removable:** 1 line.

---

## SLOP-BA-8

**Kind:** defensive code for a state Ox cannot create
**Where:** `internal/openrouter/keychain_darwin.go:114-116`
**Claim:** the zero-length-item branch of `Keychain.Get` cannot be reached through Ox, because the only caller
that writes the item refuses an empty key.

**Proof:**
```go
// keychain_darwin.go:113-117
	defer C.free(unsafe.Pointer(out))
	if length == 0 {
		return "", ErrNoKey
	}
	return C.GoStringN(out, C.int(length)), nil
```
```
$ rg -n 's\.openrouter\.' internal/server/methods.go
138:	_, err := s.openrouter.Get()
160:	if err := s.openrouter.Set(key); err != nil {
169:	if err := s.openrouter.Clear(); err != nil
$ rg -n -B4 'key is empty' internal/server/methods.go
155-	key := strings.TrimSpace(input.Key)
156-	if key == "" {
157:		reply(invalidParams(id, "key is empty"))
```
The refusal and the Keychain branch arrived in the same commit (`git log -S 'length == 0'
-- internal/openrouter/keychain_darwin.go` → `d554cc0`, which also adds `key is empty`), so no earlier Ox wrote
an empty item either. Only an item created outside Ox (`security add-generic-password -w ""`) reaches it.

**Removable:** 3 lines.

---

## SLOP-BA-9

**Kind:** inconsistent names (one concept under three names)
**Where:** `internal/fake/fake.go:28,45,111-113,172` vs `internal/claude/agent.go:37`, `internal/ur/agent.go:39`
**Claim:** the ID of the input whose turn is running is `turn` in Claude's and Ur's agents and `prompt` in the
fake, and the fake's `tick` carries it as `tick.prompt`.

**Proof:**
```
$ rg -n 'turn +string' internal/claude/agent.go internal/ur/agent.go
internal/claude/agent.go:37:	turn      string // the client input whose turn is running, until its result
internal/ur/agent.go:39:	turn         string           // the ID of the latest input ur took into its running turn
$ rg -n 'prompt string|type tick|a.prompt = input.MessageID' internal/fake/fake.go
45:type tick struct{ prompt string }
172:	a.prompt = input.MessageID
```
```go
// internal/fake/fake.go:28
	prompt   string          // the ID of the input whose turn is running
// internal/fake/fake.go:110-113
	case tick:
		if e.prompt != a.prompt {
			return // its prompt was interrupted
```
`prompt` is also the name of an input's text everywhere else (`agent.Update.Text`, `history.record`'s
`agent.UpdatePrompt`), so a reader of the fake reads `prompt` as text in one field and as an ID in the next.

**Removable:** 0 lines, 5 renames.

---

## SLOP-BA-10

**Kind:** stale comment (names one harness where any harness does it)
**Where:** `internal/store/store.go:41-43`
**Claim:** `Session.Creator`'s comment says the session whose *Claude* started this top-level session, but an Ur
session sets it too.

**Proof:**
```go
// store.go:41-43
	// Creator is the ID of the session whose Claude started this top-level
	// session, empty for one the user created or whose creator was deleted.
	// Fixed at creation.
```
```go
// internal/server/mcp.go:523-524 — called by whatever session runs the tool
	record := a.record
	record.Creator, record.Title = caller.id, title
```
The tool is offered to every session's forwarder, whatever its harness (`cmd/ox-mcp/main_test.go:295-299`
lists `create_top_level_session` for every session; `internal/ur/engine/mcp.go` lists the same oxd tools), and
`internal/server/mcp.go:505` only checks `s.checkStarterLocked(caller)`, not the caller's harness.

**Removable:** 0 lines, one word.

---

## SLOP-BA-11

**Kind:** duplication (one message, and one that misreports the failure)
**Where:** `cmd/ox-mcp/main.go:19-21` and `:29-31`
**Claim:** the "connect to oxd at %q" log line is written twice, and the second copy reports a failed *write*
as a failed connect.

**Proof:**
```go
// cmd/ox-mcp/main.go:19-31
	conn, err := net.Dial("unix", socket)
	if err != nil {
		log.Fatalf("connect to oxd at %q: %v", socket, err)
	}
	...
	if _, err := conn.Write(append(attach, '\n')); err != nil {
		log.Fatalf("connect to oxd at %q: %v", socket, err)
	}
```
The forwarder's own test only checks that stderr names the socket (`cmd/ox-mcp/main_test.go:364-370`), so the
second line's wrong verb is uncaught.

**Removable:** ~2 lines.

---

## SLOP-BA-12

**Kind:** over-engineering (a wrapper that adds nothing)
**Where:** `cmd/ox-mcp/main_test.go:131,137`
**Claim:** `itoa` re-implements `strconv.Itoa` by marshalling an int to JSON to compare against a decoded ID.

**Proof:**
```
$ rg -n 'itoa' cmd/ox-mcp/main_test.go
131:		if string(m.ID) == itoa(id) {
137:func itoa(n int) string { b, _ := json.Marshal(n); return string(b) }
```
`json.Marshal` of an `int` writes the decimal digits, which is what `strconv.Itoa` returns; the error it
discards cannot happen for an int.

**Removable:** 1 line (the function), 1 edited call.

---

## SLOP-BA-13

**Kind:** hollow test (duplicates another test's assertion)
**Where:** `internal/config/config_test.go:145-158` vs `:81-87`
**Claim:** `TestPermissionModesAreNotConfigured` asserts only that `DisallowUnknownFields` refuses an unknown
key, which `TestDefaultsMustBeConfiguredChoices` already asserts for `web_address`; the decoder does not
distinguish the two fields.

**Proof:**
```go
// config_test.go:81-87
	if err := os.WriteFile(path, []byte(`{`+harnesses+`,`+defaults+`,`+titling+`,"max_child_depth":2,"auto_park_minutes":5,"web_address":"localhost:8080"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := Load(path); err == nil || !strings.Contains(err.Error(), `unknown field "web_address"`) {
		t.Errorf("with web_address: got %v", err)
	}
// config_test.go:147-158
func TestPermissionModesAreNotConfigured(t *testing.T) {
	...
	if _, err := Load(path); err == nil || !strings.Contains(err.Error(), `unknown field "permission_modes"`) {
		t.Errorf("a configuration listing permission modes: got %v", err)
	}
}
```
Both go through `decoder.DisallowUnknownFields()` (`config.go:86`); neither field is known to any type the
decoder reads. Deleting the second test removes no coverage of `config`'s own rules.

**Removable:** ~13 lines.

---

## Not findings (checked, rejected)

- `byID[workspaceID]` at `store.go:249` dereferences a `*Workspace` with no nil check. That is the absence of
  a guard, not a guard for an impossible state, and the foreign key makes the map hit total.
- `internal/openrouter/keychain_other.go` (`//go:build !darwin`) is not dead: CI runs `make test` on
  `ubuntu-latest` (`.github/workflows/ci.yml`), which builds the package.
- `fake`'s `Approvals: []agent.Approval{}` (`fake.go:142`) and `store`'s `Sessions: []*Session{}` are the
  served JSON shape, not defensive code: `agent.Snapshot` is what clients decode, and `[]` versus `null` is a
  different message. `claude` and `ur` write the same non-nil slice.
- `cmd/ur/main.go` is 13 lines over `engine.Main`; that is the binary's entry point, not a wrapper with an
  alternative.
- `config.Harness.Command`'s and `ThinkingSummaries`'s `omitempty` are effective — `config.Harness` is served
  as `harness/list`'s `harnesses` (`internal/server/methods.go:43`) and the tags shape what a client sees.
  `Config.IPhonePort`'s `omitempty` (`config.go:34`) is inert because `Config` is only ever decoded, but it is
  one option on one tag, below the bar for a finding.
- `openrouter.Memory`'s mutex is not defensive: under `-openrouter-key-env` the same `Memory` is what
  `openrouter/set` and `openrouter/clear` write while Ur's and Auto's goroutines read it.
- `cmd/ox-mcp/main_test.go`'s `client`, `lines`, and `5 * time.Second` deadlines do not duplicate
  `internal/server/client_test.go` in a removable way: Go cannot import another package's `_test.go` helpers.
- `internal/config`'s `claude := name == "claude"` rule (`config.go:162-169`) and `cmd/oxd`'s capability
  checks (`checkConfig`, `main.go:259-282`) split validation between the file and the harnesses that exist,
  but each rule is decided in one place; the split is a design choice, not a copy.
- `store.SetTitle` inserting without an upsert beside `SetWorktreeBranch`'s upsert is an asymmetry, but both
  are called once per session by construction, so neither has a caller that reaches the other's case.
- No unexported function or type in the area is unused. A count of every unexported function name over
  `*.go` puts the least-used at two references (declaration and one call): `config.checkOptions`
  (`config.go:190`) and `jsonrpc.validID` (`jsonrpc.go:67`). Both were read and kept: `checkOptions` carries
  the per-list duplicate check that `addChoice` shares with the model loop, and `validID` carries the JSON-RPC
  rule with the note that `Unmarshal` already checked syntax. Neither is a wrapper that adds nothing.
  The fields that looked unused — `ArgumentHint`, `ThinkingSummaries`, `WorktreeBranch`, `MaxChildDepth`,
  `IPhonePort`, `ResumeToken` — are each read by a caller or decoded from their JSON tag.

## Already recorded, not counted

- Test setup copied across `internal/store/store_test.go`, `internal/config/config_test.go`,
  `cmd/oxd/main_test.go`, and `cmd/ox-mcp/main_test.go` (including the `load` shadowing at
  `config_test.go:248` and `TestIPhonePort`'s `encoding/json` rows): open issue #325.
- `cmd/ox-mcp/main_test.go:257-354` running server checks through the forwarder subprocess, and
  `TestMain`'s two ways to run `main()`: open issue #320 and #325.
