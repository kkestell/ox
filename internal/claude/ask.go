package claude

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"strings"
	"time"

	"github.com/kkestell/ox/internal/children"
)

// ask runs command, Claude, once with instructions as its system prompt and
// text as the prompt, and returns its reply. Claude runs without tools, MCP
// servers, project instructions, hooks, or a saved session. The prompt
// carries text inside <prompt> tags, so that Claude Code does not take text
// that starts with a slash for a command.
func ask(ctx context.Context, command, model, effort, instructions, text string) (string, error) {
	args := []string{
		"-p", "--output-format=json", "--safe-mode", "--no-session-persistence",
		"--tools=", "--disallowedTools=mcp__*", "--strict-mcp-config", "--disable-slash-commands",
		"--system-prompt", instructions + " The user's message is inside the <prompt> tags.",
		"--model=" + model, "--settings=" + flagSettings,
	}
	text = "<prompt>\n" + text + "\n</prompt>"
	if effort != "" {
		args = append(args, "--effort="+effort)
	}
	return runOnce(ctx, command, text, "result", func(stdout string) (string, bool, error) {
		var result message
		found := json.Unmarshal([]byte(stdout), &result) == nil && result.Type == "result"
		switch {
		case !found:
			return "", false, nil
		case result.failed():
			return "", true, errors.New(result.errorText())
		}
		return result.Result, true, nil
	}, args...)
}

// runOnce runs command, Claude, once with args and input as its stdin, and
// returns what read finds in its stdout. When read finds nothing, runOnce
// fails with the first of Claude's plain-text output, its stderr, the cause
// of ctx ending, its exit error, or a report that it printed no what.
func runOnce[T any](ctx context.Context, command, input, what string, read func(stdout string) (T, bool, error), args ...string) (T, error) {
	var zero T
	cmd := exec.CommandContext(ctx, command, args...)
	cmd.Dir = os.TempDir()
	cmd.Env = launchEnv(cmd)
	cmd.Stdin = strings.NewReader(input)
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	cmd.WaitDelay = time.Second
	if err := children.Start(cmd, func() { cmd.Process.Kill() }); err != nil {
		return zero, err
	}
	waitErr := cmd.Wait()
	children.Done(cmd)
	if value, found, err := read(stdout.String()); found {
		return value, err
	}
	var plain []string
	for line := range strings.Lines(stdout.String()) {
		if text, ok := parse([]byte(line)).(plainText); ok && text != "" {
			plain = append(plain, string(text))
		}
	}
	switch {
	case len(plain) > 0:
		return zero, errors.New(strings.Join(plain, "\n"))
	case strings.TrimSpace(stderr.String()) != "":
		return zero, errors.New(strings.TrimSpace(stderr.String()))
	case ctx.Err() != nil:
		return zero, context.Cause(ctx)
	case waitErr != nil:
		return zero, waitErr
	}
	return zero, errors.New("claude printed no " + what)
}
