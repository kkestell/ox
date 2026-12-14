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
	"github.com/kkestell/ox/internal/autocheck"
	"github.com/kkestell/ox/internal/children"
	"github.com/kkestell/ox/internal/jsonrpc"
	"github.com/kkestell/ox/internal/skills"
)

const agentName = "ox-session"

func models(command string) func() (map[string]string, error) {
	return sync.OnceValues(func() (map[string]string, error) {
		ctx, cancel := context.WithTimeout(context.Background(), agent.StartupLimit)
		defer cancel()
		out, stderr, err := children.Run(exec.CommandContext(ctx, command, "models"))
		if err != nil {
			if stderr != "" {
				return nil, errors.New(stderr)
			}
			return nil, err
		}
		listed := map[string]string{}
		for line := range strings.Lines(out) {
			if id, name, ok := strings.Cut(line, "\t"); ok {
				listed[id] = strings.TrimSpace(name)
			}
		}
		return listed, nil
	})
}

// label returns the name agy lists for model at effort: the ID model-effort,
// or model alone for a model without a thinking level.
func label(listed map[string]string, model, effort string) (string, error) {
	if effort == "" {
		name, ok := listed[model]
		if !ok {
			return "", fmt.Errorf("agy does not list model %q without a thinking level", model)
		}
		// agy models also lists full IDs like gemini-4-hydrogen-low.
		// ACP takes the family and thinking level separately.
		for _, level := range []string{"low", "medium", "high", "xhigh"} {
			if family, ok := strings.CutSuffix(model, "-"+level); ok {
				return "", fmt.Errorf("configure agy model %q with thinking level %q", family, level)
			}
		}
		return name, nil
	}
	if name, ok := listed[model+"-"+effort]; ok {
		return name, nil
	}
	return "", fmt.Errorf("agy does not list model %q at thinking level %q", model, effort)
}

// Harness loads Ox's custom agent from dir. It asks agy once which models
// and thinking levels the user's subscription offers. A model agy lists on
// its own takes no thinking level.
func Harness(command, dir, skillDir string) agent.Harness {
	models := models(command)
	return agent.Harness{
		Optional:    true,
		OxQuestions: true,
		Skills:      true,
		Start: func(options agent.Options) (agent.Agent, error) {
			return start(command, dir, skillDir, models, options)
		},
		CheckEfforts: func(model string, efforts []string) error {
			listed, err := models()
			if err != nil {
				return err
			}
			if len(efforts) == 0 {
				_, err := label(listed, model, "")
				return err
			}
			if _, ok := listed[model]; ok {
				return fmt.Errorf("agy model %q takes no thinking level", model)
			}
			for _, effort := range efforts {
				if _, err := label(listed, model, effort); err != nil {
					return err
				}
			}
			return nil
		},
	}
}

// running is an agy agent whose Reaped also waits for its temporary
// directory's removal.
type running struct {
	*acp.Agent
	reaped chan struct{}
}

func (r running) Reaped() <-chan struct{} { return r.reaped }

func start(command, dir, skillDir string, models func() (map[string]string, error), options agent.Options) (agent.Agent, error) {
	catalog, err := skills.Scan(skillDir, true)
	if err != nil {
		return nil, err
	}
	// agy writes under TMPDIR without asking permission.
	tmp, err := os.MkdirTemp("", "ox-agy-")
	if err != nil {
		return nil, err
	}
	cmd := exec.Command(command, "acp", "--agent", agentName, "--add-dir", dir, "--add-dir", skillDir)
	cmd.Dir = options.Workspace
	cmd.Env = append(os.Environ(), "TMPDIR="+tmp)
	a, err := acp.Start(cmd, extensions(options, catalog, usage(command, models)), options)
	if err != nil {
		os.RemoveAll(tmp)
		return nil, err
	}
	reaped := make(chan struct{})
	go func() {
		<-a.Reaped()
		os.RemoveAll(tmp)
		close(reaped)
	}()
	return running{a, reaped}, nil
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

func extensions(options agent.Options, catalog []skills.Entry, usage func(agent.ModelEffort) ([]agent.UsageWindow, error)) acp.Extensions {
	prompt := agent.OxPrompt(options.SessionID, options.Workspace, options.MCP) + skills.Prompt(catalog)
	return acp.Extensions{
		Name:  "agy",
		Usage: usage,
		Meta:  map[string]any{"antigravity": map[string]any{"systemPrompt": map[string]string{"append": prompt}}},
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
		Native: func(name string, input json.RawMessage) autocheck.Call {
			var file struct {
				Path string
			}
			_ = json.Unmarshal(input, &file)
			switch name {
			case "read_file":
				return autocheck.Read(file.Path, "")
			case "write_file", "edit_file":
				return autocheck.Write(file.Path)
			default:
				return autocheck.Other
			}
		},
		OxTool: func(call acp.ToolCall) bool {
			m, ok := mcpTool(call)
			return ok && m.ServerName == options.MCP.Name && slices.Contains(options.MCP.Tools, m.ToolName)
		},
	}
}
