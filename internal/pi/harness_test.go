package pi

import (
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/kkestell/ox/internal/agent"
)

// standIn is a stand-in pi. In RPC mode it lists the models p/m and q/n/x,
// offers off, low, and high for each, and fails to start with provider bad.
// With -p it replies to a prompt of fail with Pi's error, and to any other
// with ok.
const standIn = `#!/bin/sh
case "$*" in
  *"--provider bad"*) echo 'Error: Unknown provider "bad".' >&2; exit 1;;
  *-p*)
    read prompt
    if [ "$prompt" = fail ]; then
      echo '{"type":"message_end","message":{"role":"assistant","content":[],"stopReason":"error","errorMessage":"No API key for provider p"}}'
    else
      echo '{"type":"message_end","message":{"role":"assistant","content":[{"type":"text","text":"thinking"}],"stopReason":"toolUse"}}'
      echo '{"type":"message_end","message":{"role":"assistant","content":[{"type":"text","text":" ok "}],"stopReason":"stop"}}'
    fi
    exit;;
esac
while read line; do
  id=${line#*'"id":"'}; id=${id%%'"'*}
  case "$line" in
    *get_available_models*) data='{"models":[{"provider":"p","id":"m"},{"provider":"q","id":"n/x"}]}';;
    *get_available_thinking_levels*) data='{"levels":["off","low","high"]}';;
    *) data='{}';;
  esac
  printf '{"type":"response","id":"%s","command":"x","success":true,"data":%s}\n' "$id" "$data"
done
`

func writeStandIn(t *testing.T) string {
	t.Helper()
	command := filepath.Join(t.TempDir(), "pi")
	if err := os.WriteFile(command, []byte(standIn), 0o755); err != nil {
		t.Fatal(err)
	}
	return command
}

// The startup check takes a model Pi lists at levels Pi offers, and refuses
// a model Pi does not list and a level it does not offer.
func TestCheckEfforts(t *testing.T) {
	h := Harness(writeStandIn(t), "", "", []string{"missing", "p/m", "q/n/x", "p/gone"})
	for _, c := range []struct {
		model   string
		efforts []string
		err     string
	}{
		{"p/m", []string{"low", "high"}, ""},
		{"q/n/x", nil, ""},
		{"p/m", []string{"low", "xhigh"}, `pi has no thinking level "xhigh" for p/m`},
		{"p/gone", nil, `pi does not list model "p/gone"`},
		{"missing", nil, `pi model "missing" is not provider/model`},
	} {
		err := h.CheckEfforts(c.model, c.efforts)
		if c.err == "" && err != nil || c.err != "" && (err == nil || err.Error() != c.err) {
			t.Errorf("%s at %v: got %v, want %q", c.model, c.efforts, err, c.err)
		}
	}
	if !h.Optional {
		t.Error("Pi is not optional")
	}
}

// Without pi to run, every model is refused with the reason.
func TestCheckEffortsWithoutPi(t *testing.T) {
	h := Harness("ox-no-such-pi", "", "", []string{"p/m"})
	if err := h.CheckEfforts("p/m", nil); err == nil || !strings.Contains(err.Error(), "executable file not found") {
		t.Errorf("got %v", err)
	}
}

// Pi exiting at start ends the agent with its stderr.
func TestStartFailsWithStderr(t *testing.T) {
	h := Harness(writeStandIn(t), "ox.js", "", nil)
	if _, err := h.Start(agent.Options{Settings: agent.Settings{Model: "missing"}}); err == nil || err.Error() != `pi model "missing" is not provider/model` {
		t.Fatalf("malformed model: %v", err)
	}
	var updates []agent.Update
	a, err := h.Start(agent.Options{
		SessionID: "s", Workspace: t.TempDir(), Settings: agent.Settings{Model: "bad/m", PermissionMode: agent.Manual},
		OnUpdate: func(u agent.Update) { updates = append(updates, u) }, OnError: func(error) {},
	})
	if err != nil {
		t.Fatal(err)
	}
	for !a.Exited() {
		a.Handle(<-a.Events())
	}
	<-a.Reaped()
	if last := updates[len(updates)-1]; last.Type != agent.UpdateExited || last.Error != `Error: Unknown provider "bad".` {
		t.Errorf("the start ended with %+v", last)
	}
}

// Ask returns the last assistant message's text, or Pi's error.
func TestAsk(t *testing.T) {
	h := Harness(writeStandIn(t), "", "", nil)
	if _, err := h.Ask(context.Background(), "missing", "", "", "hello"); err == nil || err.Error() != `pi model "missing" is not provider/model` {
		t.Errorf("malformed model: %v", err)
	}
	for _, model := range []string{"p/m", "p/", "/m"} {
		if reply, err := h.Ask(context.Background(), model, "low", "Be brief.", "hello"); err != nil || reply != "ok" {
			t.Errorf("%q: got %q, %v", model, reply, err)
		}
	}
	if _, err := h.Ask(context.Background(), "p/m", "", "Be brief.", "fail"); err == nil || err.Error() != "No API key for provider p" {
		t.Errorf("a failed request: %v", err)
	}
}

