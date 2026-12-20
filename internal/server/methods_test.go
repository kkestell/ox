package server

import (
	"bytes"
	"context"
	"crypto/tls"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"testing"
	"testing/synctest"
	"time"
	"unicode/utf8"

	"github.com/kkestell/ox/internal/agent"
	"github.com/kkestell/ox/internal/claude"
	"github.com/kkestell/ox/internal/config"
	"github.com/kkestell/ox/internal/fake"
	"github.com/kkestell/ox/internal/jsonrpc"
	"github.com/kkestell/ox/internal/openrouter"
	"github.com/kkestell/ox/internal/pairing"
	"github.com/kkestell/ox/internal/pairing/pairingtest"
	"github.com/kkestell/ox/internal/store"
)

func openStore(t *testing.T) *store.Store {
	t.Helper()
	st, err := store.Open(filepath.Join(t.TempDir(), "ox.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { st.Close() })
	return st
}

func answer(s *Server, line string) *jsonrpc.Response {
	request, invalid := jsonrpc.Parse([]byte(line))
	if invalid != nil {
		return invalid
	}
	responses := make(chan *jsonrpc.Response, 1)
	s.handle(func(r *jsonrpc.Response) { responses <- r }, request)
	return <-responses
}

// pairedServer serves st with a remote port: a pairing of its own, the name
// mac.local, and a loopback listener whose address it returns.
func pairedServer(t *testing.T, st *store.Store) (*Server, string) {
	t.Helper()
	port := uint16(8765)
	s, err := newServer(st, &config.Config{RemotePort: &port}, 0, nil, MCP{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	if s.pairing, err = pairing.Open(filepath.Join(t.TempDir(), "pairing.json")); err != nil {
		t.Fatal(err)
	}
	s.host = func() (string, error) { return "mac.local", nil }
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	served := make(chan error, 1)
	go func() { served <- s.ServeRemote(listener) }()
	t.Cleanup(func() {
		listener.Close()
		if err := <-served; err != nil {
			t.Error(err)
		}
	})
	return s, listener.Addr().String()
}

// pairingCode reads the code result holds, as remote/pairing and
// remote/unpair return it.
func pairingCode(t *testing.T, result json.RawMessage) pairingtest.Code {
	t.Helper()
	var reply struct{ Code string }
	if err := json.Unmarshal(result, &reply); err != nil {
		t.Fatal(err)
	}
	code, err := pairingtest.Parse(reply.Code)
	if err != nil {
		t.Fatalf("%s: %v", result, err)
	}
	return code
}

// A paired client works as a connection on the Unix socket does, apart from
// mcp/attach and the methods that show and replace the pairing.
func TestRemoteConnection(t *testing.T) {
	st := openStore(t)
	storeParked(t, st, t.TempDir(), &store.Session{ID: "remote-session", Harness: "fake"})
	s, address := pairedServer(t, st)
	local := connect(t, s)
	code := pairingCode(t, local.call("remote/pairing", struct{}{}))
	if code.Host != "mac.local:8765" {
		t.Errorf("the code names %s, want mac.local:8765", code.Host)
	}

	paired, err := pairingtest.Dial(address, code)
	if err != nil {
		t.Fatal(err)
	}
	remote := newClient(t, paired)
	attach := remote.request("mcp/attach", map[string]string{"session_id": "remote-session"})
	if attach.Error == nil || attach.Error.Code != jsonrpc.MethodNotFound {
		t.Fatalf("remote mcp/attach = %+v", attach)
	}
	for _, method := range []string{"remote/pairing", "remote/unpair"} {
		if refused := remote.request(method, struct{}{}); refused.Error == nil || refused.Error.Code != jsonrpc.MethodNotFound {
			t.Fatalf("remote %s = %+v", method, refused)
		}
	}
	if kept := pairingCode(t, local.call("remote/pairing", struct{}{})); !bytes.Equal(kept.Secret, code.Secret) {
		t.Fatal("a client's remote/unpair replaced the pairing")
	}
	got := remote.call("workspace/list", struct{}{})
	if want := local.call("workspace/list", struct{}{}); !bytes.Equal(got, want) || !bytes.Contains(got, []byte(`"session_id":"remote-session"`)) {
		t.Fatalf("remote list = %s, local list = %s", got, want)
	}

	local.call("workspace/create", map[string]string{"path": t.TempDir()})
	created := func(m message) bool { return m.Method == "workspace/created" }
	got = remote.next(created).Params
	if want := local.next(created).Params; !bytes.Equal(got, want) {
		t.Fatalf("remote workspace update = %s, local update = %s", got, want)
	}
}

// The remote port answers only a client that proves it holds the secret: one
// that does not is told it is not paired, and a stream that is not TLS
// carrying remote/authenticate first is closed with no answer.
func TestRemoteConnectionNeedsThePairing(t *testing.T) {
	s, address := pairedServer(t, openStore(t))
	code := pairingCode(t, connect(t, s).call("remote/pairing", struct{}{}))

	stranger := code
	stranger.Secret = bytes.Repeat([]byte{1}, len(code.Secret))
	if _, err := pairingtest.Dial(address, stranger); !errors.Is(err, pairingtest.ErrNotPaired) || !strings.Contains(err.Error(), "not paired") {
		t.Errorf("a client with another secret got %v", err)
	}

	plain, err := net.DialTimeout("tcp4", address, 5*time.Second)
	if err != nil {
		t.Fatal(err)
	}
	defer plain.Close()
	if err := plain.SetDeadline(time.Now().Add(5 * time.Second)); err != nil {
		t.Fatal(err)
	}
	request := `{"jsonrpc":"2.0","method":"workspace/list","id":1}` + "\n"
	if _, err := io.WriteString(plain, request); err != nil {
		t.Fatal(err)
	}
	// A TLS alert is all a stream that is not TLS gets back.
	if answer, err := io.ReadAll(plain); err != nil && !errors.Is(err, syscall.ECONNRESET) || bytes.Contains(answer, []byte("jsonrpc")) {
		t.Errorf("a plain request was answered %q, %v", answer, err)
	}

	unproven, err := tls.Dial("tcp4", address, &tls.Config{InsecureSkipVerify: true})
	if err != nil {
		t.Fatal(err)
	}
	defer unproven.Close()
	if err := unproven.SetDeadline(time.Now().Add(5 * time.Second)); err != nil {
		t.Fatal(err)
	}
	if _, err := io.WriteString(unproven, request); err != nil {
		t.Fatal(err)
	}
	if answer, err := io.ReadAll(unproven); len(answer) != 0 || err != nil && !errors.Is(err, syscall.ECONNRESET) {
		t.Errorf("a request ahead of remote/authenticate was answered %q, %v", answer, err)
	}
}

// Connections that have not proved they are paired hold a bounded number of
// oxd's files: one beyond maxUnproven is closed, even a paired client's.
func TestUnprovenConnectionsAreBounded(t *testing.T) {
	s, address := pairedServer(t, openStore(t))
	code := pairingCode(t, connect(t, s).call("remote/pairing", struct{}{}))
	for range maxUnproven {
		silent, err := net.DialTimeout("tcp4", address, 5*time.Second)
		if err != nil {
			t.Fatal(err)
		}
		defer silent.Close()
	}
	if c, err := pairingtest.Dial(address, code); err == nil {
		c.Close()
		t.Error("oxd served a connection beyond its bound")
	}
}

// remote/unpair replaces the pairing: it closes every remote client's
// connection, refuses the old secret, and serves the code that pairs again.
func TestUnpairDisconnectsClients(t *testing.T) {
	s, address := pairedServer(t, openStore(t))
	local := connect(t, s)
	old := pairingCode(t, local.call("remote/pairing", struct{}{}))
	paired, err := pairingtest.Dial(address, old)
	if err != nil {
		t.Fatal(err)
	}
	remote := newClient(t, paired)
	remote.call("workspace/list", struct{}{})

	replaced := pairingCode(t, local.call("remote/unpair", struct{}{}))
	if bytes.Equal(replaced.Secret, old.Secret) || bytes.Equal(replaced.Fingerprint, old.Fingerprint) {
		t.Fatalf("remote/unpair kept part of the pairing: %+v then %+v", old, replaced)
	}
	if now := pairingCode(t, local.call("remote/pairing", struct{}{})); !bytes.Equal(now.Secret, replaced.Secret) {
		t.Error("remote/pairing does not serve the code remote/unpair returned")
	}
	for range remote.messages {
	}
	// The old secret is refused even by a client that learned the new
	// certificate.
	lost := replaced
	lost.Secret = old.Secret
	if _, err := pairingtest.Dial(address, lost); !errors.Is(err, pairingtest.ErrNotPaired) {
		t.Errorf("the old secret got %v", err)
	}
	again, err := pairingtest.Dial(address, replaced)
	if err != nil {
		t.Fatal(err)
	}
	newClient(t, again).call("workspace/list", struct{}{})
	local.call("workspace/list", struct{}{})
}

// Without a remote port, remote/pairing serves no code and remote/unpair
// fails.
func TestPairingWithoutARemotePort(t *testing.T) {
	s, err := newServer(openStore(t), &config.Config{}, 0, nil, MCP{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	c := connect(t, s)
	if got := c.call("remote/pairing", struct{}{}); string(got) != `{}` {
		t.Errorf("remote/pairing gave %s, want {}", got)
	}
	if refused := c.request("remote/unpair", struct{}{}); refused.Error == nil || refused.Error.Code != operationFailed {
		t.Errorf("remote/unpair = %+v", refused)
	}
}

// A line that is not a valid request is answered with the error jsonrpc.Parse
// returns, on a plain connection and on a forwarder's, and a request without an
// ID is dropped without ending the connection.
func TestInvalidLines(t *testing.T) {
	st := openStore(t)
	dir := t.TempDir()
	storeParked(t, st, dir, &store.Session{ID: "session-one", Harness: "fake"})
	s, err := newServer(st, &config.Config{}, 0, map[string]agent.Harness{"fake": {Start: fake.Start}}, MCP{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)

	for name, c := range map[string]*client{"plain": connect(t, s), "mcp": attach(t, s, "session-one")} {
		for line, code := range map[string]int{
			"{not json":                                jsonrpc.ParseError,
			`{"jsonrpc":"2.0","method":7}`:             jsonrpc.InvalidRequest,
			`{"jsonrpc":"1.0","id":1,"method":"ping"}`: jsonrpc.InvalidRequest,
		} {
			if _, err := c.conn.Write([]byte(line + "\n")); err != nil {
				t.Fatal(err)
			}
			response := c.next(func(m message) bool { return m.Error != nil && m.Error.Code == code })
			if string(response.ID) != "null" {
				t.Errorf("%s: %s was answered with ID %s", name, line, response.ID)
			}
		}
		unadded := t.TempDir()
		line := `{"jsonrpc":"2.0","method":"ping"}`
		method := "ping"
		if name == "plain" {
			line = `{"jsonrpc":"2.0","method":"workspace/create","params":{"path":"` + unadded + `"}}`
			method = "workspace/list"
		}
		if _, err := c.conn.Write([]byte(line + "\n")); err != nil {
			t.Fatal(err)
		}
		response := c.request(method, map[string]string{})
		if response.Error != nil {
			t.Errorf("%s: %s after a request without an ID: %+v", name, method, response.Error)
		}
		if name == "plain" {
			var list struct {
				Workspaces []struct {
					Path string `json:"path"`
				} `json:"workspaces"`
			}
			if err := json.Unmarshal(response.Result, &list); err != nil {
				t.Fatal(err)
			}
			for _, w := range list.Workspaces {
				if w.Path == unadded {
					t.Errorf("a request without an ID created a workspace: %s", response.Result)
				}
			}
		}
		c.received("")
		if len(c.backlog) != 0 {
			t.Errorf("%s: a request without an ID was answered: %+v", name, c.backlog)
		}
	}
}

// skill/list serves the skills in the server's skills directory, omitting the
// fields a skill does not set, and an empty list when the directory is
// missing.
func TestSkillListServesSkills(t *testing.T) {
	skillsDir := t.TempDir()
	for name, text := range map[string]string{
		"echo":    "---\ndescription: Echo the arguments.\nargument-hint: [text]\n---\n",
		"plain":   "Plain.\n",
		"clear":   "Must not be offered.\n",
		"compact": "Must not be offered either.\n",
	} {
		if err := os.MkdirAll(filepath.Join(skillsDir, name), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(skillsDir, name, "SKILL.md"), []byte(text), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	cfg := &config.Config{Titling: config.Titling{Harness: "titler"}}
	harnesses := map[string]agent.Harness{"titler": {Ask: fake.Ask}}
	for dir, want := range map[string]string{
		skillsDir:                           `{"skills":[{"name":"echo","description":"Echo the arguments.","argument_hint":"[text]"},{"name":"plain"}]}`,
		filepath.Join(skillsDir, "missing"): `{"skills":[]}`,
	} {
		s, err := open(openStore(t), cfg, 0, harnesses, MCP{}, os.TempDir(), dir, openrouter.NewMemory(""))
		if err != nil {
			t.Fatal(err)
		}
		response := answer(s, `{"jsonrpc":"2.0","id":1,"method":"skill/list"}`)
		if response.Error != nil {
			t.Fatal(response.Error)
		}
		encoded, err := json.Marshal(response.Result)
		if err != nil {
			t.Fatal(err)
		}
		if string(encoded) != want {
			t.Errorf("skill/list from %s gave %s, want %s", dir, encoded, want)
		}
		s.Close()
	}
}

// openrouter/get reports whether a key is stored, openrouter/set stores a
// trimmed key and refuses an empty one, and openrouter/clear removes it, with
// nothing to remove also a success.
func TestOpenRouterKey(t *testing.T) {
	s, err := newServer(openStore(t), &config.Config{}, 0, nil, MCP{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	call := func(method, params string) *jsonrpc.Response {
		t.Helper()
		return answer(s, `{"jsonrpc":"2.0","id":1,"method":"`+method+`","params":`+params+`}`)
	}
	keySet := func() bool {
		t.Helper()
		response := call("openrouter/get", "{}")
		if response.Error != nil {
			t.Fatal(response.Error)
		}
		return response.Result.(map[string]bool)["key_set"]
	}
	if keySet() {
		t.Error("key_set with no key")
	}
	if r := call("openrouter/set", `{"key":"  k \n"}`); r.Error != nil {
		t.Fatal(r.Error)
	}
	if key, err := s.openrouter.Get(); err != nil || key != "k" {
		t.Errorf("stored key %q, %v, not k", key, err)
	}
	if !keySet() {
		t.Error("no key_set after openrouter/set")
	}
	if r := call("openrouter/set", `{"key":"  "}`); r.Error == nil || r.Error.Code != jsonrpc.InvalidParams || r.Error.Message != "key is empty" {
		t.Errorf("blank key: %+v", r.Error)
	}
	for range 2 {
		if r := call("openrouter/clear", "{}"); r.Error != nil {
			t.Fatal(r.Error)
		}
		if keySet() {
			t.Error("key_set after openrouter/clear")
		}
	}
}

// A key source that fails makes openrouter/get, set, and clear fail with its
// error.
func TestOpenRouterKeyFailure(t *testing.T) {
	cfg := &config.Config{Titling: config.Titling{Harness: "titler"}}
	harnesses := map[string]agent.Harness{"titler": {Ask: fake.Ask}}
	s, err := open(openStore(t), cfg, 0, harnesses, MCP{}, os.TempDir(), "", failingKey{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	for method, params := range map[string]string{"openrouter/get": "{}", "openrouter/set": `{"key":"k"}`, "openrouter/clear": "{}"} {
		r := answer(s, `{"jsonrpc":"2.0","id":1,"method":"`+method+`","params":`+params+`}`)
		if r.Error == nil || r.Error.Code != operationFailed || r.Error.Message != "keychain: denied" {
			t.Errorf("%s: %+v", method, r.Error)
		}
	}
}

// failingKey is a key source whose every call fails.
type failingKey struct{}

func (failingKey) Get() (string, error) { return "", errors.New("keychain: denied") }
func (failingKey) Set(string) error     { return errors.New("keychain: denied") }
func (failingKey) Clear() error         { return errors.New("keychain: denied") }

// harness/list serves the choices a client offers, with whether each
// harness's sessions run the user's skills and the permission modes every
// harness takes, and none of the configuration's other fields.
func TestHarnessListServesCatalog(t *testing.T) {
	park := 5
	cfg := &config.Config{
		Harnesses: map[string]config.Harness{
			"h": {
				Models:            []config.Model{{ID: "m", Name: "M", Efforts: []config.Option{{ID: "low", Name: "Low"}}}},
				Command:           "h",
				ThinkingSummaries: true,
			},
			"u": {Models: []config.Model{{ID: "n", Name: "N"}}},
		},
		Titling:         config.Titling{Model: "m", Effort: "low"},
		MaxChildDepth:   2,
		AutoParkMinutes: &park,
	}
	s, err := newServer(openStore(t), cfg, 0, map[string]agent.Harness{"h": {Start: fake.Start, Skills: true}, "u": {Start: fake.Start}}, MCP{})
	if err != nil {
		t.Fatal(err)
	}
	response := answer(s, `{"jsonrpc":"2.0","id":1,"method":"harness/list","params":{}}`)
	if response.Error != nil {
		t.Fatal(response.Error)
	}
	encoded, err := json.Marshal(response.Result)
	if err != nil {
		t.Fatal(err)
	}
	var result map[string]json.RawMessage
	if err := json.Unmarshal(encoded, &result); err != nil {
		t.Fatal(err)
	}
	var keys []string
	for key := range result {
		keys = append(keys, key)
	}
	slices.Sort(keys)
	if !slices.Equal(keys, []string{"commands", "defaults", "harnesses", "ox_tools", "permission_modes"}) {
		t.Errorf("harness/list result has %v, want commands, defaults, harnesses, ox_tools, and permission_modes", keys)
	}
	if harnesses := string(result["harnesses"]); harnesses != `{"h":{"models":[{"id":"m","name":"M","efforts":[{"id":"low","name":"Low"}]}],"skills":true},"u":{"models":[{"id":"n","name":"N","efforts":null}],"skills":false}}` {
		t.Errorf("harness/list harnesses %s", harnesses)
	}
	if commands := string(result["commands"]); commands != `[{"name":"clear","description":"Start fresh model context"},{"name":"compact","description":"Compact the current conversation"}]` {
		t.Errorf("harness/list commands %s", commands)
	}
	if modes := string(result["permission_modes"]); modes != `[{"id":"manual","name":"Manual"},{"id":"auto","name":"Auto"},{"id":"yolo","name":"YOLO"}]` {
		t.Errorf("harness/list permission_modes %s", modes)
	}
	var oxTools struct {
		Server string   `json:"server"`
		Names  []string `json:"names"`
	}
	if err := json.Unmarshal(result["ox_tools"], &oxTools); err != nil {
		t.Fatal(err)
	}
	var names []string
	for _, t := range tools {
		names = append(names, t.name)
	}
	if oxTools.Server != "ox" || !slices.Equal(oxTools.Names, names) {
		t.Errorf("harness/list ox_tools %s, want server ox and names %v", result["ox_tools"], names)
	}
}

func TestSessionParams(t *testing.T) {
	cfg := &config.Config{Harnesses: map[string]config.Harness{"h": {
		Models: []config.Model{{ID: "m", Efforts: []config.Option{{ID: "low"}}}},
	}}}
	s, err := newServer(openStore(t), cfg, 0, nil, MCP{})
	if err != nil {
		t.Fatal(err)
	}
	request := func(method, params string) string {
		return `{"jsonrpc":"2.0","id":1,"method":"` + method + `","params":` + params + `}`
	}
	for _, tc := range []struct{ method, params, want string }{
		{"get", `{}`, "session_id is required"},
		{"get", `[]`, "params must be an object"},
		{"get", `{"session_id":42}`, "invalid parameter session_id"},
		{"pin", `{"SESSION_ID":"missing"}`, "unknown parameter SESSION_ID"},
		{"interrupt", `{"session_id":"missing","extra":0}`, "unknown parameter extra"},
		{"create", `{"workTree":true}`, "unknown parameter workTree"},
		{"configure", `{"session_id":"missing"}`, "at least one of model, effort, and permission_mode is required"},
		{"configure", `{"session_id":"missing","model":42}`, "invalid parameter model"},
		{"configure", `{"session_id":"missing","model":null,"effort":"low"}`, "invalid parameter model"},
		{"send", `{"session_id":"missing","text":false}`, "invalid parameter text"},
		{"send", `{"session_id":"missing","images":[42]}`, "invalid parameter images/0"},
		{"list_folder", `{"session_id":"missing","path":false}`, "invalid parameter path"},
		{"rename", `{"session_id":"missing","title":1}`, "invalid parameter title"},
		{"stop_process", `{"session_id":"missing","process_id":1}`, "invalid parameter process_id"},
		{"mark_read", `{"session_id":"missing","through":0}`, "through must be positive"},
	} {
		response := answer(s, request("session/"+tc.method, tc.params))
		if response.Error == nil || response.Error.Code != jsonrpc.InvalidParams || response.Error.Message != tc.want {
			t.Errorf("%s %s: got %+v, want invalid params: %s", tc.method, tc.params, response.Error, tc.want)
		}
	}
	if response := answer(s, request("session/send", `{"session_id":"missing","text":"one","text":"two"}`)); response.Error == nil || response.Error.Code != jsonrpc.InvalidParams || !strings.Contains(response.Error.Message, "text") {
		t.Errorf("duplicate text: %+v", response.Error)
	}
	for _, params := range []string{
		`{"workspace_id":"missing"}`,
		`{"workspace_id":"missing","harness":"x","model":"m","effort":"low","permission_mode":"auto"}`,
		`{"workspace_id":"missing","harness":"h","model":"x","effort":"low","permission_mode":"auto"}`,
		`{"workspace_id":"missing","harness":"h","model":"m","effort":"high","permission_mode":"auto"}`,
		`{"workspace_id":"missing","harness":"h","model":"m","effort":"low","permission_mode":""}`,
		`{"workspace_id":"missing","harness":"h","model":"m","effort":"low"}`,
	} {
		if response := answer(s, request("session/create", params)); response.Error == nil || response.Error.Code != -32602 {
			t.Errorf("invalid creation %s: %+v", params, response.Error)
		}
	}
	if response := answer(s, request("session/create", `{"workspace_id":"missing","harness":"h","effort":"low","permission_mode":"auto","text":"hi"}`)); response.Error == nil || response.Error.Code != -32602 || response.Error.Message != "workspace_id, harness, model, and permission_mode are required" {
		t.Errorf("creation without a model: %+v", response.Error)
	}
	// A permission mode Ox does not offer is refused, named.
	for method, params := range map[string]string{
		"session/create":    `{"workspace_id":"missing","harness":"h","model":"m","effort":"low","permission_mode":"acceptEdits"}`,
		"session/configure": `{"session_id":"missing","permission_mode":"acceptEdits"}`,
	} {
		if response := answer(s, request(method, params)); response.Error == nil || response.Error.Code != -32602 || response.Error.Message != `invalid parameter permission_mode: permission mode "acceptEdits" is not manual, auto, or yolo` {
			t.Errorf("%s in acceptEdits: %+v", method, response.Error)
		}
	}
	if response := answer(s, request("session/configure", `{"session_id":"missing","effort":""}`)); response.Error == nil || response.Error.Code != -32001 {
		t.Fatalf("configuration of one setting did not reach session lookup: %+v", response.Error)
	}
}

// capturingAgent records the private input delivered by the daemon, then runs
// the ordinary fake turn so the test can inspect the public history too.
type capturingAgent struct {
	agent.Agent
	inputs chan<- agent.Input
}

func (a capturingAgent) Send(input agent.Input) error {
	a.inputs <- input
	return a.Agent.Send(input)
}

func TestUserCommandsResolveBeforeDelivery(t *testing.T) {
	skillsDir := t.TempDir()
	for name, text := range map[string]string{
		"renamed": "---\nname: model\n---\nModel skill: $ARGUMENTS.\n",
		"hidden":  "---\nuser-invocable: false\n---\nHidden.\n",
		"clear":   "Not the clear command.\n",
	} {
		path := filepath.Join(skillsDir, name, "SKILL.md")
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(text), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	for _, tc := range []struct {
		name, dir string
		skills    bool
	}{
		{"installed skills", skillsDir, true},
		{"no installed directory", filepath.Join(skillsDir, "missing"), true},
		{"no skill support", skillsDir, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			st := openStore(t)
			parkedSession := fakeSession("s")
			parkedSession.Title = "Parked session"
			workspaceID := storeParked(t, st, t.TempDir(), parkedSession)
			starts := make(chan struct{}, 16)
			inputs := make(chan agent.Input, 16)
			start := func(o agent.Options) (agent.Agent, error) {
				starts <- struct{}{}
				a, err := fake.Start(o)
				return capturingAgent{a, inputs}, err
			}
			cfg := fakeConfig(0)
			cfg.Titling.Harness = "titler"
			s, err := open(st, cfg, 0, map[string]agent.Harness{"fake": {Start: start, Skills: tc.skills}, "titler": {Ask: fake.Ask}}, MCP{}, os.TempDir(), tc.dir, openrouter.NewMemory(""))
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(s.Close)
			c := connect(t, s)
			send := func(text string, images ...string) message {
				return c.request("session/send", map[string]any{"session_id": "s", "text": text, "images": images})
			}
			create := func(text string, images ...string) message {
				return c.request("session/create", map[string]any{"workspace_id": workspaceID, "harness": "fake", "model": "m", "permission_mode": "manual", "text": text, "images": images})
			}
			unknown := func(r message, name string) {
				t.Helper()
				if r.Error == nil || r.Error.Code != jsonrpc.InvalidParams || r.Error.Message != "Unknown skill: "+name {
					t.Fatalf("/%s returned %+v", name, r.Error)
				}
			}
			for _, name := range []string{"missing", "hidden", "renamed", "effort", "cost", "skill:model", "ox:model"} {
				unknown(send("  /"+name+"\nargument"), name)
				unknown(create("/"+name), name)
			}
			if !tc.skills || tc.dir != skillsDir {
				unknown(send("/model"), "model")
				unknown(create("/model"), "model")
			}
			for _, invalid := range []struct {
				text, want string
				images     []string
			}{
				{text: "/clear extra", want: "/clear does not take arguments"},
				{text: "/clear", want: "/clear does not take images", images: []string{base64.StdEncoding.EncodeToString(fake.RedPNG)}},
				{text: "/compact focus", want: "/compact does not take images", images: []string{base64.StdEncoding.EncodeToString(fake.RedPNG)}},
			} {
				for _, result := range []message{send(invalid.text, invalid.images...), create(invalid.text, invalid.images...)} {
					if result.Error == nil || result.Error.Code != jsonrpc.InvalidParams || result.Error.Message != invalid.want {
						t.Fatalf("%q with %d images returned %+v, want %q", invalid.text, len(invalid.images), result.Error, invalid.want)
					}
				}
			}
			if listed := allListed(t, c); len(listed) != 1 || len(c.created()) != 0 || len(starts) != 0 || len(inputs) != 0 {
				t.Fatalf("refused commands made sessions, started agents, or sent inputs: %+v", listed)
			}
			var parked struct {
				agent.Snapshot
				History []agent.Update `json:"history"`
			}
			json.Unmarshal(c.call("session/get", map[string]string{"session_id": "s"}), &parked)
			if parked.State != agent.StateParked || len(parked.Queued) != 0 || len(parked.History) != 0 {
				t.Fatalf("refused commands changed the parked session: %+v", parked)
			}

			check := func(r message, id, text, content string, builtin agent.Builtin) {
				t.Helper()
				if r.Error != nil {
					t.Fatalf("%q refused: %+v", text, r.Error)
				}
				var answer struct {
					MessageID string `json:"message_id"`
					SessionID string `json:"session_id"`
				}
				json.Unmarshal(r.Result, &answer)
				if id == "" {
					id = answer.SessionID
				}
				select {
				case in := <-inputs:
					if in.Text != text || in.Content != content || in.Builtin != builtin || in.MessageID == "" || in.MessageID != answer.MessageID {
						t.Fatalf("%q delivered %+v, want content %q and command %q", text, in, content, builtin)
					}
				case <-expiry(t):
					t.Fatalf("%q did not reach the harness", text)
				}
				if prompt := c.update(id, "prompt"); prompt.Text != text || prompt.MessageID != answer.MessageID {
					t.Fatalf("%q appeared in history as %+v", text, prompt)
				}
				c.idle(id)
			}
			if tc.skills && tc.dir == skillsDir {
				text := "  /model\tfirst line\nsecond line  "
				path := filepath.Join(skillsDir, "renamed", "SKILL.md")
				content := "Run the installed Ox skill at `" + path + "` (directory `" + filepath.Dir(path) + "`):\n\nModel skill: first line\nsecond line.\n"
				check(send(text), "s", text, content, "")
				check(create(text), "", text, content, "")
				gate := send("approve Read {}")
				if gate.Error != nil {
					t.Fatal(gate.Error)
				}
				<-inputs
				c.update("s", "prompt")
				approval := c.update("s", "approval")
				queued := c.request("session/queue_follow_up", map[string]string{"session_id": "s", "text": "/clear"})
				var later followUp
				json.Unmarshal(queued.Result, &later)
				edit := map[string]string{"session_id": "s", "message_id": later.MessageID, "text": "/missing"}
				unknown(c.request("session/edit_follow_up", edit), "missing")
				edit["text"] = text
				c.call("session/edit_follow_up", edit)
				c.call("session/approve", map[string]any{"session_id": "s", "request_id": approval.RequestID, "response": map[string]string{"behavior": "allow"}})
				check(queued, "s", text, content, "")
			}
			for _, prompt := range []struct {
				text, content string
				builtin       agent.Builtin
			}{
				{"/clear", "", agent.Clear},
				{"/compact", "", agent.Compact},
				{" /compact\tkeep this\nand that ", "keep this\nand that", agent.Compact},
				{"say /model sonnet", "say /model sonnet", ""},
			} {
				check(send(prompt.text), "s", prompt.text, prompt.content, prompt.builtin)
				check(create(prompt.text), "", prompt.text, prompt.content, prompt.builtin)
			}
			unknown(send("/effort high"), "effort")
			if len(inputs) != 0 {
				t.Fatal("a refused command delivered input to a running agent")
			}
		})
	}
}

func TestSendPromptSizeCountsDecodedBytes(t *testing.T) {
	st := openStore(t)
	dir := t.TempDir()
	workspaceID := storeParked(t, st, dir, &store.Session{ID: "s", Harness: "fake"})
	s := fakeServer(t, st, 0)
	send := func(text string) *jsonrpc.Response {
		p, err := json.Marshal(map[string]string{"session_id": "s", "text": text})
		if err != nil {
			t.Fatal(err)
		}
		return answer(s, `{"jsonrpc":"2.0","id":1,"method":"session/send","params":`+string(p)+`}`)
	}
	text := strings.Repeat("é<", (1<<20)/3) + "<"
	if got := send(text + "x"); got.Error == nil || got.Error.Code != jsonrpc.InvalidParams {
		t.Fatalf("a prompt over 1 MiB was not refused: %+v", got.Error)
	}
	if got := send(text); got.Error != nil {
		t.Fatalf("a 1 MiB prompt was refused: %+v", got.Error)
	}
	create := func(text string) *jsonrpc.Response {
		p, err := json.Marshal(map[string]string{"workspace_id": workspaceID, "harness": "fake", "model": "m", "permission_mode": "manual", "text": text})
		if err != nil {
			t.Fatal(err)
		}
		return answer(s, `{"jsonrpc":"2.0","id":1,"method":"session/create","params":`+string(p)+`}`)
	}
	if got := create(text + "x"); got.Error == nil || got.Error.Code != jsonrpc.InvalidParams {
		t.Fatalf("a creation with a prompt over 1 MiB was not refused: %+v", got.Error)
	}
	if got := create(text); got.Error != nil {
		t.Fatalf("a creation with a 1 MiB prompt was refused: %+v", got.Error)
	}
}

// session/create answers its requester before session/created and before
// every update for the session.
func TestCreationAnswersBeforeItsSessionIsAnnounced(t *testing.T) {
	c := connect(t, fakeServer(t, openStore(t), 0))
	workspaceID := addWorkspace(t, c, t.TempDir())
	id := c.send("session/create", map[string]string{"workspace_id": workspaceID, "harness": "fake", "model": "m", "permission_mode": "manual", "text": "first"})
	first := c.next(func(m message) bool {
		return string(m.ID) == id || m.Method == "session/created" || m.Method == "session/update"
	})
	if string(first.ID) != id || first.Error != nil {
		t.Fatalf("the creation's first message was %+v, not its answer", first)
	}
}

// pngSignature starts every PNG file, and is all oxd reads to take data as a
// PNG.
const pngSignature = "\x89PNG\r\n\x1a\n"

// pngBase64 is n bytes of data with PNG's signature, which oxd takes as a
// PNG, as base64.
func pngBase64(n int) string {
	data := make([]byte, n)
	copy(data, pngSignature)
	return base64.StdEncoding.EncodeToString(data)
}

func imageIDs(images []agent.Image) []string {
	var ids []string
	for _, image := range images {
		ids = append(ids, image.ID)
	}
	return ids
}

// A prompt's images are stored with the session, named by their IDs in its
// updates and history, and served by session/image until the prompt drops.
func TestPromptImages(t *testing.T) {
	st := openStore(t)
	c := connect(t, fakeServer(t, st, 0))
	workspaceID := addWorkspace(t, c, t.TempDir())
	id := createFake(t, c, workspaceID, "first", nil)
	c.idle(id)
	c.forget(id)
	image := func(imageID string) message {
		return c.request("session/image", map[string]string{"session_id": id, "image_id": imageID})
	}
	png := pngBase64(16)

	t.Log("a new session's first prompt with an image")
	first := createFake(t, c, workspaceID, "look", map[string]any{"images": []string{png}})
	firstPrompt := c.update(first, "prompt")
	if len(firstPrompt.Images) != 1 {
		t.Fatalf("a new session's first prompt carried %q, not one image ID", imageIDs(firstPrompt.Images))
	}
	type servedImage struct {
		MimeType string `json:"mime_type"`
		Data     string `json:"data"`
	}
	var served servedImage
	json.Unmarshal(c.call("session/image", map[string]string{"session_id": first, "image_id": firstPrompt.Images[0].ID}), &served)
	if served.MimeType != "image/png" || served.Data != png {
		t.Fatalf("session/image returned %s with other data for the first prompt's image", served.MimeType)
	}
	c.idle(first)
	c.forget(first)

	t.Log("a prompt with text and an image")
	c.call("session/send", map[string]any{"session_id": id, "text": "look", "images": []string{png}})
	queued := c.update(id, "prompt_queued")
	prompt := c.update(id, "prompt")
	if len(queued.Images) != 1 || !slices.Equal(imageIDs(prompt.Images), imageIDs(queued.Images)) {
		t.Fatalf("prompt_queued carried %q and prompt %q, not one image ID", imageIDs(queued.Images), imageIDs(prompt.Images))
	}
	imageID := prompt.Images[0].ID
	served = servedImage{}
	json.Unmarshal(c.call("session/image", map[string]string{"session_id": id, "image_id": imageID}), &served)
	if served.MimeType != "image/png" || served.Data != png {
		t.Fatalf("session/image returned %s with other data", served.MimeType)
	}
	if result := c.update(id, "result"); !strings.HasSuffix(result.Result.Text, "[images: 1]") {
		t.Fatalf("the harness's reply %q reports no image", result.Result.Text)
	}
	var got struct {
		History []agent.Update `json:"history"`
	}
	json.Unmarshal(c.call("session/get", map[string]string{"session_id": id}), &got)
	if i := slices.IndexFunc(got.History, func(u agent.Update) bool { return u.Type == "prompt" && u.MessageID == prompt.MessageID }); i < 0 ||
		!slices.Equal(imageIDs(got.History[i].Images), []string{imageID}) {
		t.Fatalf("session/get's history does not name the image: %+v", got.History)
	}
	c.idle(id)

	t.Log("a prompt with blank text and an image")
	c.call("session/send", map[string]any{"session_id": id, "text": " ", "images": []string{png}})
	if prompt := c.update(id, "prompt"); len(prompt.Images) != 1 {
		t.Fatalf("an image-only prompt carried %q", imageIDs(prompt.Images))
	}
	c.idle(id)
	c.forget(id)

	t.Log("bad requests")
	for _, bad := range []struct {
		name   string
		params map[string]any
	}{
		{"blank text and no images", map[string]any{"session_id": id, "text": " "}},
		{"base64 that does not decode", map[string]any{"session_id": id, "text": "x", "images": []string{"not base64!"}}},
		{"text sent as an image", map[string]any{"session_id": id, "text": "x", "images": []string{base64.StdEncoding.EncodeToString([]byte("plain text"))}}},
		{"images over 10 MiB", map[string]any{"session_id": id, "text": "x", "images": []string{pngBase64(5 << 20), pngBase64(5<<20 + 1)}}},
	} {
		if response := c.request("session/send", bad.params); response.Error == nil || response.Error.Code != jsonrpc.InvalidParams {
			t.Errorf("%s: %+v", bad.name, response.Error)
		}
	}
	if received := c.received(id); len(received) != 0 {
		t.Fatalf("a refused prompt started something: %+v", received)
	}

	checkFollowUpImages(t, c, st, id)
	t.Log("a queued image prompt dropped by an interrupt")
	c.call("session/send", map[string]string{"session_id": id, "text": `approve Bash {}`})
	c.update(id, "approval")
	var sent struct {
		MessageID string `json:"message_id"`
	}
	json.Unmarshal(c.call("session/send", map[string]any{"session_id": id, "text": "later", "images": []string{png}}), &sent)
	var dropped agent.Update
	for dropped.MessageID != sent.MessageID {
		dropped = c.update(id, "prompt_queued")
	}
	c.call("session/interrupt", map[string]string{"session_id": id})
	for c.update(id, "prompt_cancelled").MessageID != sent.MessageID {
	}
	if response := image(dropped.Images[0].ID); response.Error == nil || response.Error.Code != notFound {
		t.Fatalf("a dropped prompt's image answered %+v", response.Error)
	}
}

// A synchronous delivery failure leaves a parked session parked and an
// already running harness available to take the next prompt.
func TestFailedDeliveryOnlyStopsNewHarness(t *testing.T) {
	for _, failure := range []struct {
		name, reason string
	}{
		{"image storage", "image refused"},
		{"send", "send input: broken pipe"},
	} {
		t.Run(failure.name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "ox.db")
			st, err := store.Open(path)
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { st.Close() })
			const id = "session"
			storeParked(t, st, t.TempDir(), fakeSession(id))
			if failure.name == "image storage" {
				db, err := sql.Open("sqlite", path)
				if err != nil {
					t.Fatal(err)
				}
				defer db.Close()
				if _, err = db.Exec(`CREATE TRIGGER refuse BEFORE INSERT ON images BEGIN SELECT RAISE(ABORT,'image refused'); END`); err != nil {
					t.Fatal(err)
				}
			}
			launches := make(chan struct{}, 4)
			refusedImages := make(chan string, 2)
			start := func(o agent.Options) (agent.Agent, error) {
				launches <- struct{}{}
				a, err := fake.Start(o)
				return sendGateAgent{a, func(in agent.Input) error {
					if in.Text != "refuse" {
						return nil
					}
					if len(in.Images) != 1 || in.Images[0].ID == "" {
						return errors.New("send did not receive one stored image")
					}
					refusedImages <- in.Images[0].ID
					return errors.New("send input: broken pipe")
				}}, err
			}
			s, err := newServer(st, fakeConfig(0), 0, map[string]agent.Harness{"fake": {Start: start}}, MCP{})
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(s.Close)
			c := connect(t, s)
			params := map[string]string{"session_id": id}
			refuse := func(wantState string) {
				t.Helper()
				response := c.request("session/send", map[string]any{"session_id": id, "text": "refuse", "images": []string{pngBase64(16)}})
				if response.Error == nil || response.Error.Code != operationFailed || !strings.Contains(response.Error.Message, failure.reason) {
					t.Fatalf("send returned %+v, want %q", response.Error, failure.reason)
				}
				var snapshot agent.Snapshot
				json.Unmarshal(c.call("session/get", params), &snapshot)
				if snapshot.State != wantState || len(snapshot.Queued) != 0 {
					t.Fatalf("failed delivery left %+v, want %s with nothing queued", snapshot, wantState)
				}
				if failure.name == "send" {
					imageID := <-refusedImages
					if response := c.request("session/image", map[string]string{"session_id": id, "image_id": imageID}); response.Error == nil || response.Error.Code != notFound {
						t.Fatalf("failed delivery left its image: %+v", response)
					}
				}
			}
			refuse(agent.StateParked)
			attempts := len(launches)
			sendUserPrompt(t, c, id, "retry")
			c.idle(id)
			if got := len(launches); got != attempts+1 {
				t.Fatalf("retry did not launch a new harness: %d launches after %d", got, attempts)
			}
			refuse(agent.StateIdle)
			sendUserPrompt(t, c, id, "again")
			c.idle(id)
			if got := len(launches); got != attempts+1 {
				t.Fatalf("send after failure did not reuse the existing harness: %d launches", got)
			}
		})
	}
}

// An image a tool call returns is stored with the session, named by its ID
// in the tool_result update and in history, and served by session/image.
func TestToolResultImages(t *testing.T) {
	c := connect(t, fakeServer(t, openStore(t), 0))
	workspaceID := addWorkspace(t, c, t.TempDir())
	id := createFake(t, c, workspaceID, "read image", nil)
	result := c.update(id, "tool_result")
	if len(result.Images) != 1 || result.Images[0].ID == "" {
		t.Fatalf("the tool_result carried %q, not one image ID", imageIDs(result.Images))
	}
	imageID := result.Images[0].ID
	var served struct {
		MimeType string `json:"mime_type"`
		Data     []byte `json:"data"`
	}
	json.Unmarshal(c.call("session/image", map[string]string{"session_id": id, "image_id": imageID}), &served)
	if served.MimeType != "image/png" || !bytes.Equal(served.Data, fake.RedPNG) {
		t.Fatalf("session/image returned %s with other data", served.MimeType)
	}
	c.idle(id)
	var got struct {
		History []agent.Update `json:"history"`
	}
	json.Unmarshal(c.call("session/get", map[string]string{"session_id": id}), &got)
	if i := slices.IndexFunc(got.History, func(u agent.Update) bool { return u.Type == "tool_result" }); i < 0 ||
		!slices.Equal(imageIDs(got.History[i].Images), []string{imageID}) {
		t.Fatalf("session/get's history does not name the image: %+v", got.History)
	}
}

// A session is published parked, runs its first prompt without parking,
// takes a configuration, parks once the park period passes, and answers
// nothing once destroyed.
func TestSessionLifecycle(t *testing.T) {
	cfg := &config.Config{Harnesses: map[string]config.Harness{"fake": {
		Models: []config.Model{{ID: "m", Efforts: []config.Option{{ID: "low"}, {ID: "high"}}}},
	}}}
	s, err := newServer(openStore(t), cfg, 300*time.Millisecond, map[string]agent.Harness{"fake": {Start: fake.Start}}, MCP{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	c := connect(t, s)

	workspaceID := addWorkspace(t, c, t.TempDir())
	var created struct {
		SessionID string `json:"session_id"`
		MessageID string `json:"message_id"`
	}
	// The reply outlasts the park period, which starts only once the agent
	// is parkable.
	prompt := "one two three four five six seven eight"
	params := map[string]string{
		"workspace_id": workspaceID, "harness": "fake", "model": "m", "effort": "low", "permission_mode": "auto",
		"message_id": "1AfUXwLfh7d", "text": prompt,
	}
	if r := c.request("session/create", params); r.Error == nil || r.Error.Code != jsonrpc.InvalidParams {
		t.Fatalf("session/create with a client-supplied message ID: %+v", r.Error)
	}
	delete(params, "message_id")
	json.Unmarshal(c.call("session/create", params), &created)
	if created.MessageID == "" {
		t.Fatal("session/create assigned no message ID")
	}
	id := created.SessionID
	var announced struct {
		State string `json:"state"`
	}
	json.Unmarshal(c.next(func(m message) bool { return m.Method == "session/created" && m.sessionID() == id }).Params, &announced)
	// A session is published before it starts.
	if announced.State != "parked" {
		t.Fatalf("a new session was published %q, not parked", announced.State)
	}

	for _, kind := range []string{"prompt_queued", "prompt"} {
		if u := c.update(id, kind); u.MessageID != created.MessageID {
			t.Fatalf("%s carried message %s, not %s", kind, u.MessageID, created.MessageID)
		}
	}
	for {
		u := c.updateWhere(id, func(u agent.Update) bool { return u.Type == "state" || u.Type == "parked" })
		if u.Type == "parked" {
			t.Fatal("a running session parked")
		}
		if u.State == "idle" {
			break
		}
	}
	if state := listed(t, c, id).State; state != "idle" {
		t.Fatalf("an idle session was listed %q", state)
	}

	if invalid := c.request("session/configure", map[string]string{"session_id": id, "effort": "max"}); invalid.Error == nil || invalid.Error.Code != jsonrpc.InvalidParams {
		t.Fatalf("configuration took an effort the model does not offer: %+v", invalid.Error)
	}
	c.call("session/configure", map[string]string{"session_id": id, "effort": "high"})
	if p := c.configured(id); p.Pending == nil || *p.Pending != (agent.ModelEffort{Model: "m", Effort: "high"}) {
		t.Fatalf("the effort change was not pending: %+v", p)
	}
	if p := c.configured(id); p.Pending != nil || p.Settings != (agent.Settings{Model: "m", Effort: "high", PermissionMode: agent.Auto}) {
		t.Fatalf("configuring effort changed other settings: %+v", p)
	}

	type got struct {
		State string `json:"state"`
		agent.Settings
		History []agent.Update `json:"history"`
	}
	var running got
	json.Unmarshal(c.call("session/get", map[string]string{"session_id": id}), &running)
	if running.State != "idle" || running.Effort != "high" || len(running.History) != 3 || running.History[1].Text != "You said: "+prompt {
		t.Fatalf("unexpected session: %+v", running)
	}

	c.update(id, "parked")
	var parked got
	json.Unmarshal(c.call("session/get", map[string]string{"session_id": id}), &parked)
	if parked.State != "parked" || len(parked.History) != 4 || parked.History[3].Type != "parked" || parked.Model != "m" {
		t.Fatalf("unexpected parked session: %+v", parked)
	}

	c.call("session/send", map[string]string{"session_id": id, "text": "resumed"})
	c.call("session/destroy", map[string]string{"session_id": id})
	c.next(func(m message) bool { return m.Method == "session/destroyed" })
	if gone := c.request("session/get", map[string]string{"session_id": id}); gone.Error == nil || gone.Error.Code != notFound {
		t.Fatalf("a destroyed session answered: %+v", gone)
	}
}

// A background task that outlasts the park period keeps the session from
// parking until it ends.
func TestBackgroundTaskDelaysParking(t *testing.T) {
	st := openStore(t)
	synctest.Test(t, func(t *testing.T) {
		const parkAfter = 300 * time.Millisecond
		s, err := newServer(st, fakeConfig(0), parkAfter, map[string]agent.Harness{"fake": {Start: fake.Start}}, MCP{})
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(s.Close)
		c := bubbleClient(t, s)
		worker := createFake(t, c, addWorkspace(t, c, t.TempDir()), "background 800", nil)
		wantState := func(want string) {
			t.Helper()
			u := c.updateWhere(worker, func(u agent.Update) bool { return u.Type == "state" || u.Type == "parked" })
			if u.Type != "state" || u.State != want {
				t.Fatalf("got %s %q, want state %q", u.Type, u.State, want)
			}
		}
		wantState("running")
		wantState("background")
		synctest.Sleep(parkAfter)
		if state := listed(t, c, worker).State; state != "background" {
			t.Fatalf("after a park period with a task running, the session was %q", state)
		}
		wantState("idle")
		c.update(worker, "parked")
	})
}

// A prompt queued during a turn runs its special commands when taken.
func TestQueuedPromptRunsSpecialCommands(t *testing.T) {
	c := connect(t, fakeServer(t, openStore(t), 0))
	worker := createFake(t, c, addWorkspace(t, c, t.TempDir()), "first", nil)
	c.idle(worker)
	c.call("session/send", map[string]string{"session_id": worker, "text": "one two three four five six"})
	c.call("session/send", map[string]string{"session_id": worker, "text": `approve Bash {"command":"ls"}`})
	if u := c.update(worker, "approval"); !strings.Contains(string(u.Request), `"tool_name":"Bash"`) {
		t.Fatalf("a queued approval request was taken as plain text: %s", u.Request)
	}
}

// Development defaults populate only an empty workspace listing, and survive a
// restart along with any changes the user has made to the listing.
func TestSeedWorkspaces(t *testing.T) {
	st := openStore(t)
	s := fakeServer(t, st, 0)
	if err := s.SeedWorkspaces(nil); err != nil {
		t.Fatal(err)
	}
	if got := workspaceCount(t, connect(t, s)); got != 0 {
		t.Fatalf("without defaults, listed %d workspaces", got)
	}
	first, second, custom := t.TempDir(), t.TempDir(), t.TempDir()
	defaults := []string{first, second}
	if err := s.SeedWorkspaces(defaults); err != nil {
		t.Fatal(err)
	}
	c := connect(t, s)
	type entry struct {
		ID   string `json:"workspace_id"`
		Path string `json:"path"`
	}
	list := func(c *client) []entry {
		t.Helper()
		var result struct{ Workspaces []entry }
		if err := json.Unmarshal(c.call("workspace/list", struct{}{}), &result); err != nil {
			t.Fatal(err)
		}
		return result.Workspaces
	}
	seeded := list(c)
	if len(seeded) != 2 || seeded[0].Path != first || seeded[1].Path != second {
		t.Fatalf("initial workspaces: %+v", seeded)
	}
	if sessions := allListed(t, c); len(sessions) != 0 {
		t.Fatalf("seeding started sessions: %+v", sessions)
	}
	c.call("workspace/remove", map[string]string{"workspace_id": seeded[1].ID})
	customID := addWorkspace(t, c, custom)
	id := createFake(t, c, customID, "hello", nil)
	c.idle(id)
	s.Close()

	restarted := fakeServer(t, st, 0)
	if err := restarted.SeedWorkspaces(defaults); err != nil {
		t.Fatal(err)
	}
	c = connect(t, restarted)
	if got, want := list(c), []entry{seeded[0], {ID: customID, Path: custom}}; !slices.Equal(got, want) {
		t.Fatalf("restart listed %+v, want %+v", got, want)
	}
	if entry := listed(t, c, id); entry.WorkspaceID != customID || entry.State != "parked" {
		t.Fatalf("restart changed the user session: %+v", entry)
	}
}

// A workspace with a session is not removed. An empty one is removed, stays
// removed through a restart, and takes no new session.
func TestWorkspaceRemove(t *testing.T) {
	st := openStore(t)
	c := connect(t, fakeServer(t, st, 0))
	workspaceID := addWorkspace(t, c, t.TempDir())
	id := createFake(t, c, workspaceID, "first", nil)
	if refused := c.request("workspace/remove", map[string]string{"workspace_id": workspaceID}); refused.Error == nil || refused.Error.Code != operationFailed || !strings.Contains(refused.Error.Message, "sessions") {
		t.Fatalf("a workspace with a session was removed: %+v", refused.Error)
	}
	if n := workspaceCount(t, c); n != 1 {
		t.Fatalf("a refused removal changed the workspace list: %d", n)
	}
	c.call("session/destroy", map[string]string{"session_id": id})
	c.next(func(m message) bool { return m.Method == "session/destroyed" })

	if err := c.request("workspace/remove", map[string]string{"workspace_id": ""}).Error; err == nil || err.Code != jsonrpc.InvalidParams {
		t.Fatalf("removing without a workspace ID: %+v", err)
	}
	c.call("workspace/remove", map[string]string{"workspace_id": workspaceID})
	removed := c.next(func(m message) bool { return m.Method == "workspace/removed" })
	if !strings.Contains(string(removed.Params), workspaceID) {
		t.Fatalf("workspace/removed names another workspace: %s", removed.Params)
	}
	if n := workspaceCount(t, c); n != 0 {
		t.Fatalf("a removed workspace is still listed: %d", n)
	}
	if again := c.request("workspace/remove", map[string]string{"workspace_id": workspaceID}); again.Error == nil || again.Error.Code != notFound {
		t.Fatalf("a removed workspace was removed again: %+v", again.Error)
	}
	if late := c.request("session/create", map[string]string{
		"workspace_id": workspaceID, "harness": "fake", "model": "m", "permission_mode": "auto", "text": "first",
	}); late.Error == nil || late.Error.Code != notFound {
		t.Fatalf("a session was created in a removed workspace: %+v", late.Error)
	}

	// The removal is stored: a daemon over the same store loads no workspace.
	if n := workspaceCount(t, connect(t, fakeServer(t, st, 0))); n != 0 {
		t.Fatalf("a removed workspace came back after a restart: %d", n)
	}
}

func TestWorkspaceRename(t *testing.T) {
	st := openStore(t)
	s := fakeServer(t, st, 0)
	c := connect(t, s)
	path := t.TempDir()
	workspaceID := addWorkspace(t, c, path)
	type workspaceName struct {
		WorkspaceID string          `json:"workspace_id"`
		Name        json.RawMessage `json:"name"`
	}
	checkName := func(got workspaceName, want string) {
		t.Helper()
		if got.WorkspaceID != workspaceID {
			t.Fatalf("workspace ID = %q, want %q", got.WorkspaceID, workspaceID)
		}
		if want == "" {
			if got.Name != nil {
				t.Fatalf("name = %s, want field omitted", got.Name)
			}
			return
		}
		var name string
		if err := json.Unmarshal(got.Name, &name); err != nil || name != want {
			t.Fatalf("name = %s, want %q", got.Name, want)
		}
	}
	listedName := func(want string) {
		t.Helper()
		var result struct {
			Workspaces []struct {
				workspaceName
				Path string `json:"path"`
			} `json:"workspaces"`
		}
		if err := json.Unmarshal(c.call("workspace/list", struct{}{}), &result); err != nil {
			t.Fatal(err)
		}
		if len(result.Workspaces) != 1 || result.Workspaces[0].Path != path {
			t.Fatalf("workspace/list = %+v, want one workspace at %q", result.Workspaces, path)
		}
		checkName(result.Workspaces[0].workspaceName, want)
	}
	const method = "workspace/rename"
	const renamed = "workspace/renamed"
	rename := func(input, want string) {
		t.Helper()
		id := c.send(method, map[string]string{"workspace_id": workspaceID, "name": input})
		m := c.next(func(m message) bool { return m.Method == renamed || string(m.ID) == id })
		if m.Method != renamed {
			t.Fatalf("wanted %s before the reply, got %+v", renamed, m)
		}
		var params workspaceName
		if err := json.Unmarshal(m.Params, &params); err != nil {
			t.Fatal(err)
		}
		checkName(params, want)
		if reply := c.response(id); reply.Error != nil || string(reply.Result) != "{}" {
			t.Fatalf("rename response = %+v", reply)
		}
		listedName(want)
	}
	refuse := func(params map[string]any, code int, message string) {
		t.Helper()
		err := c.request(method, params).Error
		if err == nil || err.Code != code || (message != "" && err.Message != message) {
			t.Fatalf("rename %+v: error = %+v, want %d %q", params, err, code, message)
		}
		listedName("Copper")
		for _, m := range c.backlog {
			if m.Method == renamed {
				t.Fatalf("refused rename sent %s: %s", renamed, m.Params)
			}
		}
	}

	rename("  Copper \t", "Copper")
	for _, name := range []string{strings.Repeat("é", titleRunes+1), "two\nlines"} {
		refuse(map[string]any{"workspace_id": workspaceID, "name": name}, jsonrpc.InvalidParams, "name must be one line of at most 48 characters")
	}
	refuse(map[string]any{"workspace_id": workspaceID}, jsonrpc.InvalidParams, "name is required")
	refuse(map[string]any{"workspace_id": workspaceID, "name": nil}, jsonrpc.InvalidParams, "name is required")
	refuse(map[string]any{"workspace_id": workspaceID, "name": 42}, jsonrpc.InvalidParams, "workspace_id and name must be strings")
	refuse(map[string]any{"name": "New name"}, jsonrpc.InvalidParams, "workspace_id is required")
	refuse(map[string]any{"workspace_id": "missing", "name": "New name"}, notFound, "workspace not found")
	rename("  \t", "")
	rename("Copper", "Copper")

	s.Close()
	c = connect(t, fakeServer(t, st, 0))
	listedName("Copper")
	c.call("workspace/remove", map[string]string{"workspace_id": workspaceID})
	workspaceID = addWorkspace(t, c, path)
	listedName("")
	rename("Copper", "Copper")
	st.Close()
	refuse(map[string]any{"workspace_id": workspaceID, "name": "Unsaved"}, operationFailed, "")
}

// Settings taken are kept even when storing them fails: every client is told
// what the session now uses, and the session's next process starts with them.
func TestConfigurationTakenButNotStored(t *testing.T) {
	cfg := &config.Config{Harnesses: map[string]config.Harness{"fake": {
		Models: []config.Model{{ID: "m", Efforts: []config.Option{{ID: "low"}, {ID: "high"}}}},
	}}}
	st := openStore(t)
	started := make(chan agent.Settings, 2)
	start := func(options agent.Options) (agent.Agent, error) {
		started <- options.Settings
		return fake.Start(options)
	}
	// A parked session that has never run.
	parked, dir := "parked-session", t.TempDir()
	storeParked(t, st, dir, &store.Session{ID: parked, Harness: "fake", Model: "m", Effort: "low", PermissionMode: "auto"})
	s, err := newServer(st, cfg, 100*time.Millisecond, map[string]agent.Harness{"fake": {Start: start}}, MCP{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	c := connect(t, s)
	workspaceID := addWorkspace(t, c, t.TempDir())
	// The background task keeps the running session from parking until it
	// has taken its configuration.
	id := createFake(t, c, workspaceID, "background 2000", map[string]any{"effort": "low", "permission_mode": "auto"})
	<-started
	for c.update(id, "state").State != "background" {
	}

	st.Close()
	for _, id := range []string{id, parked} {
		c.call("session/configure", map[string]string{"session_id": id, "effort": "high"})
		configured := c.next(func(m message) bool { return m.Method == "session/configured" && m.sessionID() == id })
		if !strings.Contains(string(configured.Params), `"effort":"high"`) {
			t.Fatalf("clients were not told the settings taken: %s", configured.Params)
		}
	}

	c.update(id, agent.UpdateParked)
	for _, id := range []string{id, parked} {
		c.call("session/send", map[string]string{"session_id": id, "text": "hi"})
		if settings, want := <-started, (agent.Settings{Model: "m", Effort: "high", PermissionMode: agent.Auto}); settings != want {
			t.Fatalf("the session's next process started with %+v, not the settings it took", settings)
		}
	}
}

// A top-level session is labeled with the first line of the first prompt the
// user sent it, shortened, from its creation when its first prompt has one,
// until the titling model's title, written from that prompt, replaces it. A
// session is titled once, and its title survives a restart.
func TestSessionLabel(t *testing.T) {
	cfg := &config.Config{Harnesses: map[string]config.Harness{"fake": {
		Models: []config.Model{{ID: "m"}, {ID: "titler", Efforts: []config.Option{{ID: "low"}}}},
	}}, Titling: config.Titling{Harness: "fake", Model: "titler", Effort: "low"}}
	type reply struct {
		text string
		err  error
	}
	type asked struct {
		ctx                context.Context
		model, effort      string
		instructions, text string
		reply              chan<- reply
	}
	asks := make(chan asked)
	ask := func(ctx context.Context, model, effort, instructions, text string) (string, error) {
		r := make(chan reply, 1)
		select {
		case asks <- asked{ctx, model, effort, instructions, text, r}:
		case <-ctx.Done():
			return "", ctx.Err()
		}
		select {
		case r := <-r:
			return r.text, r.err
		case <-ctx.Done():
			return "", ctx.Err()
		}
	}
	nextAsk := func() asked {
		t.Helper()
		select {
		case a := <-asks:
			return a
		case <-time.After(5 * time.Second):
			t.Fatal("titling was not asked")
			return asked{}
		}
	}
	harnesses := map[string]agent.Harness{"fake": {Start: fake.Start, Ask: ask}}
	st := openStore(t)
	s, err := newServer(st, cfg, 0, harnesses, MCP{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	c := connect(t, s)
	workspaceID := addWorkspace(t, c, t.TempDir())
	type labeled struct {
		SessionID string `json:"session_id"`
		Label     string `json:"label"`
	}
	// create creates a session with a first prompt and returns its ID and
	// the label session/created carries.
	create := func(text string, images ...string) (string, string) {
		t.Helper()
		var created labeled
		json.Unmarshal(c.call("session/create", map[string]any{
			"workspace_id": workspaceID, "harness": "fake", "model": "m", "permission_mode": "manual", "text": text, "images": images,
		}), &created)
		event := c.next(func(m message) bool { return m.Method == "session/created" && m.sessionID() == created.SessionID })
		json.Unmarshal(event.Params, &created)
		return created.SessionID, created.Label
	}
	labelOf := func(c *client, id string) string {
		t.Helper()
		label := c.next(func(m message) bool { return m.Method == "session/labeled" && m.sessionID() == id })
		var params labeled
		json.Unmarshal(label.Params, &params)
		return params.Label
	}
	labels := func(c *client, id string) []string {
		var got []string
		for _, m := range c.received(id) {
			if m.Method == "session/labeled" {
				got = append(got, string(m.Params))
			}
		}
		return got
	}
	idle := func(c *client, id string) {
		c.idle(id)
	}
	// titlingText is what the titling model reads for message.
	titlingText := func(message string) string {
		return "<message>\n" + message + "\n</message>"
	}

	// A no-break space is blank to Go and not to SQLite's trim.
	b, label := create("\u00a0", pngBase64(16))
	if label != "New Session" {
		t.Fatalf("an image-only prompt labeled B %q", label)
	}
	idle(c, b)
	if got := labels(c, b); got != nil {
		t.Fatalf("an image-only prompt labeled B: %s", got)
	}

	t.Log("the first prompt labels A with its first line at creation, then its title from the prompt")
	first := "\u0085\nActual title \r\nmore"
	a, label := create(first)
	if label != "Actual title" {
		t.Fatalf("session/created labeled A %q", label)
	}
	titling := nextAsk()
	if titling.text != titlingText(first) || titling.instructions != titleInstructions || titling.model != "titler" || titling.effort != "low" {
		t.Fatalf("titling asked %+v", titling)
	}
	titling.reply <- reply{text: "\"Generated title\"\nextra"}
	if got := labelOf(c, a); got != "Generated title" {
		t.Fatalf("the title labeled A %q", got)
	}
	if got := listed(t, c, a).Label; got != "Generated title" {
		t.Fatalf("workspace/list labeled A %q", got)
	}
	idle(c, a)
	c.call("session/send", map[string]string{"session_id": a, "text": "second"})
	idle(c, a)
	if got := listed(t, c, a).Label; got != "Generated title" {
		t.Fatalf("a later prompt relabeled A %q", got)
	}

	t.Log("a restart labels A with its stored title, and titles it no more")
	s.Close()
	s, err = newServer(st, cfg, 0, harnesses, MCP{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	c = connect(t, s)
	if got := listed(t, c, a).Label; got != "Generated title" {
		t.Fatalf("after a restart, A is labeled %q", got)
	}
	c.call("session/send", map[string]string{"session_id": a, "text": "third"})
	idle(c, a)

	t.Log("a title arriving after the user renamed the session replaces the user's title, and a quoted title of the longest length keeps every character")
	renamed, _ := create("Renamed early")
	titling = nextAsk()
	c.call("session/rename", map[string]string{"session_id": renamed, "title": "Mine"})
	if got := labelOf(c, renamed); got != "Mine" {
		t.Fatalf("the rename labeled the session %q", got)
	}
	full := "Generated title " + strings.Repeat("y", titleRunes-16)
	titling.reply <- reply{text: `"` + full + `"`}
	if got := labelOf(c, renamed); got != full {
		t.Fatalf("the late title labeled the session %q", got)
	}

	t.Log("a long first line is shortened, titling reads its start, and a failed title leaves it")
	line := strings.Repeat("é", titleInputRunes+10)
	long, label := create(line)
	if label != strings.Repeat("é", 47)+"…" {
		t.Fatalf("a long first line labeled its session %q", label)
	}
	// The image-only prompt and A's later prompts asked nothing, so this is
	// the next request.
	titling = nextAsk()
	if titling.text != titlingText(strings.Repeat("é", titleInputRunes)) {
		t.Fatalf("titling asked %d runes, not the first %d of the long prompt", utf8.RuneCountInString(titling.text), titleInputRunes)
	}
	titling.reply <- reply{err: errors.New("titling failed")}
	idle(c, long)

	t.Log("after a restart, a session whose titling failed is titled no more")
	s.Close()
	s, err = newServer(st, cfg, 0, harnesses, MCP{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	c = connect(t, s)
	c.call("session/send", map[string]string{"session_id": long, "text": "again"})
	idle(c, long)

	t.Log("a session destroyed while it is titled is labeled no more")
	doomed, _ := create("Doomed")
	// The long session's turn after the restart asked nothing, so this is
	// the next request.
	if titling = nextAsk(); titling.text != titlingText("Doomed") {
		t.Fatalf("titling asked %q, not for the doomed session", titling.text)
	}
	idle(c, doomed)
	c.call("session/destroy", map[string]string{"session_id": doomed})
	select {
	case <-titling.ctx.Done():
	case <-time.After(5 * time.Second):
		t.Fatal("destroying the session did not cancel its titling")
	}
	if got := labels(c, doomed); got != nil {
		t.Fatalf("a destroyed session was labeled %s", got)
	}

	t.Log("a later prompt that could not be stored labels a session its first prompt left unlabeled, and titles it")
	st.Close()
	c.call("session/send", map[string]string{"session_id": b, "text": "Unsaved title"})
	if got := labelOf(c, b); got != "Unsaved title" {
		t.Fatalf("session/labeled labeled B %q", got)
	}
	if titling = nextAsk(); titling.text != titlingText("Unsaved title") {
		t.Fatalf("titling asked %q, not for B's later prompt", titling.text)
	}
	titling.reply <- reply{err: errors.New("titling failed")}
	if got := labels(c, long); got != nil {
		t.Fatalf("a failed title labeled its session %s", got)
	}
	if got := listed(t, c, long).Label; got != strings.Repeat("é", 47)+"…" {
		t.Fatalf("a failed title left its session labeled %q", got)
	}
}

// New refuses a titling harness that cannot title sessions.
func TestTitlingHarnessNeedsAsk(t *testing.T) {
	cfg := &config.Config{Titling: config.Titling{Harness: "fake"}}
	_, err := open(openStore(t), cfg, 0, map[string]agent.Harness{"fake": {Start: fake.Start}}, MCP{}, os.TempDir(), "", openrouter.NewMemory(""))
	if err == nil || !strings.Contains(err.Error(), `"fake"`) {
		t.Fatalf("New returned %v", err)
	}
}

// A process that exits while a model and effort change is pending is replaced
// by one started with the change.
func TestConfigurationOutlivesItsProcess(t *testing.T) {
	dir := t.TempDir()
	args, exit := filepath.Join(dir, "args"), filepath.Join(dir, "exit")
	// Acknowledge the model but hold the effort control until told to exit.
	script := logStarts(args) + `
read initialize
printf '%s\n' '{"type":"control_response","response":{"subtype":"success","request_id":"initialize"}}'
read prompt
uuid=${prompt##*'"uuid":"'}; uuid=${uuid%%'"'*}
printf '{"type":"command_lifecycle","state":"started","command_uuid":"%s"}\n' "$uuid"
printf '%s\n' '{"type":"system","subtype":"session_state_changed","state":"idle"}'
read model
request=${model#*'"request_id":"'}; request=${request%%'"'*}
printf '{"type":"control_response","response":{"subtype":"success","request_id":"%s"}}\n' "$request"
read effort
while [ ! -e '` + exit + `' ]; do sleep .02; done
`
	standInClaude(t, dir, script)
	efforts := []config.Option{{ID: "low"}, {ID: "high"}}
	cfg := &config.Config{Harnesses: map[string]config.Harness{"claude": {
		Models: []config.Model{{ID: "m", Efforts: efforts}, {ID: "new", Efforts: efforts}},
	}}}
	s, err := newServer(openStore(t), cfg, 0, map[string]agent.Harness{"claude": claude.Harness("claude", false, "")}, MCP{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	c := connect(t, s)
	workspaceID := addWorkspace(t, c, dir)
	var created struct {
		ID string `json:"session_id"`
	}
	json.Unmarshal(c.call("session/create", map[string]string{
		"workspace_id": workspaceID, "harness": "claude", "model": "m", "effort": "low", "permission_mode": "auto", "text": "hi",
	}), &created)
	id := created.ID
	c.idle(id)

	c.call("session/configure", map[string]string{"session_id": id, "model": "new", "effort": "high"})
	want := func(p configuredParams, settings agent.Settings, pending *agent.ModelEffort) {
		t.Helper()
		if p.Settings != settings || (p.Pending == nil) != (pending == nil) || pending != nil && *p.Pending != *pending {
			t.Fatalf("settings %+v pending %+v, want %+v pending %+v", p.Settings, p.Pending, settings, pending)
		}
	}
	change := &agent.ModelEffort{Model: "new", Effort: "high"}
	want(c.configured(id), agent.Settings{Model: "m", Effort: "low", PermissionMode: agent.Auto}, change)
	beforeExit := agent.Settings{Model: "new", Effort: "low", PermissionMode: agent.Auto}
	want(c.configured(id), beforeExit, change)
	var got configuredParams
	json.Unmarshal(c.call("session/get", map[string]string{"session_id": id}), &got)
	want(got, beforeExit, change)
	if err := os.WriteFile(exit, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	afterExit := agent.Settings{Model: "new", Effort: "high", PermissionMode: agent.Auto}
	want(c.configured(id), afterExit, nil)
	c.update(id, "parked")
	got = configuredParams{}
	json.Unmarshal(c.call("session/get", map[string]string{"session_id": id}), &got)
	want(got, afterExit, nil)
	c.forget(id)
	c.call("session/send", map[string]string{"session_id": id, "text": "again"})
	c.update(id, "prompt")
	if lines := starts(t, args); len(lines) != 2 || !strings.Contains(lines[1], "--model=new --permission-mode=manual --effort=high") {
		t.Fatalf("the next process did not use the current settings: %q", lines)
	}
}

// lostNotice is the wording of the notice that Claude could not resume the
// conversation.
const lostNotice = "could not resume the earlier conversation"

// lost checks that the send that found the conversation gone succeeded, and
// that the prompt was then dropped with the lost notice and the session
// parked.
func lost(t *testing.T, c *client, sent message) {
	t.Helper()
	if sent.Error != nil {
		t.Fatalf("the send failed: %+v", sent.Error)
	}
	var reply struct {
		MessageID string `json:"message_id"`
	}
	json.Unmarshal(sent.Result, &reply)
	if cancelled := c.update(unresumable, "prompt_cancelled"); cancelled.MessageID != reply.MessageID || cancelled.Text != "hi" {
		t.Fatalf("the prompt was not dropped: %+v", cancelled)
	}
	if notice := c.update(unresumable, "exited"); notice.MessageID != reply.MessageID || !strings.Contains(notice.Error, lostNotice) {
		t.Fatalf("the transcript has no notice: %+v", notice)
	}
	c.update(unresumable, "parked")
}

// One session starting or stopping Claude holds up no request to another: a
// send replies before Claude has answered initialize, and another session's
// list_sessions answers while a destroy waits for Claude, ignoring SIGTERM, to
// exit.
func TestStartAndStopHoldUpNoOtherSession(t *testing.T) {
	dir := t.TempDir()
	gate, pidFile := filepath.Join(dir, "gate"), filepath.Join(dir, "pid")
	// A stand-in for Claude that ignores SIGTERM and answers initialize only
	// once the gate exists.
	script := "#!/bin/sh\n" + listsModels + "trap '' TERM\necho $$ > " + pidFile + "\nread line\n" +
		"while [ ! -e " + gate + " ]; do sleep .02; done\n" +
		`echo '{"type":"control_response","response":{"subtype":"success","request_id":"initialize"}}'` + "\n" +
		takePrompt +
		"exec cat >/dev/null\n"
	standInClaude(t, dir, script)
	st := openStore(t)
	storeParked(t, st, dir,
		&store.Session{ID: "session-a", Harness: "claude", Model: "m", PermissionMode: "manual"},
		&store.Session{ID: "session-b", Harness: "claude", Model: "m", PermissionMode: "manual"})
	s, err := newServer(st, &config.Config{}, 0, map[string]agent.Harness{"claude": claude.Harness("claude", false, "")}, MCP{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	pid := func() int {
		data, err := os.ReadFile(pidFile)
		if err != nil {
			t.Fatal(err)
		}
		pid, err := strconv.Atoi(strings.TrimSpace(string(data)))
		if err != nil {
			t.Fatal(err)
		}
		return pid
	}
	t.Cleanup(func() {
		if data, err := os.ReadFile(pidFile); err == nil {
			exec.Command("kill", "-9", strings.TrimSpace(string(data))).Run()
		}
	})
	c := connect(t, s)
	fromA := attach(t, s, "session-a")
	// stateOfB is B's state as A's list_sessions reports it, or empty when it
	// is not listed.
	stateOfB := func() string {
		t.Helper()
		text, refused := fromA.tool("list_sessions", map[string]any{})
		var sessions []struct {
			SessionID string `json:"session_id"`
			State     string `json:"state"`
		}
		if err := json.Unmarshal([]byte(text), &sessions); refused || err != nil {
			t.Fatalf("list_sessions returned %q", text)
		}
		for _, l := range sessions {
			if l.SessionID == "session-b" {
				return l.State
			}
		}
		return ""
	}

	var sent struct {
		MessageID string `json:"message_id"`
	}
	json.Unmarshal(c.call("session/send", map[string]string{"session_id": "session-b", "text": "hi"}), &sent)
	var got struct {
		State  string        `json:"state"`
		Queued []agent.Input `json:"queued"`
	}
	json.Unmarshal(c.call("session/get", map[string]string{"session_id": "session-b"}), &got)
	if got.State != "running" || len(got.Queued) != 1 || got.Queued[0].MessageID != sent.MessageID {
		t.Fatalf("a starting session does not show its prompt pending: %+v", got)
	}
	if state := stateOfB(); state != "running" {
		t.Fatalf("list_sessions listed the starting session as %q", state)
	}

	if err := os.WriteFile(gate, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if taken := c.update("session-b", "prompt"); taken.MessageID != sent.MessageID {
		t.Fatalf("the prompt held while Claude started was not taken: %+v", taken)
	}

	// The destroy waits for Claude to exit, holding up no other session
	// meanwhile, and the session takes no prompt while it waits.
	destroy := c.send("session/destroy", map[string]string{"session_id": "session-b"})
	c.update("session-b", "parked")
	if state := stateOfB(); state != "parked" {
		t.Fatalf("the session being destroyed is listed as %q", state)
	}
	if response := c.request("session/send", map[string]string{"session_id": "session-b", "text": "again"}); response.Error == nil ||
		response.Error.Message != "session is being deleted" {
		t.Fatalf("a send during the destroy returned %+v", response)
	}
	if response := c.request("session/destroy", map[string]string{"session_id": "session-b"}); response.Error == nil ||
		response.Error.Message != "session is being deleted" {
		t.Fatalf("a second destroy during the first returned %+v", response)
	}
	checkFiles := func(code int, reason string) {
		t.Helper()
		for method, path := range map[string]string{"session/list_folder": "", "session/read_file": "gate"} {
			response := c.request(method, map[string]string{"session_id": "session-b", "path": path})
			if response.Error == nil || response.Error.Code != code || response.Error.Message != reason {
				t.Fatalf("%s returned %+v, want %d %q", method, response, code, reason)
			}
		}
	}
	checkFiles(operationFailed, "session is being deleted")
	if err := syscall.Kill(pid(), 0); err != nil {
		t.Fatalf("Claude exited before list_sessions answered: %v", err)
	}
	if err := syscall.Kill(pid(), syscall.SIGKILL); err != nil {
		t.Fatal(err)
	}
	if response := c.response(destroy); response.Error != nil {
		t.Fatalf("session/destroy failed: %+v", response.Error)
	}
	if state := stateOfB(); state != "" {
		t.Fatalf("the destroyed session is listed as %q", state)
	}
	checkFiles(notFound, "session not found")
}

// A session destroyed while Claude starts or takes a configuration ends with
// session/destroyed: nothing its process held, such as the prompt or the
// configuration, reaches clients after it.
func TestDestroyWhileStartingOrConfiguring(t *testing.T) {
	dir := t.TempDir()
	started, configuring := filepath.Join(dir, "started"), filepath.Join(dir, "configuring")
	// A stand-in for Claude that answers initialize once the started gate
	// exists, takes a prompt, and marks the configuration it reads.
	script := "#!/bin/sh\n" + listsModels + "read line\n" +
		"while [ ! -e " + started + " ]; do sleep .02; done\n" +
		`echo '{"type":"control_response","response":{"subtype":"success","request_id":"initialize"}}'` + "\n" +
		takePrompt +
		`echo '{"type":"system","subtype":"session_state_changed","state":"idle"}'` + "\n" +
		"read line\ntouch " + configuring + "\n" +
		"exec cat >/dev/null\n"
	standInClaude(t, dir, script)
	cfg := &config.Config{Harnesses: map[string]config.Harness{"claude": {
		Models: []config.Model{{ID: "m", Efforts: []config.Option{{ID: "low"}, {ID: "high"}}}},
	}}}
	st := openStore(t)
	storeParked(t, st, dir,
		&store.Session{ID: "session-d", Harness: "claude", Model: "m", Effort: "low", PermissionMode: "manual"},
		&store.Session{ID: "session-b", Harness: "claude", Model: "m", Effort: "low", PermissionMode: "manual"})
	s, err := newServer(st, cfg, 0, map[string]agent.Harness{"claude": claude.Harness("claude", false, "")}, MCP{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	c := connect(t, s)
	endsDestroyed := func(id string) {
		t.Helper()
		c.call("workspace/list", map[string]any{})
		received := c.received(id)
		if len(received) == 0 || received[len(received)-1].Method != "session/destroyed" {
			t.Fatalf("session %s's last notification is not session/destroyed: %+v", id, received)
		}
	}

	// Starting: Claude has not answered initialize.
	c.call("session/send", map[string]string{"session_id": "session-d", "text": "hi"})
	c.call("session/destroy", map[string]string{"session_id": "session-d"})
	endsDestroyed("session-d")

	// Configuring: Claude has read the configuration and not acknowledged it.
	if err := os.WriteFile(started, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	c.call("session/send", map[string]string{"session_id": "session-b", "text": "hi"})
	c.idle("session-b")
	c.call("session/configure", map[string]string{"session_id": "session-b", "effort": "high"})
	expired := expiry(t)
	for !exists(configuring) {
		select {
		case <-expired:
			t.Fatal("Claude did not read the configuration")
		case <-time.After(20 * time.Millisecond):
		}
	}
	c.call("session/destroy", map[string]string{"session_id": "session-b"})
	endsDestroyed("session-b")
}

// A resume token whose conversation Claude no longer has, such as one whose
// transcript Claude deleted, drops one prompt with a notice in the
// transcript; the next send starts a new conversation.
func TestUnresumableConversationStartsAnew(t *testing.T) {
	for name, afterInitialize := range map[string]bool{"before initialize": false, "after initialize": true} {
		t.Run(name, func(t *testing.T) {
			st, _, c, args := unresumableSession(t, "", afterInitialize)

			lost(t, c, c.request("session/send", map[string]string{"session_id": unresumable, "text": "hi"}))
			var got struct {
				History []agent.Update `json:"history"`
			}
			json.Unmarshal(c.call("session/get", map[string]string{"session_id": unresumable}), &got)
			if len(got.History) != 2 || got.History[0].Type != "exited" || !strings.Contains(got.History[0].Error, lostNotice) || got.History[1].Type != "parked" {
				t.Fatalf("the notice was not recorded: %+v", got.History)
			}
			workspaces, err := st.Workspaces()
			if err != nil {
				t.Fatal(err)
			}
			if token := workspaces[0].Sessions[0].ResumeToken; token != "" {
				t.Fatalf("the stored token was kept: %q", token)
			}

			c.call("session/send", map[string]string{"session_id": unresumable, "text": "hi"})
			c.update(unresumable, "prompt")
			if lines := starts(t, args); len(lines) != 2 || !strings.Contains(lines[0], "--resume=gone") || strings.Contains(lines[1], "--resume") || !strings.Contains(lines[1], "--session-id=") {
				t.Fatalf("the next send did not start a new conversation: %q", lines)
			}
		})
	}
}

// A session forgets a conversation Claude no longer has even when storing
// that fails, so the next send starts a new one instead of failing again.
func TestUnresumableConversationForgottenWhenNotStored(t *testing.T) {
	st, _, c, args := unresumableSession(t, "", false)
	st.Close()
	lost(t, c, c.request("session/send", map[string]string{"session_id": unresumable, "text": "hi"}))
	c.call("session/send", map[string]string{"session_id": unresumable, "text": "hi"})
	c.update(unresumable, "prompt")
	if lines := starts(t, args); len(lines) != 2 || strings.Contains(lines[1], "--resume") {
		t.Fatalf("the next send did not start a new conversation: %q", lines)
	}
}

func TestMessageToUnresumableConversationLeavesOneNotice(t *testing.T) {
	_, s, c, args := unresumableSession(t, "sender-session", false)
	sender := attach(t, s, "sender-session")
	if text, refused := sender.tool("send_message", map[string]string{"to": unresumable, "text": "hi"}); refused {
		t.Fatal(text)
	}
	queued := c.update(unresumable, "prompt_queued")
	if u := c.update(unresumable, "prompt_cancelled"); u.MessageID != queued.MessageID {
		t.Fatalf("the message was not cancelled: %+v", u)
	}
	c.update(unresumable, "parked")
	var got struct {
		Queued  []agent.Input  `json:"queued"`
		History []agent.Update `json:"history"`
	}
	json.Unmarshal(c.call("session/get", map[string]string{"session_id": unresumable}), &got)
	if len(got.Queued) != 0 || len(got.History) != 2 || got.History[0].Type != "exited" || !strings.Contains(got.History[0].Error, lostNotice) ||
		got.History[1].Type != "parked" {
		t.Fatalf("a failed resume for a message left extra notices or pending messages: %+v", got)
	}
	c.updateWhere("sender-session", func(u agent.Update) bool {
		return u.Type == agent.UpdatePromptQueued && slices.ContainsFunc(u.Reports, func(r agent.Report) bool {
			return r.From == unresumable && strings.Contains(r.Text, "agent exited or failed to start")
		})
	})
	var recipientStarts []string
	for _, line := range starts(t, args) {
		if strings.Contains(line, unresumable) {
			recipientStarts = append(recipientStarts, line)
		}
	}
	if len(recipientStarts) != 1 {
		t.Fatalf("the process start was retried: %q", recipientStarts)
	}
}

// takePrompt is a step of a stand-in claude script: it reads a prompt and
// takes it, as Claude reports with command_lifecycle.
const takePrompt = `read prompt
uuid=${prompt##*'"uuid":"'}; uuid=${uuid%%'"'*}
printf '{"type":"command_lifecycle","state":"started","command_uuid":"%s"}\n' "$uuid"
`

// listsModels is a step of a stand-in claude script: it answers model
// discovery, which runs Claude without --model, with the models m and new at
// low and high effort.
const listsModels = `case "$*" in
  *--model=*) ;;
  *) echo '{"type":"control_response","response":{"subtype":"success","request_id":"initialize","response":{"models":[` +
	`{"value":"m","supportsEffort":true,"supportedEffortLevels":["low","high"]},` +
	`{"value":"new","supportsEffort":true,"supportedEffortLevels":["low","high"]}]}}}'; exit;;
esac
`

// logStarts is the head of a stand-in claude script: it answers model
// discovery and appends each session start's arguments to the file args as
// one line, which starts reads.
func logStarts(args string) string {
	return "#!/bin/sh\n" + listsModels + "printf '%s\\n' \"$(echo \"$@\" | tr '\\n' ' ')\" >> " + args + "\n"
}

// starts returns the arguments of each start the stand-in Claude recorded.
func starts(t *testing.T, args string) []string {
	t.Helper()
	recorded, err := os.ReadFile(args)
	if err != nil {
		t.Fatal(err)
	}
	return strings.Split(strings.TrimSpace(string(recorded)), "\n")
}

// unresumable is the ID of unresumableSession's session.
const unresumable = "unresumable-session"

// unresumableSession serves a stored session whose resume token Claude no
// longer has, the child of the session parent when parent is not empty. It
// returns the store, server, client, and the file where the stand-in Claude
// records its arguments.
func unresumableSession(t *testing.T, parent string, afterInitialize bool) (*store.Store, *Server, *client, string) {
	t.Helper()
	dir := t.TempDir()
	args := filepath.Join(dir, "args")
	initialize := "read line\n" +
		`echo '{"type":"control_response","response":{"subtype":"success","request_id":"initialize"}}'` + "\n"
	refuse := `echo '{"type":"result","subtype":"error_during_execution","is_error":true,"errors":["No conversation found with session ID: gone"]}'; exit 1`
	if afterInitialize {
		// Wait for Ox to handle initialize and write the prompt, without taking it.
		refuse = initialize + "read prompt || exit 2\n" + refuse
	}
	script := logStarts(args) + "case \"$*\" in *--resume=*)\n" + refuse + ";; esac\n" +
		initialize + takePrompt + "exec cat >/dev/null\n"
	standInClaude(t, dir, script)

	st := openStore(t)
	recipient := &store.Session{ID: unresumable, Harness: "claude", Model: "m", PermissionMode: agent.Auto, ResumeToken: "gone"}
	sessions := []*store.Session{recipient}
	if parent != "" {
		recipient.Child = &store.Child{ParentID: parent, Name: "unresumable", Title: "Unresumable"}
		sessions = []*store.Session{{ID: parent, Harness: "claude", Model: "m", PermissionMode: agent.Auto}, recipient}
	}
	storeParked(t, st, dir, sessions...)
	s, err := newServer(st, &config.Config{}, 0, map[string]agent.Harness{"claude": claude.Harness("claude", false, "")}, MCP{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	return st, s, connect(t, s), args
}

// A session keeps its conversation's resume token even when storing it fails,
// so the next process resumes the conversation.
func TestResumeTokenKeptWhenNotStored(t *testing.T) {
	dir := t.TempDir()
	args := filepath.Join(dir, "args")
	// A stand-in for Claude that answers one prompt and exits.
	script := logStarts(args) +
		"read line\n" +
		`echo '{"type":"control_response","response":{"subtype":"success","request_id":"initialize"}}'` + "\n" +
		"read prompt\n" +
		`echo '{"type":"result","subtype":"success","session_id":"11111111-1111-4111-8111-111111111111","is_error":false,"result":"done"}'` + "\n"
	standInClaude(t, dir, script)

	st := openStore(t)
	storeParked(t, st, dir, &store.Session{ID: "s", Harness: "claude", Model: "m", PermissionMode: agent.Auto})
	s, err := newServer(st, &config.Config{}, 0, map[string]agent.Harness{"claude": claude.Harness("claude", false, "")}, MCP{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	c := connect(t, s)

	st.Close()
	c.call("session/send", map[string]string{"session_id": "s", "text": "hi"})
	c.update("s", "exited")
	c.update("s", "parked")
	c.forget("s")
	c.call("session/send", map[string]string{"session_id": "s", "text": "again"})
	c.update("s", "result")
	lines := starts(t, args)
	if len(lines) != 2 || !strings.Contains(lines[1], "--resume=") {
		t.Fatalf("the next process did not resume the conversation: %q", lines)
	}
}

func TestClaudeApprovalRequiresInput(t *testing.T) {
	_, c, _ := claudeReporting(t, takePrompt+`echo '{"type":"control_request","request_id":"q","request":{"subtype":"can_use_tool","tool_name":"AskUserQuestion","requires_user_interaction":true,"input":{"questions":[]}}}'
exec cat >/dev/null
`)
	c.call("session/send", map[string]string{"session_id": "child", "text": "ask"})
	asked := c.update("child", agent.UpdateApproval)
	params := map[string]any{"session_id": "child", "request_id": asked.RequestID, "response": agent.Allow{}}
	if r := c.request("session/approve", params); r.Error == nil || r.Error.Code != jsonrpc.InvalidParams || !strings.Contains(r.Error.Message, "updatedInput") {
		t.Fatalf("allow without input: %+v", r.Error)
	}
	params["response"] = agent.Deny{}
	c.call("session/approve", params)
}

// An approval reaches every client and a reloaded snapshot, refuses an answer
// that is not an allow or deny response, takes one answer, which reaches the
// harness as sent, and is refused once answered.
func TestApprovalAnsweredOnce(t *testing.T) {
	s := fakeServer(t, openStore(t), 0)
	c, other := connect(t, s), connect(t, s)
	workspaceID := addWorkspace(t, c, t.TempDir())
	id := createFake(t, c, workspaceID, "first", nil)
	approve := func(requestID, response string) message {
		return c.request("session/approve", map[string]any{"session_id": id, "request_id": requestID, "response": json.RawMessage(response)})
	}

	if idle := approve("none", `{}`); idle.Error == nil || idle.Error.Code != -32602 {
		t.Fatalf("an invalid answer was taken: %+v", idle.Error)
	}
	if idle := approve("none", `{"behavior":"allow"}`); idle.Error == nil || idle.Error.Code != approvalNotPending {
		t.Fatalf("an idle session took an answer: %+v", idle.Error)
	}
	if idle := c.request("session/interrupt", map[string]string{"session_id": id}); idle.Error != nil {
		t.Fatalf("an idle session refused an interrupt: %+v", idle.Error)
	}
	c.call("session/send", map[string]string{"session_id": id, "text": `approve Bash {"command":"ls"}`})
	asked := c.update(id, "approval")
	if seen := other.update(id, "approval"); seen.RequestID != asked.RequestID {
		t.Fatalf("another client saw a different approval: %+v", seen)
	}
	held := func() {
		t.Helper()
		var snapshot struct {
			State     string           `json:"state"`
			Approvals []agent.Approval `json:"approvals"`
		}
		json.Unmarshal(c.call("session/get", map[string]string{"session_id": id}), &snapshot)
		if snapshot.State != "requires_action" || len(snapshot.Approvals) != 1 || snapshot.Approvals[0].RequestID != asked.RequestID ||
			!strings.Contains(string(snapshot.Approvals[0].Request), `"input":{"command":"ls"}`) {
			t.Fatalf("the snapshot does not hold the approval: %+v", snapshot)
		}
	}
	held()
	if r := approve(asked.RequestID, `{"behavior":"allow","interrupt":true}`); r.Error == nil || r.Error.Code != -32602 {
		t.Fatalf("an invalid answer was taken: %+v", r.Error)
	}
	held()

	response := `{"behavior":"allow","updatedInput":{"n":9007199254740993}}`
	if r := approve(asked.RequestID, response); r.Error != nil {
		t.Fatalf("the answer was refused: %+v", r.Error)
	}
	if answered := c.update(id, "approval_answered"); answered.RequestID != asked.RequestID {
		t.Fatalf("approval_answered names another request: %+v", answered)
	}
	if answered := other.update(id, "approval_answered"); answered.RequestID != asked.RequestID {
		t.Fatalf("another client was not told the approval was answered: %+v", answered)
	}
	if result := c.update(id, "tool_result"); result.Result.Text != response {
		t.Fatalf("the harness received %q", result.Result.Text)
	}
	if again := approve(asked.RequestID, response); again.Error == nil || again.Error.Code != approvalNotPending {
		t.Fatalf("an answered approval took a second answer: %+v", again.Error)
	}
}

// A prompt sent while the harness works is queued until the
// harness takes it or Stop drops it.
func TestPromptQueuedWhileClaudeWorks(t *testing.T) {
	s := fakeServer(t, openStore(t), 0)
	c := connect(t, s)
	workspaceID := addWorkspace(t, c, t.TempDir())

	for _, ending := range []string{"stop", "allow", "follow-ups"} {
		t.Run(ending, func(t *testing.T) {
			c.t = t
			wire := newTape(t, s)
			id := createFake(t, c, workspaceID, "approve Bash {}", nil)
			asked := c.update(id, "approval")
			c.forget(id)
			update := func(kind, state string) map[string]any {
				t.Helper()
				return wire.await("session/update", id, func(p map[string]any) bool {
					return p["type"] == kind && (state == "" || p["state"] == state)
				})
			}
			start := func(u map[string]any) time.Time {
				t.Helper()
				stamp, _ := u["turn_started_at"].(string)
				at, err := time.Parse(time.RFC3339Nano, stamp)
				if err != nil || stamp != u["time"] {
					t.Fatalf("turn did not start at update time: %v", u)
				}
				return at
			}
			start(update("state", "running"))
			first := update("prompt", "")
			began := start(first)
			if u := update("state", "requires_action"); u["turn_started_at"] != first["turn_started_at"] || !listed(t, c, id).TurnStartedAt.Equal(began) {
				t.Fatalf("approval changed the turn start: %v", u)
			}

			if ending == "follow-ups" {
				checkFollowUpTurns(t, c, wire, id, first["message_id"].(string), asked.RequestID)
				return
			}
			const nextPrompt = "approve Read {}"
			var sent struct {
				MessageID string `json:"message_id"`
			}
			json.Unmarshal(c.call("session/send", map[string]string{"session_id": id, "text": nextPrompt}), &sent)
			if queued := c.update(id, "prompt_queued"); queued.MessageID != sent.MessageID || queued.Text != nextPrompt {
				t.Fatalf("prompt_queued names another prompt: %+v", queued)
			}
			var again string
			if ending == "stop" {
				again = sendUserPrompt(t, c, id, "again")
			}
			var snapshot struct {
				Queued []agent.Input `json:"queued"`
			}
			json.Unmarshal(c.call("session/get", map[string]string{"session_id": id}), &snapshot)
			if len(snapshot.Queued) == 0 || snapshot.Queued[0].MessageID != sent.MessageID || snapshot.Queued[0].Text != nextPrompt || (again != "" && (len(snapshot.Queued) != 2 || snapshot.Queued[1].MessageID != again || again == sent.MessageID)) {
				t.Fatalf("the snapshot does not hold the queued prompt: %+v", snapshot.Queued)
			}

			var history struct {
				History []agent.Update `json:"history"`
			}
			switch ending {
			case "stop":
				c.call("session/interrupt", map[string]string{"session_id": id})
				if cancelled := c.update(id, "prompt_cancelled"); cancelled.MessageID != sent.MessageID || cancelled.Text != nextPrompt {
					t.Fatalf("prompt_cancelled names another prompt: %+v", cancelled)
				}
				if u := c.update(id, "prompt_cancelled"); u.MessageID != again {
					t.Fatal(u)
				}
				c.idle(id)
				json.Unmarshal(c.call("session/get", map[string]string{"session_id": id}), &history)
				for _, u := range history.History {
					if u.Type == "prompt" && u.MessageID == sent.MessageID {
						t.Fatalf("the dropped prompt is in the history: %+v", history.History)
					}
				}
			case "allow":
				c.call("session/approve", map[string]any{"session_id": id, "request_id": asked.RequestID, "response": json.RawMessage(`{"behavior":"allow"}`)})
				if u := update("state", "running"); u["turn_started_at"] != first["turn_started_at"] {
					t.Fatalf("resuming changed the turn start: %v", u)
				}
				if taken := c.update(id, "prompt"); taken.MessageID != sent.MessageID || taken.Text != nextPrompt {
					t.Fatalf("the queued prompt was not taken: %+v", taken)
				}
				next := start(update("prompt", ""))
				asked := c.update(id, "approval")
				if !next.After(began) || !listed(t, c, id).TurnStartedAt.Equal(next) {
					t.Fatalf("taking a queued prompt did not publish a new start: %v", next)
				}
				c.call("session/approve", map[string]any{"session_id": id, "request_id": asked.RequestID, "response": json.RawMessage(`{"behavior":"allow"}`)})
				if result := c.update(id, "result"); result.MessageID != sent.MessageID || result.Result.Text != "You said: "+nextPrompt {
					t.Fatalf("the taken prompt did not reply: %+v", result)
				}
			}
			if idle := update("state", "idle"); idle["turn_started_at"] != nil || !listed(t, c, id).TurnStartedAt.IsZero() {
				t.Fatalf("idle session kept a turn start: %v", idle)
			}
		})
	}
}

// Aliases and concurrent requests for a directory all name one workspace.
func TestSameDirectoryIsOneWorkspace(t *testing.T) {
	s, err := newServer(openStore(t), &config.Config{}, 0, nil, MCP{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	c := connect(t, s)
	dir := t.TempDir()
	link := filepath.Join(t.TempDir(), "link")
	if err := os.Symlink(dir, link); err != nil {
		t.Fatal(err)
	}
	first := addWorkspace(t, c, dir)
	if again := addWorkspace(t, c, link); first != again {
		t.Fatalf("the directory and a symlink to it are two workspaces: %s, %s", first, again)
	}
	parent := addWorkspace(t, c, filepath.Dir(dir))
	if viaParent := addWorkspace(t, c, link+"/.."); parent != viaParent {
		t.Fatalf("the path through a symlink followed by .. named another workspace: %s, %s", parent, viaParent)
	}

	workspaceID := func(data json.RawMessage) string {
		t.Helper()
		var w struct {
			ID string `json:"workspace_id"`
		}
		if err := json.Unmarshal(data, &w); err != nil || w.ID == "" {
			t.Fatalf("missing workspace_id in %s: %v", data, err)
		}
		return w.ID
	}
	create, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": "workspace/create", "params": map[string]string{"path": t.TempDir()}})
	const requests = 8
	replies := make(chan *jsonrpc.Response, requests)
	for range requests {
		go func() { replies <- answer(s, string(create)) }()
	}
	var concurrent string
	for range requests {
		reply := <-replies
		if reply.Error != nil {
			t.Fatal(reply.Error)
		}
		result, _ := json.Marshal(reply.Result)
		id := workspaceID(result)
		if concurrent != "" && concurrent != id {
			t.Fatalf("concurrent creates returned different workspaces: %s, %s", concurrent, id)
		}
		concurrent = id
	}
	// The connection receives every announcement before this reply.
	c.call("workspace/list", map[string]any{})
	c.drain()
	var announced []string
	for _, m := range c.backlog {
		if m.Method == "workspace/created" {
			announced = append(announced, workspaceID(m.Params))
		}
	}
	if want := []string{first, parent, concurrent}; !slices.Equal(announced, want) {
		t.Fatalf("announced workspaces %v, want %v", announced, want)
	}
}

// gatedReap is an agent whose processes are reaped only once its gate is
// closed.
type gatedReap struct {
	agent.Agent
	gate <-chan struct{}
}

func (a gatedReap) Reaped() <-chan struct{} {
	return a.gate
}

// A delete waits for the processes of an agent that parked earlier to exit.
func TestDestroyWaitsForParkedProcesses(t *testing.T) {
	st := openStore(t)
	synctest.Test(t, func(t *testing.T) {
		gate := make(chan struct{})
		start := func(o agent.Options) (agent.Agent, error) {
			a, err := fake.Start(o)
			return gatedReap{a, gate}, err
		}
		s, err := newServer(st, fakeConfig(0), 50*time.Millisecond, map[string]agent.Harness{"fake": {Start: start}}, MCP{})
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(s.Close)
		reap := sync.OnceFunc(func() { close(gate) })
		t.Cleanup(reap)
		c := bubbleClient(t, s)
		id := createFake(t, c, addWorkspace(t, c, t.TempDir()), "hi", nil)
		c.update(id, "parked")

		destroy := c.send("session/destroy", map[string]string{"session_id": id})
		synctest.Wait()
		c.drain()
		for _, m := range c.backlog {
			if string(m.ID) == destroy || m.Method == "session/destroyed" {
				t.Fatalf("session/destroy completed before the parked agent was reaped: %+v", m)
			}
		}
		reap()
		if response := c.response(destroy); response.Error != nil {
			t.Fatalf("session/destroy failed: %+v", response.Error)
		}
		c.next(func(m message) bool { return m.Method == "session/destroyed" && m.sessionID() == id })
	})
}

// Shutdown joins a committed family delete whether it succeeds or the store
// refuses it.
func TestShutdownFinishesCommittedDelete(t *testing.T) {
	for _, outcome := range []string{"success", "store refusal"} {
		t.Run(outcome, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "ox.db")
			st, err := store.Open(path)
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { st.Close() })
			const parent, child = "parent", "child"
			kid := fakeSession(child)
			kid.Child = &store.Child{ParentID: parent, Name: child, Title: "Child"}
			storeParked(t, st, t.TempDir(), fakeSession(parent), kid)
			if outcome == "store refusal" {
				db, err := sql.Open("sqlite", path)
				if err != nil {
					t.Fatal(err)
				}
				defer db.Close()
				if _, err := db.Exec(`CREATE TRIGGER refuse BEFORE DELETE ON sessions BEGIN SELECT RAISE(ABORT, 'delete refused'); END`); err != nil {
					t.Fatal(err)
				}
			}

			synctest.Test(t, func(t *testing.T) {
				gate := make(chan struct{})
				start := func(o agent.Options) (agent.Agent, error) {
					a, err := fake.Start(o)
					return gatedReap{a, gate}, err
				}
				s, err := newServer(st, fakeConfig(1), 0, map[string]agent.Harness{"fake": {Start: start}}, MCP{})
				if err != nil {
					t.Fatal(err)
				}
				t.Cleanup(s.Close)
				reap := sync.OnceFunc(func() { close(gate) })
				t.Cleanup(reap)
				c := bubbleClient(t, s)
				for _, id := range []string{parent, child} {
					sendUserPrompt(t, c, id, "hi")
					c.idle(id)
				}
				destroy := c.send("session/destroy", map[string]string{"session_id": parent})
				c.update(parent, agent.UpdateParked)
				closed := make(chan struct{})
				go func() {
					s.Close()
					close(closed)
				}()
				synctest.Wait()
				select {
				case <-closed:
					t.Fatal("Close returned while the delete was still waiting for processes")
				default:
				}
				reap()
				synctest.Wait()
				select {
				case <-closed:
				default:
					t.Fatal("Close did not return after the delete finished")
				}

				response := c.response(destroy)
				wantRows := 0
				if outcome == "store refusal" {
					wantRows = 2
					if response.Error == nil || !strings.Contains(response.Error.Message, "delete refused") {
						t.Fatalf("destroy did not report the store refusal: %+v", response.Error)
					}
				} else {
					if response.Error != nil {
						t.Fatalf("committed destroy failed: %+v", response.Error)
					}
					for _, id := range []string{child, parent} {
						c.next(func(m message) bool { return m.Method == "session/destroyed" && m.sessionID() == id })
					}
				}
				workspaces, err := st.Workspaces()
				if err != nil {
					t.Fatal(err)
				}
				if got := len(workspaces[0].Sessions); got != wantRows {
					t.Fatalf("after Close, the store lists %d sessions, want %d", got, wantRows)
				}
			})
		})
	}
}

// A destroy admitted before Close must still refuse on its owner if shutdown
// has begun by the time the owner checks the family.
func TestDestroyRefusedOnceShutdownBegins(t *testing.T) {
	st := openStore(t)
	const id = "session"
	storeParked(t, st, t.TempDir(), fakeSession(id))
	s := fakeServer(t, st, 0)
	c := connect(t, s)
	sendUserPrompt(t, c, id, "hi")
	c.idle(id)

	s.mu.Lock()
	sess := s.sessions[id]
	s.closed = true
	s.mu.Unlock()
	reply := make(chan error, 1)
	if !sess.post(func() { sess.destroy(func(err error) { reply <- err }) }) {
		t.Fatal("session ended before the destroy reached it")
	}
	if err := <-reply; !errors.Is(err, errShuttingDown) {
		t.Fatalf("destroy during shutdown returned %v, want %v", err, errShuttingDown)
	}
	running := make(chan bool, 1)
	if !sess.post(func() { running <- !sess.deleting() && sess.agent() != nil }) || !<-running {
		t.Fatal("the refused destroy stopped the session")
	}
	workspaces, err := st.Workspaces()
	if err != nil {
		t.Fatal(err)
	}
	if rows := workspaces[0].Sessions; len(rows) != 1 || rows[0].ID != id {
		t.Fatalf("the refused destroy changed the stored sessions: %+v", rows)
	}
}

// Shutdown stops the current agent even when a parked agent is still exiting.
func TestShutdownStopsAgentBeforeWaitingForReaping(t *testing.T) {
	cfg := &config.Config{Harnesses: map[string]config.Harness{"fake": {
		Models: []config.Model{{ID: "m"}},
	}}}
	gate := make(chan struct{})
	start := func(o agent.Options) (agent.Agent, error) {
		a, err := fake.Start(o)
		return gatedReap{a, gate}, err
	}
	s, err := newServer(openStore(t), cfg, 50*time.Millisecond, map[string]agent.Harness{"fake": {Start: start}}, MCP{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	reap := sync.OnceFunc(func() { close(gate) })
	t.Cleanup(reap)
	c := connect(t, s)
	id := createFake(t, c, addWorkspace(t, c, t.TempDir()), "hi", nil)
	c.update(id, "parked")
	sendUserPrompt(t, c, id, "approve Read {}")
	c.update(id, "approval")

	closed := make(chan struct{})
	go func() {
		s.Close()
		close(closed)
	}()
	c.update(id, "parked")
	select {
	case <-closed:
		t.Fatal("shutdown returned before the agents were reaped")
	default:
	}
	reap()
	<-closed
}

// An archive or another delete of a family is refused while a member's delete
// waits for its processes to exit.
func TestFamilyRefusedWhileMemberDeletes(t *testing.T) {
	cfg := &config.Config{Harnesses: map[string]config.Harness{"fake": {
		Models: []config.Model{{ID: "m"}},
	}}, MaxChildDepth: 1}
	gate := make(chan struct{})
	start := func(o agent.Options) (agent.Agent, error) {
		a, err := fake.Start(o)
		return gatedReap{a, gate}, err
	}
	s, err := newServer(openStore(t), cfg, 0, map[string]agent.Harness{"fake": {Start: start}}, MCP{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	c := connect(t, s)
	parent := createFake(t, c, addWorkspace(t, c, t.TempDir()), "parent", nil)
	c.idle(parent)
	child := attach(t, s, parent).child(map[string]string{"name": "kid", "title": "Kid", "message": "hello"}).SessionID
	c.idle(child)
	reportsTaken(t, c, parent, map[string]int{child: 1})

	destroy := c.send("session/destroy", map[string]string{"session_id": child})
	c.update(child, "parked")
	refused := c.request("session/archive", map[string]string{"session_id": parent})
	if refused.Error == nil || refused.Error.Code != sessionBusy {
		t.Fatalf("archiving the parent of a session being deleted got %+v, not %d", refused.Error, sessionBusy)
	}
	refused = c.request("session/destroy", map[string]string{"session_id": parent})
	if refused.Error == nil || refused.Error.Message != "session is being deleted" {
		t.Fatalf("deleting the parent of a session being deleted got %+v", refused.Error)
	}
	close(gate)
	if response := c.response(destroy); response.Error != nil {
		t.Fatalf("deleting the child failed: %+v", response.Error)
	}
	c.call("session/archive", map[string]string{"session_id": parent})
}

// configuringAgent lets a test decide when a configuration starts.
type configuringAgent struct {
	agent.Agent
	start func(func())
}

func (a configuringAgent) Configure(change agent.ModelEffort, done func(error)) {
	a.start(func() { a.Agent.Configure(change, done) })
}

// messaging holds top-level sessions A and C and A's children B and D, stored
// parked, with D on a harness that cannot be launched. A has run its first
// prompt.
type messaging struct {
	t                   *testing.T
	c                   *client
	fromA, fromB, fromC *client
	a, b, cs, d         string
	dir                 string
	configuring         <-chan func() // release on B's owner when the test permits
	ownerB              *session
	asked               <-chan string // the text of each titling request
}

func newMessaging(t *testing.T) *messaging {
	t.Helper()
	cfg := &config.Config{Harnesses: map[string]config.Harness{
		"fake":   {Models: []config.Model{{ID: "m"}, {ID: "n"}}},
		"broken": {Models: []config.Model{{ID: "m"}}},
	}, MaxChildDepth: 1}
	configuring := make(chan func(), 1)
	start := func(o agent.Options) (agent.Agent, error) {
		a, err := fake.Start(o)
		return configuringAgent{a, func(apply func()) { configuring <- apply }}, err
	}
	broken := func(agent.Options) (agent.Agent, error) { return nil, errors.New("no such harness binary") }
	asked := make(chan string, 16)
	cfg.Titling = config.Titling{Harness: "titler"}
	titler := agent.Harness{Ask: func(ctx context.Context, model, effort, instructions, text string) (string, error) {
		asked <- text
		return fake.Ask(ctx, model, effort, instructions, text)
	}}
	st, dir := openStore(t), t.TempDir()
	a, b, cs, d := "session-a", "session-b", "session-c", "session-d"
	var records []*store.Session
	seeded := time.Now()
	for i, id := range []string{a, b, cs, d} {
		r := fakeSession(id)
		r.CreatedAt = seeded.Add(time.Duration(i) * time.Second)
		switch id {
		case b:
			r.Child = &store.Child{ParentID: a, Name: "b", Title: "B"}
		case d:
			r.Harness, r.Child = "broken", &store.Child{ParentID: a, Name: "d", Title: "D"}
		}
		records = append(records, r)
	}
	storeParked(t, st, dir, records...)
	s, err := newServer(st, cfg, 0, map[string]agent.Harness{"fake": {Start: start}, "broken": {Start: broken}, "titler": titler}, MCP{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	c := connect(t, s)
	c.call("session/send", map[string]string{"session_id": a, "text": "first from A\nmore"})
	c.idle(a)
	return &messaging{t: t, c: c, fromA: attach(t, s, a), fromB: attach(t, s, b), fromC: attach(t, s, cs), a: a, b: b, cs: cs, d: d, dir: dir, configuring: configuring, ownerB: s.sessions[b], asked: asked}
}

// peerEntry is a session's list_sessions entry.
type peerEntry struct {
	SessionID string `json:"session_id"`
	Label     string `json:"label"`
	Workspace string `json:"workspace"`
	Directory string `json:"directory"`
	Harness   string `json:"harness"`
	agent.Settings
	State string `json:"state"`
}

// list is A's list_sessions, which lists B, C, and D, oldest first.
func (ms *messaging) list() map[string]peerEntry {
	ms.t.Helper()
	text, refused := ms.fromA.tool("list_sessions", map[string]any{})
	var sessions []peerEntry
	if err := json.Unmarshal([]byte(text), &sessions); refused || err != nil {
		ms.t.Fatalf("list_sessions returned %q", text)
	}
	byID := map[string]peerEntry{}
	var order []string
	for _, l := range sessions {
		byID[l.SessionID] = l
		order = append(order, l.SessionID)
	}
	if strings.Join(order, ",") != strings.Join([]string{ms.b, ms.cs, ms.d}, ",") {
		ms.t.Fatalf("list_sessions listed %v, not the other sessions oldest first", order)
	}
	return byID
}

// runB has the user run a turn on B, which starts it.
func (ms *messaging) runB() {
	ms.t.Helper()
	ms.c.call("session/send", map[string]string{"session_id": ms.b, "text": "start"})
	ms.c.idle(ms.b)
}

// waiting queues A's messages, then a user steer, behind B's pending approval.
func (ms *messaging) waiting(userText string, messages ...string) (agent.Update, []agent.Update) {
	t, c, a, b := ms.t, ms.c, ms.a, ms.b
	t.Helper()
	c.forget(b)
	c.call("session/send", map[string]string{"session_id": b, "text": "approve T {}"})
	asked := c.update(b, "approval")
	later := queueLater(t, c, b, "separate task")
	queueLater(t, c, b, "another separate task")
	c.forget(b)
	var inputs []agent.Update
	var waiting []string
	for _, text := range messages {
		receipt, refused := ms.fromA.tool("send_message", map[string]string{"to": b, "text": text})
		u := c.update(b, "prompt_queued")
		if refused || u.From != a || u.FromLabel != "first from A" || u.Text != text || u.MessageID == "" || receipt != "Accepted "+u.MessageID+" for "+b+"." {
			t.Fatal(receipt, u)
		}
		inputs = append(inputs, u)
		waiting = append(waiting, u.MessageID)
	}
	c.call("session/send", map[string]string{"session_id": b, "text": userText})
	queued := c.update(b, "prompt_queued")
	if queued.From != "" || queued.Text != userText {
		t.Fatalf("prompt_queued is not the user's prompt: %+v", queued)
	}
	inputs = append(inputs, queued)
	var got struct {
		Queued []agent.Input `json:"queued"`
	}
	json.Unmarshal(c.call("session/get", map[string]string{"session_id": b}), &got)
	if len(got.Queued) != len(inputs) {
		t.Fatal(got.Queued)
	}
	for i, u := range inputs {
		if got.Queued[i].MessageID != u.MessageID || got.Queued[i].From != u.From {
			t.Fatal(got.Queued)
		}
	}
	if rows := readQueues(t, c, b).FollowUps; len(rows) != 2 || rows[0].MessageID != later {
		t.Fatalf("steering consumed follow-ups: %+v", rows)
	}
	if text, refused := ms.fromA.tool("read_session", map[string]string{"to": b}); refused || strings.Contains(text, later) || strings.Contains(text, "separate task") || !strings.Contains(text, "Tool: T\n") || !strings.HasSuffix(text, fmt.Sprintf("(waiting for approval: T, %d queued; waiting: %s)", len(inputs), strings.Join(waiting, ", "))) || slices.ContainsFunc(waiting, func(id string) bool { return strings.Contains(text, "[taken "+id+"]") }) {
		t.Fatalf("read_session of a waiting session returned %q, %v", text, refused)
	}
	c.forget(b)
	return asked, inputs
}

// notified waits for the notice that Stop on B dropped A's message, text,
// and for A's model to receive it, past the reports of B's turns.
func (ms *messaging) notified(text string) {
	t, c, a, b := ms.t, ms.c, ms.a, ms.b
	t.Helper()
	want := agent.Report{From: b, FromLabel: "B", FromName: "b", Text: "Ox dropped your message because the user stopped this session before it took the message. Your message began:\n\n" + text}
	c.updateWhere(a, func(u agent.Update) bool {
		return u.Type == agent.UpdatePromptQueued && u.From == "" && slices.Contains(u.Reports, want)
	})
	c.updateWhere(a, func(u agent.Update) bool {
		return u.Type == agent.UpdateResult && strings.Contains(u.Result.Text, reportWrapper) && strings.Contains(u.Result.Text, want.Text)
	})
}

// configureB changes B's model to n and returns once B's agent is
// configuring.
func (ms *messaging) configureB() func() {
	ms.t.Helper()
	ms.c.call("session/configure", map[string]string{"session_id": ms.b, "model": "n"})
	select {
	case finish := <-ms.configuring:
		return func() { ms.ownerB.post(finish) }
	case <-expiry(ms.t):
		ms.t.Fatal("the configuration did not start")
		return nil
	}
}

// Claude in one session lists the others and sends its children messages,
// which reach the recipient as prompts with their sender. A message starts a
// parked child.
func TestSendMessageStartsParkedChild(t *testing.T) {
	ms := newMessaging(t)
	c, fromA, a, b, cs, dir := ms.c, ms.fromA, ms.a, ms.b, ms.cs, ms.dir

	t.Log("the user's first prompt titles a top-level session")
	select {
	case got := <-ms.asked:
		if got != "<message>\nfirst from A\nmore\n</message>" {
			t.Fatalf("titling asked %q", got)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("titling was not asked for A's first prompt")
	}
	if got := ms.list()[b]; got != (peerEntry{SessionID: b, Label: "B", Workspace: dir, Directory: dir, Harness: "fake",
		Model: "m", PermissionMode: "manual", State: "parked"}) {
		t.Fatalf("list_sessions listed %+v", got)
	}

	t.Log("a message starts a parked child")
	c.forget(b)
	receipt, refused := fromA.tool("send_message", map[string]string{"to": b, "text": "/clear"})
	if refused {
		t.Fatal(receipt)
	}
	queued := c.update(b, "prompt_queued")
	if receipt != "Accepted "+queued.MessageID+" for "+b+"." {
		t.Fatalf("receipt %q, queued %+v", receipt, queued)
	}
	if taken := c.update(b, "prompt"); taken.From != a || taken.FromLabel != "first from A" || taken.Text != "/clear" || taken.MessageID == "" || taken.MessageID != queued.MessageID {
		t.Fatalf("the message was not taken with its sender: %+v", taken)
	}
	t.Log("a read shows the reply as it streams")
	c.update(b, "text_delta")
	if text, refused := fromA.tool("read_session", map[string]string{"to": b}); refused || !strings.Contains(text, "Assistant: You") || !strings.HasSuffix(text, "(running)") {
		t.Fatalf("read_session of a streaming session returned %q, %v", text, refused)
	}
	reply := c.update(b, "result").Result.Text
	for _, want := range []string{a, `("first from A")`, "/clear"} {
		if !strings.Contains(reply, want) {
			t.Fatalf("the model received %q, without %q", reply, want)
		}
	}
	if !strings.Contains(reply, "not the user") || !strings.Contains(reply, "final reply") {
		t.Fatalf("the model received %q, without its authority and where its reply goes", reply)
	}
	c.idle(b)
	var got struct {
		Queued  []agent.Input  `json:"queued"`
		History []agent.Update `json:"history"`
	}
	json.Unmarshal(c.call("session/get", map[string]string{"session_id": b}), &got)
	if first := got.History[0]; got.Queued == nil || len(got.Queued) != 0 || first.Type != "prompt" || first.From != a || first.FromLabel != "first from A" || first.Text != "/clear" {
		t.Fatalf("the history does not hold the message as sent: %+v", got.History)
	}

	sessions := ms.list()
	if got := sessions[b]; got.Label != "B" || got.State != "idle" {
		t.Fatalf("B is listed as %+v", got)
	}
	if got := sessions[cs]; got.Label != "New Session" || got.State != "parked" {
		t.Fatalf("C is listed as %+v", got)
	}
}

// Inputs queued while a child waits on an approval are taken in order once
// it is answered, each announced once.
func TestMessagesWaitBehindQueuedInputs(t *testing.T) {
	ms := newMessaging(t)
	c, b := ms.c, ms.b

	t.Log("inputs wait their turn in order")
	approval, waitingInputs := ms.waiting("same correction", "one more report", "same correction")
	c.call("session/approve", map[string]any{"session_id": b, "request_id": approval.RequestID, "response": json.RawMessage(`{"behavior":"allow"}`)})
	for _, want := range waitingInputs {
		if taken := c.update(b, "prompt"); taken.MessageID != want.MessageID || taken.From != want.From || taken.Text != want.Text || taken.FromLabel != want.FromLabel {
			t.Fatalf("the next input %+v was not taken: %+v", want, taken)
		}
	}
	reply := c.update(b, "result")
	if reply.MessageID != waitingInputs[2].MessageID || !strings.Contains(reply.Result.Text, "one more report") || strings.Count(reply.Result.Text, "same correction") != 2 {
		t.Fatal(reply)
	}
	if text, refused := ms.fromA.tool("read_session", map[string]string{"to": b}); refused || strings.Count(text, "[taken "+waitingInputs[1].MessageID+"]: same correction") != 1 || strings.Contains(text, "waiting:") {
		t.Fatalf("after uptake: %q", text)
	}
	for _, u := range c.updates(b) {
		if u.Type == "prompt_queued" && slices.ContainsFunc(waitingInputs, func(want agent.Update) bool { return u.MessageID == want.MessageID }) {
			t.Fatalf("an input was announced again when taken: %+v", u)
		}
	}
	c.call("session/interrupt", map[string]string{"session_id": b})
	c.idle(b)
}

// Stop drops every input Claude has not taken and tells the sender of each
// message.
func TestStopDropsUntakenInputs(t *testing.T) {
	ms := newMessaging(t)
	c, fromA, a, b := ms.c, ms.fromA, ms.a, ms.b

	t.Log("Stop drops every input Claude has not taken, and tells the sender of each message")
	_, dropped := ms.waiting("two from the user", "two from A")
	c.forget(a)
	c.call("session/interrupt", map[string]string{"session_id": b})
	for _, want := range dropped {
		if cancelled := c.update(b, "prompt_cancelled"); cancelled.MessageID != want.MessageID || cancelled.From != want.From || cancelled.FromLabel != want.FromLabel {
			t.Fatalf("prompt_cancelled does not name %+v: %+v", want, cancelled)
		}
	}
	c.idle(b)
	var got struct {
		Queued  []agent.Input  `json:"queued"`
		History []agent.Update `json:"history"`
	}
	json.Unmarshal(c.call("session/get", map[string]string{"session_id": b}), &got)
	if len(got.Queued) != 0 || len(readQueues(t, c, b).FollowUps) != 0 {
		t.Fatalf("inputs outlived Stop: %+v", got.Queued)
	}
	ms.notified("two from A")
	for _, u := range got.History {
		if strings.HasPrefix(u.Text, "two from") {
			t.Fatalf("a dropped input is in the history: %+v", u)
		}
	}
	if got := ms.list()[b]; got.State != "idle" {
		t.Fatalf("after Stop B is listed as %+v", got)
	}

	if text, refused := fromA.tool("read_session", map[string]string{"to": b}); refused || strings.Contains(text, dropped[0].MessageID) || !strings.Contains(text, "Tool: T (failed)") || !strings.Contains(text, "Notice from Ox: The user stopped this turn.") {
		t.Fatalf("read_session of an interrupted session returned %q, %v", text, refused)
	}

	_, dropped = ms.waiting("old steer", "old message")
	before := readQueues(t, c, b)
	for _, text := range []string{"/missing-skill", " "} {
		if r := c.request("session/stop_and_send", map[string]string{"session_id": b, "text": text}); r.Error == nil || r.Error.Code != jsonrpc.InvalidParams {
			t.Fatal(r)
		}
	}
	if !reflect.DeepEqual(before, readQueues(t, c, b)) || listed(t, c, b).Paused {
		t.Fatal("refusal disturbed input or approval")
	}
	id := replacePrompt(t, c, b, "new task")
	for _, want := range dropped {
		if u := c.update(b, "prompt_cancelled"); u.MessageID != want.MessageID {
			t.Fatal(u)
		}
	}
	ms.notified("old message")
	c.updateWhere(b, func(u agent.Update) bool { return u.Type == "result" && u.MessageID == id })
	after := readQueues(t, c, b)
	if len(after.Queued)+len(after.Approvals)+len(after.FollowUps) != 0 || listed(t, c, b).Paused {
		t.Fatal(after)
	}
	var order []string
	for _, u := range c.updates(b) {
		if u.Type == "prompt_queued" || u.Type == "prompt" {
			checkTakenUserPrompt(t, u, id, "new task")
			order = append(order, u.Type)
		}
	}
	if !slices.Equal(order, []string{"prompt_queued", "prompt"}) {
		t.Fatal(order)
	}
	for _, u := range after.History {
		if u.Type == "prompt" && (u.MessageID == dropped[0].MessageID || u.MessageID == dropped[1].MessageID || slices.ContainsFunc(before.FollowUps, func(row followUp) bool { return row.MessageID == u.MessageID })) {
			t.Fatal(u)
		}
	}
}

// Inputs sent during a configuration wait for it, and are taken in order once
// it succeeds.
func TestInputsWaitForConfiguration(t *testing.T) {
	ms := newMessaging(t)
	c, fromA, b := ms.c, ms.fromA, ms.b
	ms.runB()
	isPrompt := func(m message) bool {
		var u agent.Update
		json.Unmarshal(m.Params, &u)
		return m.Method == "session/update" && m.sessionID() == b && u.Type == "prompt"
	}

	t.Log("inputs sent during a configuration wait for it, in order")
	c.forget(b)
	finish := ms.configureB()
	var prompt struct {
		MessageID string `json:"message_id"`
	}
	json.Unmarshal(c.call("session/send", map[string]string{"session_id": b, "text": "user during configuration"}), &prompt)
	if queued := c.update(b, "prompt_queued"); queued.MessageID != prompt.MessageID {
		t.Fatalf("the user prompt sent during configuration was not queued: %+v", queued)
	}
	later := queueLater(t, c, b, "later")
	c.call("session/edit_follow_up", map[string]string{"session_id": b, "message_id": later, "text": "after configuration"})
	fromA.tool("send_message", map[string]string{"to": b, "text": "during configuration"})
	sent := c.update(b, "prompt_queued")
	finish()
	applied := func(m message) bool {
		var p configuredParams
		json.Unmarshal(m.Params, &p)
		return m.Method == "session/configured" && m.sessionID() == b && p.Pending == nil
	}
	if first := c.next(func(m message) bool { return applied(m) || isPrompt(m) }); !applied(first) {
		t.Fatalf("an input was taken before the configuration applied: %+v", first)
	}
	for _, want := range []string{prompt.MessageID, sent.MessageID} {
		if taken := c.update(b, "prompt"); taken.MessageID != want {
			t.Fatalf("%s was not taken next after the configuration: %+v", want, taken)
		}
	}
	reply := c.update(b, "result")
	if reply.MessageID != sent.MessageID || !strings.Contains(reply.Result.Text, "not the user") {
		t.Fatal(reply)
	}
	if next := c.update(b, "prompt"); next.MessageID != later {
		t.Fatal(next)
	}
	c.idle(b)
}

// Stop during a configuration drops the inputs sent during it, and tells the
// sender of each message.
func TestStopDuringConfigurationDropsInputs(t *testing.T) {
	ms := newMessaging(t)
	c, fromA, a, b := ms.c, ms.fromA, ms.a, ms.b
	ms.runB()

	t.Log("Stop during a configuration drops the inputs sent during it")
	c.forget(b)
	finish := ms.configureB()
	fromA.tool("send_message", map[string]string{"to": b, "text": "dropped during configuration"})
	held := c.update(b, "prompt_queued")
	queueLater(t, c, b, "later during configuration")
	c.forget(a)
	c.call("session/interrupt", map[string]string{"session_id": b})
	finish()
	if cancelled := c.update(b, "prompt_cancelled"); cancelled.MessageID != held.MessageID {
		t.Fatalf("Stop during a configuration did not drop the message: %+v", cancelled)
	}
	if len(readQueues(t, c, b).FollowUps) != 0 {
		t.Fatal("Stop retained follow-ups during configuration")
	}
	ms.notified("dropped during configuration")
	for c.configured(b).Pending != nil {
	}
	c.call("session/get", map[string]string{"session_id": b})
	for _, u := range c.updates(b) {
		if u.Type == "prompt" {
			t.Fatalf("an input dropped during a configuration was taken: %+v", u)
		}
	}
	if got := ms.list()[b]; got.State != "idle" {
		t.Fatalf("after Stop during a configuration B is listed as %+v", got)
	}

	t.Run("a replacement waits for the configuration until Stop or handoff", func(t *testing.T) {
		ms := newMessaging(t)
		c, b := ms.c, ms.b
		ms.runB()
		finish := ms.configureB()
		stale := sendUserPrompt(t, c, b, "stale held input")
		cancelled := replacePrompt(t, c, b, "cancelled instruction")
		if q := readQueues(t, c, b); len(q.Queued) != 1 || q.Queued[0].MessageID != cancelled {
			t.Fatal(q)
		}
		c.call("session/interrupt", map[string]string{"session_id": b})
		for _, want := range []string{stale, cancelled} {
			if u := c.update(b, "prompt_cancelled"); u.MessageID != want {
				t.Fatal(u)
			}
		}
		if !listed(t, c, b).Paused {
			t.Fatal("Stop of a held replacement released the pause")
		}
		restale := sendUserPrompt(t, c, b, "second stale input")
		id := replacePrompt(t, c, b, "new instruction")
		if u := c.update(b, "prompt_cancelled"); u.MessageID != restale {
			t.Fatal(u)
		}
		finish()
		for c.configured(b).Pending != nil {
		}
		c.updateWhere(b, func(u agent.Update) bool { return u.Type == "result" && u.MessageID == id })
		q := readQueues(t, c, b)
		if len(q.Queued) != 0 || listed(t, c, b).Paused {
			t.Fatal(q)
		}
		for _, u := range q.History {
			if u.Type == "prompt" && (u.MessageID == stale || u.MessageID == cancelled || u.MessageID == restale) {
				t.Fatalf("a dropped input was taken: %+v", u)
			}
		}
	})
}

func TestTopLevelSessionsExchangeMessages(t *testing.T) {
	ms := newMessaging(t)
	ms.c.forget(ms.a)
	for _, m := range []struct {
		sender         *client
		from, to, text string
	}{
		{ms.fromA, ms.a, ms.cs, "question"},
		{ms.fromC, ms.cs, ms.a, "answer"},
	} {
		receipt, refused := m.sender.tool("send_message", map[string]string{"to": m.to, "text": m.text})
		if refused {
			t.Fatal(receipt)
		}
		u := ms.c.update(m.to, agent.UpdatePrompt)
		if u.From != m.from || u.Text != m.text || u.MessageID == "" || receipt != "Accepted "+u.MessageID+" for "+m.to+"." {
			t.Fatalf("receipt %q, peer took %+v", receipt, u)
		}
		echo := ms.c.update(m.to, agent.UpdateResult).Result.Text
		if !strings.Contains(echo, "not the user") || !strings.Contains(echo, "send_message with to set to "+m.from) {
			t.Fatalf("peer was not told who sent the message and how to answer: %q", echo)
		}
	}
}

func TestSendMessageRefusals(t *testing.T) {
	ms := newMessaging(t)
	c, fromA, fromB, a, b, cs, d := ms.c, ms.fromA, ms.fromB, ms.a, ms.b, ms.cs, ms.d

	t.Log("a read leaves a parked session parked")
	c.forget(cs)
	if text, refused := fromA.tool("read_session", map[string]string{"to": cs}); refused || text != "(parked)" {
		t.Fatalf("read_session of C returned %q, %v", text, refused)
	}
	c.call("session/get", map[string]string{"session_id": cs})
	if received := c.received(cs); len(received) != 0 {
		t.Fatalf("a read reached C: %v", received)
	}
	if got := ms.list()[cs]; got.State != "parked" {
		t.Fatalf("after a read C is listed as %+v", got)
	}

	t.Log("refusals")
	c.forget(b)
	c.forget(cs)
	for _, refusal := range []struct {
		from      *client
		arguments map[string]string
		reason    string
	}{
		{fromA, map[string]string{"to": b, "text": " "}, "to and text are required"},
		{fromA, map[string]string{"text": "hi"}, "to and text are required"},
		{fromA, map[string]string{"to": a, "text": "hi"}, "cannot send a message to yourself"},
		{fromA, map[string]string{"to": "nobody", "text": "hi"}, "session not found"},
		{ms.fromC, map[string]string{"to": b, "text": "hi"}, "not a child of yours"},
		{fromB, map[string]string{"to": cs, "text": "hi"}, "not a child of yours"},
		{fromB, map[string]string{"to": a, "text": "hi"}, "not a child of yours"},
	} {
		if text, refused := refusal.from.tool("send_message", refusal.arguments); !refused || text != refusal.reason {
			t.Errorf("send_message %v returned %q, %v", refusal.arguments, text, refused)
		}
	}
	for _, refusal := range []struct {
		arguments map[string]string
		reason    string
	}{
		{map[string]string{}, "to is required"},
		{map[string]string{"to": a}, "cannot read your own session"},
		{map[string]string{"to": "nobody"}, "session not found"},
	} {
		if text, refused := fromA.tool("read_session", refusal.arguments); !refused || text != refusal.reason {
			t.Errorf("read_session %v returned %q, %v", refusal.arguments, text, refused)
		}
	}
	c.call("session/get", map[string]string{"session_id": b})
	if received := slices.Concat(c.received(b), c.received(cs)); len(received) != 0 {
		t.Fatalf("a refused message reached B or C: %v", received)
	}

	t.Log("a message to a child that cannot be launched is refused")
	c.forget(d)
	if text, refused := fromA.tool("send_message", map[string]string{"to": d, "text": "hello D"}); !refused || text != "no such harness binary" {
		t.Fatalf("send_message to a session that cannot be launched returned %q, %v", text, refused)
	}
	c.call("session/get", map[string]string{"session_id": d})
	if received := c.received(d); len(received) != 0 {
		t.Fatalf("a refused message reached D: %v", received)
	}
}

// A stand-in for Claude that exits on command without taking its first input.
func exitBeforeUptake(t *testing.T, dir, args, exit string) {
	t.Helper()
	script := logStarts(args) +
		"read line\n" +
		`echo '{"type":"control_response","response":{"subtype":"success","request_id":"initialize"}}'` + "\n" +
		"read message\n" +
		"while [ ! -e " + exit + " ]; do sleep 0.05; done\necho 'tool runtime failed' >&2\nexit 1\n"
	standInClaude(t, dir, script)
}

func TestStopDropsUntakenNotice(t *testing.T) {
	dir := t.TempDir()
	exit := filepath.Join(dir, "exit")
	exitBeforeUptake(t, dir, filepath.Join(dir, "args"), exit)
	cfg := fakeConfig(1)
	cfg.Harnesses["claude"] = config.Harness{Models: []config.Model{{ID: "m"}}}
	s, err := newServer(openStore(t), cfg, 0, map[string]agent.Harness{"fake": {Start: fake.Start}, "claude": claude.Harness("claude", false, "")}, MCP{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	c := connect(t, s)
	id := createFake(t, c, addWorkspace(t, c, dir), "approve Read {}", map[string]any{"permission_mode": "yolo"})
	c.update(id, "approval")
	other := attachRunning(t, s, id).topLevel(map[string]any{"title": "Recipient", "message": "first", "harness": "claude", "model": "m"})
	if err := os.WriteFile(exit, nil, 0600); err != nil {
		t.Fatal(err)
	}
	notice := c.updateWhere(id, func(u agent.Update) bool {
		return u.Type == "prompt_queued" && len(u.Reports) == 1 && u.Reports[0].From == other.SessionID
	})
	params := map[string]string{"session_id": id}
	c.call("session/interrupt", params)
	if u := c.update(id, "prompt_cancelled"); u.MessageID != notice.MessageID {
		t.Fatal(u)
	}
	c.call("session/resume", params)
	q := readQueues(t, c, id)
	if len(q.Queued) != 0 || slices.ContainsFunc(q.History, func(u agent.Update) bool { return u.Type == "prompt" && len(u.Reports) != 0 }) {
		t.Fatalf("replayed drop notice: %+v", q)
	}
}

// Messages waiting when Claude exits by itself are dropped, each sender is
// told, and Claude is not started again to deliver them.
func TestExitDropsWaitingMessages(t *testing.T) {
	dir := t.TempDir()
	args := filepath.Join(dir, "args")
	exit := filepath.Join(dir, "exit")
	exitBeforeUptake(t, dir, args, exit)
	st := openStore(t)
	const sender, recipient = "sender-session", "recipient-session"
	storeParked(t, st, dir,
		&store.Session{ID: sender, Harness: "claude", Model: "m", PermissionMode: "manual"},
		&store.Session{ID: recipient, Harness: "claude", Model: "m", PermissionMode: "manual", Child: &store.Child{ParentID: sender, Name: "recipient", Title: "Recipient"}})
	s, err := newServer(st, &config.Config{}, 0, map[string]agent.Harness{"claude": claude.Harness("claude", false, "")}, MCP{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	c := connect(t, s)
	mcp := attach(t, s, sender)

	var queued []agent.Update
	for _, text := range []string{"first", "second"} {
		mcp.tool("send_message", map[string]string{"to": recipient, "text": text})
		u := c.update(recipient, "prompt_queued")
		if u.Text != text || u.MessageID == "" {
			t.Fatalf("the message was not queued: %+v", u)
		}
		queued = append(queued, u)
	}
	queueLater(t, c, recipient, "never restart")
	if err := os.WriteFile(exit, nil, 0o644); err != nil {
		t.Fatal(err)
	}
	for _, want := range queued {
		if u := c.update(recipient, "prompt_cancelled"); u.MessageID != want.MessageID {
			t.Fatalf("exit did not cancel %+v: %+v", want, u)
		}
	}
	const reason = "Claude exited: exit status 1\ntool runtime failed"
	if notice := c.update(recipient, "exited"); notice.Error != reason {
		t.Fatalf("the exit notice omitted Claude's stderr: %+v", notice)
	}
	c.update(recipient, "parked")
	var got struct {
		Queued  []agent.Input  `json:"queued"`
		History []agent.Update `json:"history"`
	}
	json.Unmarshal(c.call("session/get", map[string]string{"session_id": recipient}), &got)
	if len(got.History) != 2 || got.History[0].Error != reason {
		t.Fatalf("the exit reason was not recorded: %+v", got.History)
	}
	if got.Queued == nil || len(got.Queued) != 0 || len(readQueues(t, c, recipient).FollowUps) != 0 {
		t.Fatalf("messages outlived the exit: %+v", got.Queued)
	}
	// The sender's own stand-in exits without taking input. Both notices
	// must therefore be ready for its first delivery.
	var told []string
	for len(told) < len(queued) {
		for _, report := range c.update(sender, "prompt_queued").Reports {
			if report.From != recipient {
				t.Fatalf("unexpected sender: %+v", report)
			}
			if text, ok := strings.CutPrefix(report.Text, "Ox dropped your message because this session's agent exited or failed to start before it took the message. Your message began:\n\n"); ok {
				told = append(told, text)
			}
		}
	}
	if !slices.Equal(told, []string{"first", "second"}) {
		t.Fatalf("drop notices: %q", told)
	}
	var recipientStarts []string
	for _, line := range starts(t, args) {
		if strings.Contains(line, recipient) {
			recipientStarts = append(recipientStarts, line)
		}
	}
	if len(recipientStarts) != 1 {
		t.Fatalf("Claude was started again for a waiting message: %q", recipientStarts)
	}
}

func TestModelChangeKeepsCurrentEffort(t *testing.T) {
	cfg := &config.Config{Harnesses: map[string]config.Harness{"fake": {
		Models: []config.Model{
			{ID: "a", Efforts: []config.Option{{ID: "low"}, {ID: "high"}}},
			{ID: "b", Efforts: []config.Option{{ID: "medium"}, {ID: "high"}}},
		},
	}}}
	s, err := newServer(openStore(t), cfg, time.Minute, map[string]agent.Harness{"fake": {Start: fake.Start}}, MCP{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	c1, c2 := connect(t, s), connect(t, s)
	workspaceID := addWorkspace(t, c1, t.TempDir())
	id := createFake(t, c1, workspaceID, "first", map[string]any{"model": "a", "effort": "low", "permission_mode": "auto"})
	c1.idle(id)
	// The settings the user last chose: the pending change over the applied
	// settings.
	settings := func() string {
		var got configuredParams
		json.Unmarshal(c1.call("session/get", map[string]string{"session_id": id}), &got)
		if got.Pending != nil {
			return got.Pending.Model + "/" + got.Pending.Effort
		}
		return got.Model + "/" + got.Effort
	}

	c1.call("session/configure", map[string]string{"session_id": id, "model": "b"})
	if got := settings(); got != "b/medium" {
		t.Fatalf("a model alone left %s, not b/medium", got)
	}
	c2.call("session/configure", map[string]string{"session_id": id, "effort": "high"})
	c1.call("session/configure", map[string]string{"session_id": id, "model": "a"})
	if got := settings(); got != "a/high" {
		t.Fatalf("a model alone after another client's effort change left %s, not a/high", got)
	}
}

// A start lets the harness ask whether the session's history records a call of a tool.
func TestStartPassesToolCalls(t *testing.T) {
	st := openStore(t)
	dir := t.TempDir()
	storeParked(t, st, dir, &store.Session{ID: "s", Harness: "fake"}, &store.Session{ID: "other", Harness: "fake"}, &store.Session{ID: "old", Harness: "retired"})
	for _, id := range []string{"s", "other", "old"} {
		for _, data := range []string{
			`{"type":"prompt","message_id":"p","text":"write"}`,
			`{"type":"tool_use","tool_use_id":"t1","tool_name":"Write"}`,
			`{"type":"tool_use","tool_use_id":"t2","tool_name":"Bash"}`,
			`{"type":"tool_use","tool_use_id":"t3","tool_name":"Write"}`,
		} {
			if id == "other" && strings.Contains(data, "Write") {
				continue
			}
			if _, err := st.AddEvent(id, store.Event{CreatedAt: time.Now(), Data: []byte(data)}); err != nil {
				t.Fatal(err)
			}
		}
	}
	type calls struct{ write, bash bool }
	started := make(chan calls, 1)
	start := func(o agent.Options) (agent.Agent, error) {
		write, err := o.Called("Write")
		if err != nil {
			return nil, err
		}
		bash, err := o.Called("Bash")
		if err != nil {
			return nil, err
		}
		started <- calls{write, bash}
		return fake.Start(o)
	}
	s, err := newServer(st, &config.Config{}, 0, map[string]agent.Harness{"fake": {Start: start}}, MCP{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	c := connect(t, s)
	// A retired harness cannot start, but its history is still available.
	if r := c.request("session/send", map[string]string{"session_id": "old", "text": "hello"}); r.Error == nil || r.Error.Message != `harness "retired" is no longer available` {
		t.Fatalf("sending to a retired harness: %+v", r)
	}
	var old struct {
		History []agent.Update `json:"history"`
	}
	json.Unmarshal(c.call("session/get", map[string]string{"session_id": "old"}), &old)
	if len(old.History) < 4 || old.History[0].Text != "write" || old.History[1].ToolName != "Write" {
		t.Fatalf("retired session lost history: %+v", old)
	}
	for id, want := range map[string]calls{"s": {write: true, bash: true}, "other": {write: false, bash: true}} {
		c.call("session/send", map[string]string{"session_id": id, "text": "hello"})
		if got := <-started; got != want {
			t.Fatalf("session %s reported calls %+v, want %+v", id, got, want)
		}
	}
}

// A pin is announced and listed, only a top-level session can be pinned, and
// a pin survives a restart.
func TestPinning(t *testing.T) {
	st := openStore(t)
	s := fakeServer(t, st, 1)
	c := connect(t, s)
	workspaceID := addWorkspace(t, c, t.TempDir())
	pinnedIn := func(c *client) map[string]bool {
		t.Helper()
		pinned := map[string]bool{}
		for _, entry := range allListed(t, c) {
			pinned[entry.SessionID] = entry.Pinned
		}
		return pinned
	}

	t.Log("a pin is announced and listed")
	a := createFake(t, c, workspaceID, "first", nil)
	c.call("session/pin", map[string]string{"session_id": a})
	c.next(func(m message) bool { return m.Method == "session/pinned" && m.sessionID() == a })
	if !pinnedIn(c)[a] {
		t.Fatal("workspace/list does not list the pin")
	}

	t.Log("only a top-level session can be pinned")
	p := createFake(t, c, workspaceID, "parent", nil)
	c.idle(p)
	k := attach(t, s, p).child(map[string]string{"name": "kid", "title": "Kid", "message": "hello"}).SessionID
	for _, method := range []string{"session/pin", "session/unpin"} {
		response := c.request(method, map[string]string{"session_id": k})
		if response.Error == nil || response.Error.Code != operationFailed || response.Error.Message != "only a top-level session can be pinned" {
			t.Fatalf("%s on a child: %+v", method, response.Error)
		}
	}
	for _, m := range c.received(k) {
		if m.Method == "session/pinned" || m.Method == "session/unpinned" {
			t.Fatalf("a refused pin sent %s", m.Method)
		}
	}

	t.Log("a pin survives a restart")
	s.Close()
	if got := pinnedIn(connect(t, fakeServer(t, st, 1))); !got[a] || got[p] || got[k] {
		t.Fatalf("after a restart workspace/list pinned %v", got)
	}
}

// A rename labels a top-level session with the trimmed title the user gave it
// and survives a restart. A title that is not one line of 1 to 48 characters,
// a child session, and a title that cannot be stored are refused.
func TestRenaming(t *testing.T) {
	st := openStore(t)
	s := fakeServer(t, st, 1)
	c := connect(t, s)
	workspaceID := addWorkspace(t, c, t.TempDir())
	labelOf := func(id string) string {
		t.Helper()
		m := c.next(func(m message) bool { return m.Method == "session/labeled" && m.sessionID() == id })
		var params struct {
			Label string `json:"label"`
		}
		json.Unmarshal(m.Params, &params)
		return params.Label
	}
	refused := func(id, title, want string) {
		t.Helper()
		c.forget(id)
		response := c.request("session/rename", map[string]string{"session_id": id, "title": title})
		if response.Error == nil || response.Error.Message != want {
			t.Fatalf("renaming to %q: %+v", title, response.Error)
		}
		for _, m := range c.received(id) {
			if m.Method == "session/labeled" {
				t.Fatalf("a refused rename sent %s", m.Params)
			}
		}
	}

	t.Log("a rename labels the session with the trimmed title")
	a := createFake(t, c, workspaceID, "first", nil)
	// The generated title arrives before the rename.
	if got := labelOf(a); got != "first" {
		t.Fatalf("titling labeled A %q", got)
	}
	c.call("session/rename", map[string]string{"session_id": a, "title": "  My title \t"})
	if got := labelOf(a); got != "My title" {
		t.Fatalf("the rename labeled A %q", got)
	}
	if got := listed(t, c, a).Label; got != "My title" {
		t.Fatalf("workspace/list labeled A %q", got)
	}

	t.Log("a title that is not one line of 1 to 48 characters is refused")
	invalid := "title must be one line of 1 to " + strconv.Itoa(titleRunes) + " characters"
	for _, title := range []string{" ", strings.Repeat("x", titleRunes+1), "two\nlines"} {
		refused(a, title, invalid)
	}

	t.Log("only a top-level session can be renamed")
	p := createFake(t, c, workspaceID, "parent", nil)
	c.idle(p)
	k := attach(t, s, p).child(map[string]string{"name": "kid", "title": "Kid", "message": "hello"}).SessionID
	refused(k, "New name", "only a top-level session can be renamed")

	t.Log("a rename survives a restart")
	s.Close()
	s = fakeServer(t, st, 1)
	c = connect(t, s)
	if got := listed(t, c, a).Label; got != "My title" {
		t.Fatalf("after a restart A is labeled %q", got)
	}

	t.Log("a title that cannot be stored is refused and leaves the label")
	st.Close()
	c.forget(a)
	if response := c.request("session/rename", map[string]string{"session_id": a, "title": "Unsaved"}); response.Error == nil {
		t.Fatal("a rename that could not be stored succeeded")
	}
	for _, m := range c.received(a) {
		if m.Method == "session/labeled" {
			t.Fatalf("a rename that could not be stored sent %s", m.Params)
		}
	}
	if got := listed(t, c, a).Label; got != "My title" {
		t.Fatalf("a rename that could not be stored labeled A %q", got)
	}
}

// A non-quiet turn in a top-level session is unread until the user marks it
// read. A quiet turn leaves that position alone, including across a restart.
func TestUnread(t *testing.T) {
	st := openStore(t)
	s := fakeServer(t, st, 1)
	c := connect(t, s)
	workspace := addWorkspace(t, c, t.TempDir())
	create := func(c *client, text string) string {
		t.Helper()
		return createFake(t, c, workspace, text, nil)
	}
	// unreadNotice waits for the session's next session/unread and returns its
	// position.
	unreadNotice := func(c *client, id string) int64 {
		t.Helper()
		var params struct {
			Unread int64 `json:"unread"`
		}
		m := c.next(func(m message) bool { return m.Method == "session/unread" && m.sessionID() == id })
		json.Unmarshal(m.Params, &params)
		return params.Unread
	}
	readNotice := func(c *client, id string) {
		t.Helper()
		c.next(func(m message) bool { return m.Method == "session/read" && m.sessionID() == id })
	}
	// noNotice reports the session's notifications of method received so far.
	noNotice := func(c *client, id, method string) {
		t.Helper()
		for _, m := range c.received(id) {
			if m.Method == method {
				t.Fatalf("a %s for %s arrived", method, id)
			}
		}
	}
	unreadIn := func(c *client, id string) int64 {
		t.Helper()
		return listed(t, c, id).Unread
	}
	markRead := func(c *client, id string, through int64) {
		t.Helper()
		c.call("session/mark_read", map[string]any{"session_id": id, "through": through})
	}
	sendTurn := func(c *client, id, text string) {
		t.Helper()
		c.call("session/send", map[string]string{"session_id": id, "text": text})
	}

	t.Log("a user session's turn is unread, in the notice and the listing")
	u := create(c, "one")
	first := unreadNotice(c, u)
	if first <= 0 || unreadIn(c, u) != first {
		t.Fatalf("after the first turn the notice said %d and the listing %d", first, unreadIn(c, u))
	}

	t.Log("a later turn moves the position, and an earlier position leaves it unread")
	sendTurn(c, u, "two")
	second := unreadNotice(c, u)
	if second <= first {
		t.Fatalf("the second turn's position %d does not follow the first's %d", second, first)
	}
	markRead(c, u, first)
	noNotice(c, u, "session/read")
	if got := unreadIn(c, u); got != second {
		t.Fatalf("marking the first turn read left unread at %d, want %d", got, second)
	}

	t.Log("marking the latest turn read clears the mark")
	markRead(c, u, second)
	readNotice(c, u)
	if got := unreadIn(c, u); got != 0 {
		t.Fatalf("the listing still shows unread %d", got)
	}
	markRead(c, u, second)
	noNotice(c, u, "session/read")

	t.Log("a position beyond the latest turn does not read the next one")
	sendTurn(c, u, "three")
	third := unreadNotice(c, u)
	markRead(c, u, third+1000)
	readNotice(c, u)
	sendTurn(c, u, "four")
	fourth := unreadNotice(c, u)
	if fourth <= third || unreadIn(c, u) != fourth {
		t.Fatalf("the fourth turn's position %d, listed %d, after the third's %d", fourth, unreadIn(c, u), third)
	}

	t.Log("a missing or non-positive position is refused")
	for _, params := range []map[string]any{{"session_id": u}, {"session_id": u, "through": 0}, {"session_id": u, "through": -1}, {"through": 1}} {
		if response := c.request("session/mark_read", params); response.Error == nil || response.Error.Code != jsonrpc.InvalidParams {
			t.Fatalf("session/mark_read %v returned %+v", params, response)
		}
	}
	if response := c.request("session/mark_read", map[string]any{"session_id": "nobody", "through": 1}); response.Error == nil || response.Error.Code != notFound {
		t.Fatalf("session/mark_read on an unknown session returned %+v", response)
	}

	t.Log("a failed turn counts, and an archived session keeps its mark")
	w := create(c, "wait 60000")
	c.update(w, agent.UpdatePrompt)
	c.call("session/interrupt", map[string]string{"session_id": w})
	unreadNotice(c, w)
	c.call("session/archive", map[string]string{"session_id": w})
	if sess := listed(t, c, w); !sess.Archived || sess.Unread == 0 {
		t.Fatalf("the archived session lists as %v", sess)
	}

	t.Log("a child's turn for its parent is read as it ends; a user prompt to it is unread and reports nothing")
	p := create(c, "parent")
	parentTurn := unreadNotice(c, p)
	parentRecency := listed(t, c, p).SidebarRecency
	c.idle(p)
	fromP := attach(t, s, p)
	if text, refused := fromP.tool("notify_user", map[string]any{}); !refused || text != "no turn is running" {
		t.Fatalf("notify_user outside a turn returned %q, refused %t", text, refused)
	}
	kid := fromP.child(map[string]string{"name": "kid", "title": "Kid", "message": "hi"}).SessionID
	reportsTaken(t, c, p, map[string]int{kid: 1})
	if got := listed(t, c, kid).SidebarRecency; got != 0 {
		t.Fatalf("child's first parent message set its recency to %d", got)
	}
	if got := listed(t, c, p).SidebarRecency; got != parentRecency {
		t.Fatalf("child's report moved parent recency from %d to %d", parentRecency, got)
	}
	noNotice(c, kid, "session/unread")
	if unreadIn(c, kid) != 0 {
		t.Fatalf("%s lists as unread while it reports to %s", kid, p)
	}
	noNotice(c, p, "session/unread")
	if got := unreadIn(c, p); got != parentTurn {
		t.Fatalf("the report moved the parent's unread position from %d to %d", parentTurn, got)
	}

	sendTurn(c, kid, "approve T {}")
	userApproval := c.update(kid, agent.UpdateApproval)
	fromKid := attach(t, s, kid)
	if text, refused := fromKid.tool("notify_user", map[string]any{}); refused || text != "The user will be notified when this turn ends." {
		t.Fatalf("notify_user in a user-prompted child returned %q, refused %t", text, refused)
	}
	c.call("session/approve", map[string]any{"session_id": kid, "request_id": userApproval.RequestID, "response": map[string]string{"behavior": "allow"}})
	unread := unreadNotice(c, kid)
	childRecency := listed(t, c, kid).SidebarRecency
	if childRecency <= 0 {
		t.Fatal("child's direct prompt has no sidebar recency")
	}
	if unread <= 0 || unreadIn(c, kid) != unread {
		t.Fatalf("the user's child turn lists unread at %d, want %d", unreadIn(c, kid), unread)
	}
	t.Log("a parent-only turn cannot clear an earlier unread user reply")
	c.forget(kid)
	fromP.messageChild(kid, "approve T {}")
	childApproval := c.update(kid, agent.UpdateApproval)
	if text, refused := fromKid.tool("notify_user", map[string]any{}); !refused || text != "this turn replies to your parent session and cannot notify the user" {
		t.Fatalf("notify_user returned %q, refused %t", text, refused)
	}
	c.call("session/approve", map[string]any{"session_id": kid, "request_id": childApproval.RequestID, "response": map[string]string{"behavior": "allow"}})
	if result := c.update(kid, agent.UpdateResult).Result; !result.Quiet {
		t.Fatalf("parent result after refused notify_user was not quiet: %+v", result)
	}
	reportsTaken(t, c, p, map[string]int{kid: 1})
	if got := listed(t, c, kid).SidebarRecency; got != childRecency {
		t.Fatalf("parent-only turn moved child recency from %d to %d", childRecency, got)
	}
	if got := unreadIn(c, kid); got != unread {
		t.Fatalf("parent-only turn moved child unread from %d to %d", unread, got)
	}
	noNotice(c, kid, "session/read")
	noNotice(c, kid, "session/unread")
	fromP.messageChild(kid, "parent question")
	reports := slices.Concat(reportPrompts(reportsTaken(t, c, p, map[string]int{kid: 1}))...)
	if len(reports) != 1 || !strings.Contains(reports[0].Text, "\n\nparent question\n\n") {
		t.Fatalf("parent received the wrong reply: %+v", reports)
	}

	t.Log("a message-started turn ends quietly; a later user prompt notifies")
	starter := createFake(t, c, workspace, "approve Caller {}", map[string]any{"permission_mode": "yolo"})
	c.update(starter, agent.UpdateApproval)
	fromStarter := attachRunning(t, s, starter)
	startMessage := func(text string) string {
		t.Helper()
		return fromStarter.topLevel(map[string]any{"title": "Started", "message": text}).SessionID
	}
	started := startMessage("hi")
	if result := c.update(started, agent.UpdateResult).Result; !result.Quiet {
		t.Fatalf("message result was not quiet: %+v", result)
	}
	c.idle(started)
	noNotice(c, started, "session/unread")
	if got := unreadIn(c, started); got != 0 {
		t.Fatalf("the quiet turn lists unread at %d", got)
	}
	sendTurn(c, started, "again")
	unreadNotice(c, started)

	t.Log("a message-started turn can ask to notify the user")
	asked := startMessage("approve T {}")
	approval := c.update(asked, agent.UpdateApproval)
	if text, refused := attach(t, s, asked).tool("notify_user", map[string]any{}); refused || text != "The user will be notified when this turn ends." {
		t.Fatalf("notify_user returned %q, refused %t", text, refused)
	}
	c.call("session/approve", map[string]any{"session_id": asked, "request_id": approval.RequestID, "response": map[string]string{"behavior": "allow"}})
	unreadNotice(c, asked)

	t.Log("interrupting a message-started turn notifies without a request")
	stopped := startMessage("approve T {}")
	c.update(stopped, agent.UpdateApproval)
	c.call("session/interrupt", map[string]string{"session_id": stopped})
	unreadNotice(c, stopped)

	t.Log("a new server on the same store lists each session as it was")
	c.call("session/send", map[string]string{"session_id": u, "text": "five"})
	last := unreadNotice(c, u)
	markRead(c, started, unreadIn(c, started))
	readNotice(c, started)
	// A turn that oxd's shutdown ends is recorded as an exit.
	x := create(c, "wait 60000")
	c.update(x, agent.UpdatePrompt)
	c.forget(kid)
	fromP.messageChild(kid, "wait 60000")
	c.update(kid, agent.UpdatePrompt)
	s.Close()
	c.update(kid, agent.UpdateExited)
	if got := unreadIn(c, kid); got != unread {
		t.Fatalf("parent-only exit moved child unread from %d to %d", unread, got)
	}
	noNotice(c, kid, "session/read")
	noNotice(c, kid, "session/unread")
	c2 := connect(t, fakeServer(t, st, 1))
	if got := unreadIn(c2, u); got != last {
		t.Fatalf("after a restart %s is unread at %d, want %d", u, got, last)
	}
	if got := unreadIn(c2, p); got != parentTurn {
		t.Fatalf("after a restart the parent's unread position is %d, want %d", got, parentTurn)
	}
	if got := listed(t, c2, kid).SidebarRecency; got != childRecency {
		t.Fatalf("after a restart the child's recency is %d, want %d", got, childRecency)
	}
	if got := unreadIn(c2, kid); got != unread {
		t.Fatalf("after a restart the child is unread at %d, want %d", got, unread)
	}
	markRead(c2, kid, unread)
	readNotice(c2, kid)
	if unreadIn(c2, kid) != 0 {
		t.Fatal("marked child is still unread")
	}
	if got := unreadIn(c2, started); got != 0 {
		t.Fatalf("after a restart the read session is unread at %d", got)
	}
	if got := unreadIn(c2, x); got == 0 {
		t.Fatalf("after a restart the session whose turn exited is not unread")
	}
}

// Claude can start a turn immediately after a result, before idle. A local
// command, on the other hand, can return to idle without publishing a result.
func TestHarnessStartedTurnsAreQuiet(t *testing.T) {
	for _, boundary := range []string{agent.UpdateResult, agent.StateIdle} {
		t.Run(boundary, func(t *testing.T) {
			start := func(o agent.Options) (agent.Agent, error) {
				publish := o.OnUpdate
				automatic := func() {
					publish(agent.Update{Type: agent.UpdateResult, Result: &agent.Result{Text: "automatic"}, Time: time.Now()})
				}
				if boundary == agent.StateIdle {
					idle := o.OnIdle
					o.OnIdle = func() {
						idle()
						// The tracker can still show running, with input queued.
						automatic()
					}
				}
				o.OnUpdate = func(u agent.Update) {
					if boundary == agent.StateIdle && u.Type == agent.UpdateResult {
						return // the local command has no result
					}
					publish(u)
					if u.Type == boundary {
						automatic()
					}
				}
				return fake.Start(o)
			}
			s, err := newServer(openStore(t), fakeConfig(1), 0, map[string]agent.Harness{"fake": {Start: start}}, MCP{})
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(s.Close)
			c := connect(t, s)
			id := createFake(t, c, addWorkspace(t, c, t.TempDir()), "user prompt", nil)
			auto := c.updateWhere(id, func(u agent.Update) bool { return u.Type == agent.UpdateResult && u.Result.Text == "automatic" })
			if !auto.Result.Quiet {
				t.Fatalf("the harness's next turn inherited the user prompt across %s", boundary)
			}
		})
	}
}

// A permission mode change on a running session applies at once. A model and
// effort change replies at once and stays pending until the turn ends, then
// applies before any input sent after it. A later change replaces only the
// fields it names, a change back to the applied settings cancels it, and a
// refused change reports its error.
func TestSettingsChangeDuringTurn(t *testing.T) {
	efforts := []config.Option{{ID: "low"}, {ID: "high"}}
	cfg := &config.Config{Harnesses: map[string]config.Harness{"fake": {
		Models: []config.Model{{ID: "m", Efforts: efforts}, {ID: "n", Efforts: efforts}, {ID: "refused", Efforts: efforts}},
	}}, MaxChildDepth: 1}
	s, err := newServer(openStore(t), cfg, 0, map[string]agent.Harness{"fake": {Start: fake.Start}}, MCP{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	c := connect(t, s)
	id := createFake(t, c, addWorkspace(t, c, t.TempDir()), "approve T {}", map[string]any{"effort": "low"})
	asked := c.update(id, "approval")
	approve := func(requestID string) {
		c.call("session/approve", map[string]any{"session_id": id, "request_id": requestID, "response": json.RawMessage(`{"behavior":"allow"}`)})
	}
	want := func(p configuredParams, settings agent.Settings, pending *agent.ModelEffort) {
		t.Helper()
		if p.Settings != settings || (p.Pending == nil) != (pending == nil) || pending != nil && *p.Pending != *pending {
			t.Fatalf("settings %+v pending %+v, want %+v pending %+v", p.Settings, p.Pending, settings, pending)
		}
	}
	configure := func(field, value string) {
		c.call("session/configure", map[string]string{"session_id": id, field: value})
	}

	t.Log("a permission mode change applies at once")
	configure("permission_mode", "yolo")
	applied := agent.Settings{Model: "m", Effort: "low", PermissionMode: agent.YOLO}
	want(c.configured(id), applied, nil)

	t.Log("a model change waits for the turn, and an effort change after it replaces only the effort")
	configure("model", "n")
	want(c.configured(id), applied, &agent.ModelEffort{Model: "n", Effort: "low"})
	configure("effort", "high")
	chosen := &agent.ModelEffort{Model: "n", Effort: "high"}
	want(c.configured(id), applied, chosen)
	var got configuredParams
	json.Unmarshal(c.call("session/get", map[string]string{"session_id": id}), &got)
	want(got, applied, chosen)

	t.Log("a child takes its parent's chosen model and effort")
	child := attach(t, s, id).child(map[string]string{"name": "kid", "title": "Kid", "message": "hi"})
	if child.Model != "n" || child.Effort != "high" {
		t.Fatalf("the child took %s/%s, not n/high", child.Model, child.Effort)
	}

	t.Log("a prompt sent while the change waits is held until it applies")
	var after struct {
		MessageID string `json:"message_id"`
	}
	json.Unmarshal(c.call("session/send", map[string]string{"session_id": id, "text": "after"}), &after)
	c.update(id, "prompt_queued")
	c.forget(id)
	approve(asked.RequestID)
	isPrompt := func(m message) bool {
		var u agent.Update
		json.Unmarshal(m.Params, &u)
		return m.Method == "session/update" && m.sessionID() == id && u.Type == "prompt"
	}
	first := c.next(func(m message) bool { return isPrompt(m) || m.Method == "session/configured" && m.sessionID() == id })
	if first.Method != "session/configured" {
		t.Fatalf("the held prompt was taken before the change applied: %s", first.Params)
	}
	got = configuredParams{}
	json.Unmarshal(first.Params, &got)
	applied = agent.Settings{Model: "n", Effort: "high", PermissionMode: agent.YOLO}
	want(got, applied, nil)
	if taken := c.update(id, "prompt"); taken.MessageID != after.MessageID {
		t.Fatalf("the change's end took %s, not the held prompt %s", taken.MessageID, after.MessageID)
	}
	c.idle(id)

	t.Log("a change back to the applied settings cancels it and releases held input")
	c.call("session/send", map[string]string{"session_id": id, "text": "approve T {}"})
	asked = c.update(id, "approval")
	configure("model", "m")
	want(c.configured(id), applied, &agent.ModelEffort{Model: "m", Effort: "high"})
	var next struct {
		MessageID string `json:"message_id"`
	}
	json.Unmarshal(c.call("session/send", map[string]string{"session_id": id, "text": "next"}), &next)
	configure("model", "n")
	want(c.configured(id), applied, nil)
	c.forget(id)
	approve(asked.RequestID)
	if taken := c.update(id, "prompt"); taken.MessageID != next.MessageID {
		t.Fatalf("took %s, not the released prompt %s", taken.MessageID, next.MessageID)
	}
	c.idle(id)
	for _, m := range c.received(id) {
		if m.Method == "session/configured" {
			t.Fatalf("a cancelled change was applied: %s", m.Params)
		}
	}

	t.Log("a refused change clears the pending change and reports why")
	configure("model", "refused")
	want(c.configured(id), applied, &agent.ModelEffort{Model: "refused", Effort: "high"})
	if failed := c.configured(id); failed.Error == "" {
		t.Fatalf("the refusal carried no error: %+v", failed)
	} else {
		want(failed, applied, nil)
	}

	t.Log("session/get lists both held inputs; an interrupt drops it, ends the turn, and the change applies")
	c.call("session/send", map[string]string{"session_id": id, "text": "approve T {}"})
	c.update(id, "approval")
	configure("effort", "low")
	want(c.configured(id), applied, &agent.ModelEffort{Model: "n", Effort: "low"})
	var held struct {
		MessageID string `json:"message_id"`
	}
	json.Unmarshal(c.call("session/send", map[string]string{"session_id": id, "text": "held"}), &held)
	another := sendUserPrompt(t, c, id, "another")
	var snapshot struct {
		State  string        `json:"state"`
		Queued []agent.Input `json:"queued"`
	}
	json.Unmarshal(c.call("session/get", map[string]string{"session_id": id}), &snapshot)
	if snapshot.State != agent.StateRequiresAction || len(snapshot.Queued) != 2 || snapshot.Queued[0].MessageID != held.MessageID || snapshot.Queued[1].MessageID != another {
		t.Fatalf("session/get reported %+v, not the held input queued", snapshot)
	}
	c.forget(id)
	c.call("session/interrupt", map[string]string{"session_id": id})
	if dropped := c.update(id, "prompt_cancelled"); dropped.MessageID != held.MessageID {
		t.Fatalf("the interrupt did not drop the held input: %+v", dropped)
	}
	if u := c.update(id, "prompt_cancelled"); u.MessageID != another {
		t.Fatal(u)
	}
	applied.Effort = "low"
	want(c.configured(id), applied, nil)
	c.idle(id)
	for _, u := range c.updates(id) {
		if u.Type == agent.UpdatePrompt {
			t.Fatalf("the dropped input was taken: %+v", u)
		}
	}

	t.Log("a delete drops held input and stores the pending change, as a stop does")
	c.call("session/send", map[string]string{"session_id": id, "text": "approve T {}"})
	c.update(id, "approval")
	configure("effort", "high")
	want(c.configured(id), applied, &agent.ModelEffort{Model: "n", Effort: "high"})
	json.Unmarshal(c.call("session/send", map[string]string{"session_id": id, "text": "held"}), &held)
	c.call("session/destroy", map[string]string{"session_id": child.SessionID})
	c.forget(id)
	c.call("session/destroy", map[string]string{"session_id": id})
	if dropped := c.update(id, "prompt_cancelled"); dropped.MessageID != held.MessageID {
		t.Fatalf("the delete did not drop the held input: %+v", dropped)
	}
	applied.Effort = "high"
	want(c.configured(id), applied, nil)
}

// refusingAgent refuses every configuration at once, as a harness whose
// Configure finishes within the call can.
type refusingAgent struct{ agent.Agent }

func (refusingAgent) Configure(_ agent.ModelEffort, done func(error)) {
	done(errors.New("refused at once"))
}

// A change refused within Configure releases the input held for it.
func TestImmediateRefusalReleasesHeldInput(t *testing.T) {
	cfg := &config.Config{Harnesses: map[string]config.Harness{"fake": {Models: []config.Model{{ID: "m"}, {ID: "n"}}}}}
	start := func(o agent.Options) (agent.Agent, error) {
		a, err := fake.Start(o)
		return refusingAgent{a}, err
	}
	// A titled session starts no titling, whose reply would wake its goroutine.
	st := openStore(t)
	titled := fakeSession("titled")
	titled.Title = "Titled"
	storeParked(t, st, t.TempDir(), titled)
	s, err := newServer(st, cfg, 0, map[string]agent.Harness{"fake": {Start: start}}, MCP{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	c := connect(t, s)
	id := titled.ID
	c.call("session/send", map[string]string{"session_id": id, "text": "approve T {}"})
	asked := c.update(id, "approval")
	c.call("session/configure", map[string]string{"session_id": id, "model": "n"})
	var held struct {
		MessageID string `json:"message_id"`
	}
	json.Unmarshal(c.call("session/send", map[string]string{"session_id": id, "text": "held"}), &held)
	c.forget(id)
	c.call("session/approve", map[string]any{"session_id": id, "request_id": asked.RequestID, "response": json.RawMessage(`{"behavior":"allow"}`)})
	if p := c.configured(id); p.Error != "refused at once" || p.Pending != nil || p.Model != "m" {
		t.Fatalf("the refusal was announced as %+v", p)
	}
	if taken := c.update(id, "prompt"); taken.MessageID != held.MessageID {
		t.Fatalf("took %s, not the held prompt %s", taken.MessageID, held.MessageID)
	}
}

// gatedAgent hands each Configure to the test, which finishes it on the
// session's goroutine, so changes can be made while one is outstanding.
type gatedAgent struct {
	agent.Agent
	configures chan<- gatedConfigure
	gated      bool // a Configure waits on the test; used on the session's goroutine
}

// gatedConfigure is a Configure waiting on the test.
type gatedConfigure struct {
	agent  *gatedAgent
	change agent.ModelEffort
	done   func(error)
}

func (a *gatedAgent) Idle() bool { return !a.gated && a.Agent.Idle() }

func (a *gatedAgent) Configure(change agent.ModelEffort, done func(error)) {
	a.gated = true
	a.configures <- gatedConfigure{a, change, func(err error) {
		a.gated = false
		done(err)
	}}
}

// Changes made while a configuration is outstanding: a later choice replaces
// the one in flight and applies after it, a permission mode applies at once
// and survives the configuration, a change back to the applied settings
// undoes the one in flight, and a refusal drops only the refused choice. Input
// sent meanwhile is taken only once the last choice applies.
func TestSettingsChangeDuringConfiguration(t *testing.T) {
	efforts := []config.Option{{ID: "low"}, {ID: "high"}}
	cfg := &config.Config{Harnesses: map[string]config.Harness{"fake": {
		Models: []config.Model{{ID: "m", Efforts: efforts}, {ID: "n", Efforts: efforts}, {ID: "o", Efforts: efforts}},
	}}}
	configures := make(chan gatedConfigure, 1)
	start := func(o agent.Options) (agent.Agent, error) {
		a, err := fake.Start(o)
		return &gatedAgent{Agent: a, configures: configures}, err
	}
	s, err := newServer(openStore(t), cfg, 0, map[string]agent.Harness{"fake": {Start: start}}, MCP{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	c := connect(t, s)
	id := createFake(t, c, addWorkspace(t, c, t.TempDir()), "approve T {}", map[string]any{"effort": "low"})
	s.mu.Lock()
	sess := s.sessions[id]
	s.mu.Unlock()

	want := func(p configuredParams, settings agent.Settings, pending *agent.ModelEffort) {
		t.Helper()
		if p.Settings != settings || (p.Pending == nil) != (pending == nil) || pending != nil && *p.Pending != *pending {
			t.Fatalf("settings %+v pending %+v, want %+v pending %+v", p.Settings, p.Pending, settings, pending)
		}
	}
	configure := func(field, value string) {
		c.call("session/configure", map[string]string{"session_id": id, field: value})
	}
	// runTurn starts a turn that waits on an approval, chooses model, and
	// ends the turn, which hands the choice to the agent.
	runTurn := func(model string) {
		t.Helper()
		c.call("session/send", map[string]string{"session_id": id, "text": "approve T {}"})
		asked := c.update(id, "approval")
		configure("model", model)
		c.configured(id)
		c.call("session/approve", map[string]any{"session_id": id, "request_id": asked.RequestID, "response": json.RawMessage(`{"behavior":"allow"}`)})
	}
	outstanding := func(change agent.ModelEffort) gatedConfigure {
		t.Helper()
		select {
		case g := <-configures:
			if g.change != change {
				t.Fatalf("configured %+v, not %+v", g.change, change)
			}
			return g
		case <-expiry(t):
			t.Fatalf("no configuration of %+v", change)
			return gatedConfigure{}
		}
	}
	// finish has the harness apply g, then runs then on the session's
	// goroutine before the harness reports it.
	finish := func(g gatedConfigure, then func()) {
		sess.post(func() {
			g.agent.Agent.Configure(g.change, g.done)
			then()
		})
	}
	hold := func(text string) string {
		t.Helper()
		var sent struct {
			MessageID string `json:"message_id"`
		}
		json.Unmarshal(c.call("session/send", map[string]string{"session_id": id, "text": text}), &sent)
		c.updateWhere(id, func(u agent.Update) bool { return u.Type == agent.UpdatePromptQueued && u.MessageID == sent.MessageID })
		// The agent is idle while it configures, and the held input keeps
		// the session running.
		if state := c.updateWhere(id, func(u agent.Update) bool { return u.Type == agent.UpdateState && u.MessageID == sent.MessageID }); state.State != agent.StateRunning {
			t.Fatalf("holding input published %+v, not running", state)
		}
		return sent.MessageID
	}
	// appliedThenTaken checks that settings apply with nothing pending before
	// the held input is taken.
	appliedThenTaken := func(settings agent.Settings, held string) {
		t.Helper()
		taken := func(m message) bool {
			var u agent.Update
			json.Unmarshal(m.Params, &u)
			return m.Method == "session/update" && m.sessionID() == id && u.Type == agent.UpdatePrompt && u.MessageID == held
		}
		first := c.next(func(m message) bool { return taken(m) || m.Method == "session/configured" && m.sessionID() == id })
		if first.Method != "session/configured" {
			t.Fatalf("the held input was taken before the choice applied: %s", first.Params)
		}
		var p configuredParams
		json.Unmarshal(first.Params, &p)
		want(p, settings, nil)
		c.updateWhere(id, func(u agent.Update) bool {
			return u.Type == agent.UpdateState && u.State == agent.StateIdle && u.MessageID == held
		})
		for _, u := range c.updates(id) {
			if u.Type == agent.UpdatePromptQueued && u.MessageID == held {
				t.Fatalf("the held input was announced again: %+v", u)
			}
		}
		c.forget(id)
	}
	c.update(id, "approval")
	c.call("session/interrupt", map[string]string{"session_id": id})
	c.idle(id)
	c.forget(id)

	t.Log("a later choice replaces the one in flight, and a permission mode applies at once")
	runTurn("n")
	inflight := outstanding(agent.ModelEffort{Model: "n", Effort: "low"})
	if got := listed(t, c, id); got.State != "idle" || got.Pending == nil || *got.Pending != inflight.change {
		t.Fatalf("listing during configuration: %+v", got)
	}
	configure("effort", "high")
	chosen := &agent.ModelEffort{Model: "n", Effort: "high"}
	want(c.configured(id), agent.Settings{Model: "m", Effort: "low", PermissionMode: agent.Manual}, chosen)
	held := hold("after")
	yolo := agent.YOLO
	finish(inflight, func() {
		if err := sess.configure(agent.SettingsPatch{PermissionMode: &yolo}); err != nil {
			t.Error(err)
		}
	})
	want(c.configured(id), agent.Settings{Model: "m", Effort: "low", PermissionMode: agent.YOLO}, chosen)
	want(c.configured(id), agent.Settings{Model: "n", Effort: "low", PermissionMode: agent.YOLO}, chosen)
	finish(outstanding(*chosen), func() {})
	applied := agent.Settings{Model: "n", Effort: "high", PermissionMode: agent.YOLO}
	appliedThenTaken(applied, held)
	if got := listed(t, c, id).Pending; got != nil {
		t.Fatalf("listing still has pending settings after configuration: %+v", got)
	}

	t.Log("a change back to the applied settings undoes the one in flight")
	runTurn("o")
	inflight = outstanding(agent.ModelEffort{Model: "o", Effort: "high"})
	configure("model", "n")
	undo := applied.ModelEffort()
	want(c.configured(id), applied, &undo)
	held = hold("back")
	finish(inflight, func() {})
	want(c.configured(id), agent.Settings{Model: "o", Effort: "high", PermissionMode: agent.YOLO}, &agent.ModelEffort{Model: "n", Effort: "high"})
	finish(outstanding(agent.ModelEffort{Model: "n", Effort: "high"}), func() {})
	appliedThenTaken(applied, held)

	t.Log("a refusal of the choice in flight leaves a newer choice to apply")
	runTurn("o")
	inflight = outstanding(agent.ModelEffort{Model: "o", Effort: "high"})
	configure("model", "m")
	newer := &agent.ModelEffort{Model: "m", Effort: "high"}
	want(c.configured(id), applied, newer)
	held = hold("refused")
	sess.post(func() { inflight.done(errors.New("refused")) })
	refused := c.configured(id)
	if refused.Error != "refused" {
		t.Fatalf("the refusal was announced without its error: %+v", refused)
	}
	want(refused, applied, newer)
	finish(outstanding(*newer), func() {})
	applied = agent.Settings{Model: "m", Effort: "high", PermissionMode: agent.YOLO}
	appliedThenTaken(applied, held)

	t.Log("an exit while a change back is pending clears it")
	runTurn("o")
	outstanding(agent.ModelEffort{Model: "o", Effort: "high"})
	configure("model", "m")
	undo = applied.ModelEffort()
	want(c.configured(id), applied, &undo)
	sess.post(sess.stop)
	want(c.configured(id), applied, nil)
	if got := listed(t, c, id).Pending; got != nil {
		t.Fatalf("listing still has pending settings after the exit: %+v", got)
	}
}
