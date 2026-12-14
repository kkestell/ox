package agy

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/kkestell/ox/internal/acp"
	"github.com/kkestell/ox/internal/agent"
	"github.com/kkestell/ox/internal/autocheck"
	"github.com/kkestell/ox/internal/jsonrpc"
	"github.com/kkestell/ox/internal/skills"
)

func TestExtensions(t *testing.T) {
	mcp := agent.MCPServer{Name: "ox", Tools: []string{"shell"}, Instructions: "Use shell."}
	catalog := []skills.Entry{{Name: "plan", Description: "Plan a change", Path: "/skills/plan/SKILL.md"}}
	ext := extensions(agent.Options{SessionID: "s", Workspace: "/work", MCP: mcp}, catalog, nil)
	meta, err := json.Marshal(ext.Meta)
	if err != nil {
		t.Fatal(err)
	}
	prompt, _ := json.Marshal(agent.OxPrompt("s", "/work", mcp) + skills.Prompt(catalog))
	if string(meta) != `{"antigravity":{"systemPrompt":{"append":`+string(prompt)+`}}}` {
		t.Errorf("meta: %s", meta)
	}
	if !ext.LostConversation(jsonrpc.Error{Message: "Failed to read session 123"}) || ext.LostConversation(jsonrpc.Error{Message: "Session not found: 123"}) {
		t.Error("wrong lost conversation error")
	}
	shell := acp.ToolCall{Name: "call_mcp_tool", RawInput: json.RawMessage(`{"ServerName":"ox","ToolName":"shell","Arguments":{"command":"ls"}}`)}
	if name, input := ext.Tool(shell); name != "mcp__ox__shell" || string(input) != `{"command":"ls"}` || !ext.OxTool(shell) {
		t.Errorf("shell: %q %s", name, input)
	}
	question := acp.ToolCall{Name: "call_mcp_tool", RawInput: json.RawMessage(`{"ServerName":"ox","ToolName":"AskUserQuestion","Arguments":{"questions":[]}}`)}
	if name, input := ext.Tool(question); name != "AskUserQuestion" || string(input) != `{"questions":[]}` || ext.OxTool(question) {
		t.Errorf("question: %q %s, passed through: %v", name, input, ext.OxTool(question))
	}
	question.RawInput = json.RawMessage(`{"ServerName":"other","ToolName":"AskUserQuestion","Arguments":{"questions":[]}}`)
	if name, _ := ext.Tool(question); name != "mcp__other__AskUserQuestion" {
		t.Errorf("another server's question: %q", name)
	}
	read := acp.ToolCall{Name: "read_file", RawInput: json.RawMessage(`{"Path":"abc"}`)}
	if name, input := ext.Tool(read); name != read.Name || string(input) != string(read.RawInput) {
		t.Errorf("read: %q %s", name, input)
	}
	for name, want := range map[string]autocheck.Call{
		"read_file":  autocheck.Read("/w/a", ""),
		"write_file": autocheck.Write("/w/a"),
		"edit_file":  autocheck.Write("/w/a"),
		"search_web": autocheck.Other,
	} {
		if got := ext.Native(name, json.RawMessage(`{"Path":"/w/a"}`)); got != want {
			t.Errorf("Native(%s) = %+v, want %+v", name, got, want)
		}
	}
	for _, other := range []acp.ToolCall{
		{Name: "call_mcp_tool", RawInput: json.RawMessage(`{"ServerName":"other","ToolName":"shell"}`)},
		{Name: "call_mcp_tool", RawInput: json.RawMessage(`{"ServerName":"ox","ToolName":"unknown"}`)},
		{Name: "write_file", RawInput: shell.RawInput},
	} {
		if ext.OxTool(other) {
			t.Errorf("mistook %s %s for an Ox call", other.Name, other.RawInput)
		}
	}
}

func TestWriteAgent(t *testing.T) {
	const want = `---
name: ox-session
description: Ox session.
mainAgent: true
subagent: false
tools:
  - read_file
  - write_file
  - edit_file
  - search_web
---
`
	dir := t.TempDir()
	path := filepath.Join(dir, ".agents", "agents", "ox-session.md")
	if err := WriteAgent(dir); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte("old"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := WriteAgent(dir); err != nil {
		t.Fatal(err)
	}
	if got, err := os.ReadFile(path); err != nil || string(got) != want {
		t.Fatalf("agent: %q, %v", got, err)
	}
}

func TestStart(t *testing.T) {
	workspace, root, skills := t.TempDir(), t.TempDir(), t.TempDir()
	command := filepath.Join(workspace, "agy")
	const script = `#!/bin/sh
set -e
{
  printf '%s\n' "$@" "$TMPDIR"
  ls -A "$TMPDIR"
  printf 'done\n'
} > args
`
	if err := os.WriteFile(command, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	a, err := Harness(command, root, skills).Start(agent.Options{
		Workspace: workspace, OnUpdate: func(agent.Update) {}, OnError: func(error) {},
	})
	if err != nil {
		t.Fatal(err)
	}
	<-a.Reaped()
	a.Handle(<-a.Events())
	data, err := os.ReadFile(filepath.Join(workspace, "args"))
	if err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(strings.TrimSpace(string(data)), "\n")
	want := []string{"acp", "--agent", "ox-session", "--add-dir", root, "--add-dir", skills}
	if len(lines) != len(want)+2 || !slices.Equal(lines[:len(want)], want) || lines[len(want)+1] != "done" {
		t.Fatalf("arguments and TMPDIR contents: %q", lines)
	}
	tmp := lines[len(want)]
	if _, err := os.Stat(tmp); tmp == "" || tmp == os.TempDir() || !os.IsNotExist(err) {
		t.Errorf("TMPDIR %q after exit: %v", tmp, err)
	}
}

func TestCheckEfforts(t *testing.T) {
	command := filepath.Join(t.TempDir(), "agy")
	const script = `#!/bin/sh
[ "$*" = models ] || exit 1
printf 'gemini-4-hydrogen-low\tGemini 4 Hydrogen (Low)\ngemini-4-hydrogen-high\n'
printf 'gemini-pro-orchestrator\tOrchestrator (Carbon)\ngemini-pro-orchestrator-argon\tOrchestrator (Argon)\n'
`
	if err := os.WriteFile(command, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	h := Harness(command, "", "")
	const model = "gemini-4-hydrogen"
	if err := h.CheckEfforts(model, []string{"low"}); err != nil {
		t.Fatal(err)
	}
	if err := h.CheckEfforts(model, []string{"low", "high"}); err == nil || err.Error() != `agy does not list model "gemini-4-hydrogen" at thinking level "high"` {
		t.Errorf("unlisted effort: %v", err)
	}
	if err := h.CheckEfforts(model, nil); err == nil || err.Error() != `agy does not list model "gemini-4-hydrogen" without a thinking level` {
		t.Errorf("empty efforts: %v", err)
	}
	if err := h.CheckEfforts(model+"-low", nil); err == nil {
		t.Error("accepted a model ID with its thinking level attached as a model without levels")
	}
	if err := h.CheckEfforts("gemini-pro-orchestrator", []string{"argon"}); err == nil {
		t.Error("accepted a separate model as a thinking level")
	}
	const argon = "gemini-pro-orchestrator-argon"
	if err := h.CheckEfforts(argon, nil); err != nil {
		t.Errorf("model without a level: %v", err)
	}
	if err := h.CheckEfforts(argon, []string{"low"}); err == nil || err.Error() != `agy model "gemini-pro-orchestrator-argon" takes no thinking level` {
		t.Errorf("level for a model without one: %v", err)
	}
}
