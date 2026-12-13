// Package agy runs Google Antigravity CLI as an ACP harness for oxd.
package agy

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"slices"
	"strings"
	"sync"

	"github.com/kkestell/ox/internal/acp"
	"github.com/kkestell/ox/internal/agent"
	"github.com/kkestell/ox/internal/children"
	"github.com/kkestell/ox/internal/jsonrpc"
)

const agentName = "ox-session"

// Harness loads Ox's custom agent from dir. It asks agy once which model
// and thinking level combinations the user's subscription offers.
func Harness(command, dir string) agent.Harness {
	models := sync.OnceValues(func() (map[string]bool, error) {
		ctx, cancel := context.WithTimeout(context.Background(), agent.StartupLimit)
		defer cancel()
		out, stderr, err := children.Run(exec.CommandContext(ctx, command, "models"))
		if err != nil {
			if stderr != "" {
				return nil, errors.New(stderr)
			}
			return nil, err
		}
		listed := map[string]bool{}
		for line := range strings.Lines(out) {
			if id, _, ok := strings.Cut(line, "\t"); ok {
				listed[id] = true
			}
		}
		return listed, nil
	})
	return agent.Harness{
		Optional:    true,
		OxQuestions: true,
		Start: func(options agent.Options) (agent.Agent, error) {
			return start(command, dir, options)
		},
		CheckEfforts: func(model string, efforts []string) error {
			if len(efforts) == 0 {
				return fmt.Errorf("agy model %q needs effort levels", model)
			}
			listed, err := models()
			if err != nil {
				return err
			}
			for _, effort := range efforts {
				if !listed[model+"-"+effort] {
					return fmt.Errorf("agy does not list model %q at thinking level %q", model, effort)
				}
			}
			return nil
		},
	}
}

func start(command, dir string, options agent.Options) (agent.Agent, error) {
	cmd := exec.Command(command, "acp", "--agent", agentName, "--add-dir", dir)
	cmd.Dir = options.Workspace
	cmd.Env = os.Environ()
	return acp.Start(cmd, extensions(options), options)
}

type mcpCall struct {
	ServerName string          `json:"ServerName"`
	ToolName   string          `json:"ToolName"`
	Arguments  json.RawMessage `json:"Arguments"`
}

func mcpTool(call acp.ToolCall) (mcpCall, bool) {
	var m mcpCall
	ok := call.Name == "call_mcp_tool" && json.Unmarshal(call.RawInput, &m) == nil
	return m, ok
}

func extensions(options agent.Options) acp.Extensions {
	prompt := agent.OxPrompt(options.SessionID, options.Workspace, options.MCP)
	return acp.Extensions{
		Name: "agy",
		Meta: map[string]any{"antigravity": map[string]any{"systemPrompt": map[string]string{"append": prompt}}},
		LostConversation: func(e jsonrpc.Error) bool {
			return strings.HasPrefix(e.Message, "Failed to read session")
		},
		Tool: func(call acp.ToolCall) (string, json.RawMessage) {
			if m, ok := mcpTool(call); ok {
				if m.ServerName == options.MCP.Name && m.ToolName == agent.AskUserQuestion {
					return agent.AskUserQuestion, m.Arguments
				}
				return agent.MCPServer{Name: m.ServerName}.ToolPrefix() + m.ToolName, m.Arguments
			}
			return call.Name, call.RawInput
		},
		OxTool: func(call acp.ToolCall) bool {
			m, ok := mcpTool(call)
			return ok && m.ServerName == options.MCP.Name && slices.Contains(options.MCP.Tools, m.ToolName)
		},
	}
}
