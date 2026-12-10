// Package ur is oxd's Ur harness. It starts a ur process, the program in
// internal/ur/engine, for each running Ur session and drives it over the
// protocol in internal/ur/wire, and runs ur -ask for one-shot requests.
package ur

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"slices"

	"github.com/kkestell/ox/internal/agent"
	"github.com/kkestell/ox/internal/openrouter"
	"github.com/kkestell/ox/internal/ur/engine"
)

// openRouterEfforts are the reasoning efforts OpenRouter takes.
var openRouterEfforts = []string{"max", "xhigh", "high", "medium", "low", "minimal", "none"}

// checkEfforts reports whether OpenRouter takes each of efforts, with any
// model.
func checkEfforts(model string, efforts []string) error {
	for _, effort := range efforts {
		if !slices.Contains(openRouterEfforts, effort) {
			return fmt.Errorf("Ur has no effort level %q", effort)
		}
	}
	return nil
}

// Harness starts agents that run command, the ur executable, posting to
// endpoint, asking the Decisions API at decisions in Auto, and keeping their
// conversations in dir, resolved against oxd's working directory. An empty
// endpoint or decisions leaves ur's own, OpenRouter's. providers maps a model
// ID to the provider order its requests pin; a model without one routes
// freely. key reads the OpenRouter API key each time ur starts.
func Harness(command, endpoint, dir string, providers map[string][]string, key func() (string, error)) agent.Harness {
	return agent.Harness{
		Start: func(options agent.Options) (agent.Agent, error) {
			return startAgent(command, endpoint, dir, providers, key, options)
		},
		Instructions:   engine.ReadAgents,
		CheckEfforts:   checkEfforts,
		TakesProviders: true,
		Ask: func(ctx context.Context, model, effort, instructions, text string) (string, error) {
			return ask(ctx, command, endpoint, providers, key, model, effort, instructions, text)
		},
	}
}

// requestFlags is the part of ur's command line both modes share.
func requestFlags(endpoint string, providers map[string][]string, model, effort string) []string {
	args := []string{"-model=" + model}
	if effort != "" {
		args = append(args, "-effort="+effort)
	}
	if len(providers) > 0 {
		data, _ := json.Marshal(providers) // strings always marshal
		args = append(args, "-providers="+string(data))
	}
	if endpoint != "" {
		args = append(args, "-endpoint="+endpoint)
	}
	return args
}

// keyPipe reads the key and returns the read end of a pipe holding it, for
// ur's fd 3, which no other process inherits. The caller closes it once ur
// has started. The key is far smaller than the pipe's buffer, so the write
// does not block.
func keyPipe(key func() (string, error)) (*os.File, error) {
	k, err := key()
	if errors.Is(err, openrouter.ErrNoKey) {
		return nil, err
	}
	if err != nil {
		return nil, fmt.Errorf("read the OpenRouter API key: %w", err)
	}
	r, w, err := os.Pipe()
	if err != nil {
		return nil, err
	}
	_, err = w.WriteString(k)
	w.Close()
	if err != nil {
		r.Close()
		return nil, err
	}
	return r, nil
}
