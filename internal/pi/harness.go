// Package pi is oxd's Pi harness. It runs pi --mode rpc for each running Pi
// session, with Ox's extension loaded, and drives it over Pi's RPC protocol,
// and runs pi -p for one-shot requests.
package pi

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/kkestell/ox/internal/agent"
	"github.com/kkestell/ox/internal/children"
	"github.com/kkestell/ox/internal/process"
	"github.com/kkestell/ox/internal/skills"
)

// Harness starts Pi agents by running command, the pi executable, with the
// extension file extension loaded. It asks the user's Pi once, the first
// time it checks a model, which of models, the configured model IDs, it runs
// and at which thinking levels. The harness is optional, so oxd leaves out a
// model Pi refuses.
func Harness(command, extension, skillDir string, models []string) agent.Harness {
	discovered := sync.OnceValues(func() (map[string]modelCheck, error) { return discover(command, models) })
	return agent.Harness{
		Start: func(options agent.Options) (agent.Agent, error) {
			return start(command, extension, skillDir, options)
		},
		Instructions: func(dir string) (string, error) { return instructions(dir), nil },
		CheckEfforts: func(model string, efforts []string) error {
			checks, err := discovered()
			if err != nil {
				return err
			}
			c, ok := checks[model]
			switch {
			case !ok:
				return fmt.Errorf("pi does not list model %q", model)
			case c.err != nil:
				return c.err
			}
			if len(efforts) == 0 {
				efforts = []string{""}
			}
			for _, e := range efforts {
				if !slices.Contains(c.levels, level(e)) {
					return fmt.Errorf("pi has no thinking level %q for %s", level(e), model)
				}
			}
			return nil
		},
		Skills:   true,
		Optional: true,
		Ask: func(ctx context.Context, model, effort, instructions, text string) (string, error) {
			return ask(ctx, command, model, effort, instructions, text)
		},
	}
}

// parseModel splits provider/id at the first slash; the ID may contain more.
func parseModel(name string) (string, string, error) {
	provider, id, ok := strings.Cut(name, "/")
	if !ok {
		return "", "", fmt.Errorf("pi model %q is not provider/model", name)
	}
	return provider, id, nil
}

// start launches Pi in the session's workspace and asks for its state.
func start(command, extension, skillDir string, options agent.Options) (agent.Agent, error) {
	provider, model, err := parseModel(options.Settings.Model)
	if err != nil {
		return nil, err
	}
	catalog, err := skills.Scan(skillDir, true)
	if err != nil {
		return nil, err
	}
	args := []string{
		"--mode", "rpc", "--exclude-tools", "bash", "--provider", provider, "--model", model, "--thinking", level(options.Settings.Effort),
		"-e", extension, "--append-system-prompt", systemPrompt(options.SessionID, options.Workspace, options.MCP, catalog),
	}
	if options.Resume != "" {
		args = append(args, resumeFlag(options.Resume, options.Workspace), options.Resume)
	}
	cmd := exec.Command(command, args...)
	cmd.Dir = options.Workspace
	cmd.Env = os.Environ()
	if options.MCP.Command != "" {
		// Strings always marshal.
		mcp, _ := json.Marshal(map[string]any{"name": options.MCP.Name, "command": options.MCP.Command, "args": []string{}, "env": options.MCP.Env, "exposure": "direct"})
		cmd.Env = append(cmd.Env, "OX_PI_MCP="+string(mcp))
	}
	events, done := make(chan agent.Event), make(chan struct{})
	proc, stdin, err := process.Start(cmd, "pi", options.SessionID, parse, events, done)
	if err != nil {
		return nil, err
	}
	a := newAgent(stdin, events, done, func() { proc.Terminate(agent.KillAfter) }, proc.Reaped(), options)
	a.begin()
	return a, nil
}

// resumeFlag is the flag that resumes the session file in dir. Pi runs a
// --session in the directory its header records, and exits when that
// directory is gone, so a file recorded elsewhere is resumed with --fork,
// which carries the conversation into dir under a new session file. A file
// without a readable header is resumed with --session, which starts it empty
// and so reports the conversation lost.
func resumeFlag(file, dir string) string {
	f, err := os.Open(file)
	if err != nil {
		return "--session"
	}
	defer f.Close()
	line, _ := bufio.NewReader(f).ReadBytes('\n')
	var header struct {
		CWD string `json:"cwd"`
	}
	if json.Unmarshal(line, &header) != nil {
		return "--session"
	}
	// Pi records the directory with symlinks resolved.
	recorded, err := os.Stat(header.CWD)
	if err != nil {
		return "--fork"
	}
	run, err := os.Stat(dir)
	if err != nil || !os.SameFile(recorded, run) {
		return "--fork"
	}
	return "--session"
}

// modelCheck holds a configured model's thinking levels or its validation error.
type modelCheck struct {
	levels []string
	err    error
}

