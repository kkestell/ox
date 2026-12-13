package agy

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/kkestell/ox/internal/acp"
	"github.com/kkestell/ox/internal/agent"
	"github.com/kkestell/ox/internal/jsonrpc"
)

func TestExtensions(t *testing.T) {
	mcp := agent.MCPServer{Name: "ox", Tools: []string{"shell"}, Instructions: "Use shell."}
	ext := extensions(agent.Options{SessionID: "s", Workspace: "/work", MCP: mcp})
	meta, err := json.Marshal(ext.Meta)
	if err != nil {
		t.Fatal(err)
	}
	prompt, _ := json.Marshal(agent.OxPrompt("s", "/work", mcp))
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

func TestCheckEfforts(t *testing.T) {
	command := filepath.Join(t.TempDir(), "agy")
	const script = `#!/bin/sh
[ "$*" = models ] || exit 1
printf 'gemini-4-hydrogen-low\tGemini 4 Hydrogen Low\ngemini-4-hydrogen-high\n'
`
	if err := os.WriteFile(command, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	h := Harness(command, "")
	const model = "gemini-4-hydrogen"
	if err := h.CheckEfforts(model, []string{"low"}); err != nil {
		t.Fatal(err)
	}
	if err := h.CheckEfforts(model, []string{"low", "high"}); err == nil || err.Error() != `agy does not list model "gemini-4-hydrogen" at thinking level "high"` {
		t.Errorf("unlisted effort: %v", err)
	}
	if err := h.CheckEfforts(model, nil); err == nil || err.Error() != `agy model "gemini-4-hydrogen" needs effort levels` {
		t.Errorf("empty efforts: %v", err)
	}
}
