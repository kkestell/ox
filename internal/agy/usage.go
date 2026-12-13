package agy

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os/exec"
	"slices"
	"strings"
	"time"

	"github.com/kkestell/ox/internal/agent"
	"github.com/kkestell/ox/internal/children"
)

// usage reads agy's quota for the group whose description names the model:
// its listed name without the thinking level in parentheses, or the whole
// listed name for a model without a thinking level.
func usage(command string, models func() (map[string]string, error)) func(agent.ModelEffort) ([]agent.UsageWindow, error) {
	return func(s agent.ModelEffort) ([]agent.UsageWindow, error) {
		listed, err := models()
		if err != nil {
			return nil, err
		}
		name, err := label(listed, s.Model, s.Effort)
		if err != nil {
			return nil, err
		}
		if s.Effort != "" {
			name, _, _ = strings.Cut(name, " (")
		}
		ctx, cancel := context.WithTimeout(context.Background(), agent.StartupLimit)
		defer cancel()
		out, stderr, err := children.Run(exec.CommandContext(ctx, command, "usage", "--json"))
		if err != nil {
			if stderr != "" {
				return nil, errors.New(stderr)
			}
			return nil, err
		}
		return quota([]byte(out), name)
	}
}

// quota returns the windows of the group in `agy usage --json` output whose
// model list includes name.
func quota(out []byte, name string) ([]agent.UsageWindow, error) {
	var response struct {
		Status  string `json:"status"`
		Command struct {
			Data struct {
				Groups []struct {
					Description string `json:"description"`
					Buckets     []struct {
						Window    string  `json:"window"`
						Remaining float64 `json:"remaining_fraction"`
						Reset     string  `json:"reset_time"`
					} `json:"buckets"`
				} `json:"groups"`
			} `json:"data"`
		} `json:"command"`
	}
	if err := json.Unmarshal(out, &response); err != nil {
		return nil, err
	}
	if response.Status != "SUCCESS" {
		return nil, fmt.Errorf("agy usage reported status %q", response.Status)
	}
	for _, group := range response.Command.Data.Groups {
		models := strings.TrimPrefix(group.Description, "Models within this group: ")
		if !slices.Contains(strings.Split(models, ", "), name) {
			continue
		}
		var windows []agent.UsageWindow
		for _, b := range group.Buckets {
			var seconds int64
			switch b.Window {
			case "5h":
				seconds = 18000
			case "weekly":
				seconds = 604800
			default:
				continue
			}
			if b.Reset == "" {
				continue
			}
			reset, err := time.Parse(time.RFC3339, b.Reset)
			if err != nil {
				return nil, err
			}
			windows = append(windows, agent.UsageWindow{IntervalSeconds: seconds, UsedPercent: (1 - b.Remaining) * 100, ResetsAt: reset})
		}
		return windows, nil
	}
	return nil, fmt.Errorf("agy usage names no quota group for %s", name)
}