// discover runs Pi once in an empty directory, with the user's own setup, and
// asks which of models it lists, then selects each listed one and asks for
// its thinking levels. An unlisted but well-formed name has no entry. The
// run is bounded by agent.StartupLimit.
func discover(command string, models []string) (map[string]modelCheck, error) {
	ctx, cancel := context.WithTimeout(context.Background(), agent.StartupLimit)
	defer cancel()
	dir, err := os.MkdirTemp("", "ox-pi")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(dir)
	cmd := exec.CommandContext(ctx, command, "--mode", "rpc", "--no-session")
	cmd.Dir = dir
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	cmd.WaitDelay = time.Second
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	if err := children.Start(cmd, func() { cmd.Process.Kill() }); err != nil {
		return nil, err
	}
	rpc := &oneShot{stdin: json.NewEncoder(stdin), stdout: bufio.NewReader(stdout)}
	checks, err := rpc.discover(models)
	stdin.Close()
	waitErr := cmd.Wait()
	children.Done(cmd)
	if err == nil {
		return checks, nil
	}
	switch out := strings.TrimSpace(stderr.String()); {
	case ctx.Err() != nil:
		return nil, errors.New("pi did not answer within one minute")
	case out != "":
		return nil, fmt.Errorf("%w: %s", err, out)
	case waitErr != nil:
		return nil, fmt.Errorf("%w: %w", err, waitErr)
	}
	return nil, err
}

// oneShot is a Pi process asked one command at a time.
type oneShot struct {
	stdin  *json.Encoder
	stdout *bufio.Reader
	id     int
}

func (o *oneShot) discover(models []string) (map[string]modelCheck, error) {
	var available struct {
		Models []struct {
			Provider string `json:"provider"`
			ID       string `json:"id"`
		} `json:"models"`
	}
	if err := o.call(map[string]any{"type": "get_available_models"}, &available); err != nil {
		return nil, err
	}
	listed := map[string]bool{}
	for _, m := range available.Models {
		listed[m.Provider+"/"+m.ID] = true
	}
	checks := map[string]modelCheck{}
	for _, model := range models {
		provider, id, err := parseModel(model)
		if err != nil {
			checks[model] = modelCheck{err: err}
			continue
		}
		if !listed[model] {
			continue
		}
		var levels struct {
			Levels []string `json:"levels"`
		}
		err = o.call(map[string]any{"type": "set_model", "provider": provider, "modelId": id}, nil)
		if err == nil {
			err = o.call(map[string]any{"type": "get_available_thinking_levels"}, &levels)
		}
		var refused refusal
		switch {
		case errors.As(err, &refused):
			checks[model] = modelCheck{err: err}
		case err != nil:
			return nil, err
		default:
			checks[model] = modelCheck{levels: levels.Levels}
		}
	}
	return checks, nil
}

// refusal is Pi's failed response to a command.
type refusal struct{ command, error string }

func (r refusal) Error() string {
	return fmt.Sprintf("pi refused %s: %s", r.command, r.error)
}

// call writes command and reads Pi's output up to its response, decoding the
// response's data into data unless it is nil.
func (o *oneShot) call(command map[string]any, data any) error {
	o.id++
	id := fmt.Sprint(o.id)
	command["id"] = id
	if err := o.stdin.Encode(command); err != nil {
		return fmt.Errorf("write %s to Pi: %w", command["type"], err)
	}
	for {
		line, err := o.stdout.ReadBytes('\n')
		var r record
		if json.Unmarshal(line, &r) == nil && r.Type == "response" && r.ID == id {
			if !r.Success {
				return refusal{r.Command, r.Error}
			}
			if data != nil {
				return json.Unmarshal(r.Data, data)
			}
			return nil
		}
		if err == io.EOF {
			return fmt.Errorf("pi exited before answering %s", command["type"])
		}
		if err != nil {
			return err
		}
	}
}

// ask runs pi -p once, without tools, extensions, skills, prompt templates,
// context files, themes, or a saved session, with instructions as the system
// prompt and text as the prompt, and returns the reply. Its error is Pi's
// error message, or its output or exit.
func ask(ctx context.Context, command, model, effort, instructions, text string) (string, error) {
	provider, id, err := parseModel(model)
	if err != nil {
		return "", err
	}
	dir, err := os.MkdirTemp("", "ox-pi")
	if err != nil {
		return "", err
	}
	defer os.RemoveAll(dir)
	cmd := exec.CommandContext(ctx, command,
		"-p", "--mode", "json", "--no-session", "--no-tools", "--no-extensions", "--no-skills", "--no-prompt-templates",
		"--no-context-files", "--no-themes", "--no-approve", "--offline",
		"--system-prompt", instructions, "--append-system-prompt", "",
		"--provider", provider, "--model", id, "--thinking", level(effort))
	cmd.Dir = dir
	cmd.Stdin = strings.NewReader(text)
	out, stderr, waitErr := children.Run(cmd)
	var last *message
	plain := ""
	for line := range strings.Lines(out) {
		switch r := parse([]byte(line)).(type) {
		case record:
			if m := r.message(); r.Type == "message_end" && m.Role == "assistant" {
				last = &m
			}
		case plainText:
			if r != "" {
				plain = string(r)
			}
		}
	}
	switch {
	case last != nil && last.StopReason == "stop":
		return strings.TrimSpace(textOf(last.Content)), nil
	case last != nil && last.ErrorMessage != "":
		return "", errors.New(last.ErrorMessage)
	case plain != "":
		return "", errors.New(plain)
	case stderr != "":
		return "", errors.New(stderr)
	case ctx.Err() != nil:
		return "", context.Cause(ctx)
	case waitErr != nil:
		return "", waitErr
	}
	return "", errors.New("pi printed no reply")
}