// Pi's extension receives Ox's MCP server in OX_PI_MCP, under its name.
func TestStartPassesTheMCPServer(t *testing.T) {
	command := filepath.Join(t.TempDir(), "pi")
	if err := os.WriteFile(command, []byte("#!/bin/sh\nprintf '%s\\n' \"$@\" > \"$0.args\"\nprintf '%s' \"$OX_PI_MCP\" > \"$0.mcp\"\nwhile [ $# -gt 0 ]; do\n  if [ \"$1\" = --append-system-prompt ]; then printf '%s' \"$2\" > \"$0.prompt\"; break; fi\n  shift\ndone\nexit 1\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	skillDir := t.TempDir()
	for dir, text := range map[string]string{
		"installed":   "---\nname: ox-plan\ndescription: Make a plan\n---\nSECRET INSTALLED BODY",
		"models-only": "---\nuser-invocable: false\ndescription: Model discovery\n---\nSECRET MODEL BODY",
		"explicit":    "---\nname: explicit-only\ndisable-model-invocation: true\n---\nSECRET EXPLICIT BODY",
	} {
		path := filepath.Join(skillDir, dir, "SKILL.md")
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(text), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	h := Harness(command, "ox.js", skillDir, nil)
	server := agent.MCPServer{Name: "ox-test", Command: "/x/ox-mcp", Env: map[string]string{"OX_SESSION_ID": "s"}}
	a, err := h.Start(agent.Options{
		SessionID: "s", Workspace: t.TempDir(), Settings: agent.Settings{Model: "p/m", PermissionMode: agent.Manual},
		MCP: server, OnUpdate: func(agent.Update) {}, OnError: func(error) {},
	})
	if err != nil {
		t.Fatal(err)
	}
	for !a.Exited() {
		a.Handle(<-a.Events())
	}
	<-a.Reaped()
	args, err := os.ReadFile(command + ".args")
	if err != nil || !strings.Contains(string(args), "--exclude-tools\nbash\n") {
		t.Fatalf("native bash was not excluded: %s, %v", args, err)
	}
	data, err := os.ReadFile(command + ".mcp")
	if err != nil {
		t.Fatal(err)
	}
	var mcp struct {
		Name    string            `json:"name"`
		Command string            `json:"command"`
		Env     map[string]string `json:"env"`
	}
	if err := json.Unmarshal(data, &mcp); err != nil {
		t.Fatalf("OX_PI_MCP %q: %v", data, err)
	}
	if mcp.Name != server.Name || mcp.Command != server.Command || !maps.Equal(mcp.Env, server.Env) {
		t.Errorf("OX_PI_MCP %s", data)
	}
	prompt, err := os.ReadFile(command + ".prompt")
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"ox-plan: Make a plan", filepath.Join(skillDir, "installed", "SKILL.md"), "models-only: Model discovery", filepath.Join(skillDir, "models-only", "SKILL.md")} {
		if !strings.Contains(string(prompt), want) {
			t.Errorf("missing %q in system prompt", want)
		}
	}
	for _, unwanted := range []string{"SECRET", "explicit-only", "~/.agents/skills", "/.pi/agent/skills"} {
		if strings.Contains(string(prompt), unwanted) {
			t.Errorf("unexpected %q in system prompt", unwanted)
		}
	}
	if !h.Skills {
		t.Error("Pi does not advertise installed skill support")
	}
}

// A session file recorded in the run directory resumes with --session, and
// one recorded elsewhere, gone or not, forks into the run directory.
func TestResumeFlag(t *testing.T) {
	bin := t.TempDir()
	command := filepath.Join(bin, "pi")
	if err := os.WriteFile(command, []byte("#!/bin/sh\nprintf '%s\\n' \"$@\" > \"$0.args\"\nexit 1\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	h := Harness(command, "ox.js", "", nil)
	workspace := t.TempDir()
	// Pi records the directory with symlinks resolved.
	resolved, err := filepath.EvalSymlinks(workspace)
	if err != nil {
		t.Fatal(err)
	}
	for _, c := range []struct {
		cwd, want string
	}{
		{resolved, "--session"},
		{t.TempDir(), "--fork"},
		{filepath.Join(workspace, "gone"), "--fork"},
	} {
		token := filepath.Join(t.TempDir(), "s.jsonl")
		header := fmt.Sprintf(`{"type":"session","version":3,"id":"s","cwd":%q}`+"\n", c.cwd)
		if err := os.WriteFile(token, []byte(header), 0o644); err != nil {
			t.Fatal(err)
		}
		a, err := h.Start(agent.Options{
			SessionID: "s", Workspace: workspace, Resume: token,
			Settings: agent.Settings{Model: "p/m", PermissionMode: agent.Manual},
			OnUpdate: func(agent.Update) {}, OnResumable: func(string) {}, OnError: func(error) {},
		})
		if err != nil {
			t.Fatal(err)
		}
		for !a.Exited() {
			a.Handle(<-a.Events())
		}
		<-a.Reaped()
		args, err := os.ReadFile(command + ".args")
		if err != nil {
			t.Fatal(err)
		}
		if !strings.Contains(string(args), "\n"+c.want+"\n"+token+"\n") {
			t.Errorf("a session recorded in %s started with %q", c.cwd, args)
		}
	}
}
