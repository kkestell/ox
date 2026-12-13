package agy

import (
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/kkestell/ox/internal/agent"
)

const sample = `{"status":"SUCCESS","command":{"data":{"groups":[
  {"name":"Gemini","description":"Models within this group: Gemini 4 Neon, Gemini 4 Carbon, Gemini 4 Hydrogen, Orchestrator (Neon), Orchestrator (Carbon), Orchestrator (Argon)","buckets":[
    {"name":"gemini-weekly","window":"weekly","remaining_fraction":0.75,"reset_time":"2026-12-18T12:00:00Z"},
    {"name":"gemini-5h","window":"5h","remaining_fraction":0.5,"reset_time":"2026-12-13T18:00:00Z"}
  ]},
  {"name":"Other","description":"Models within this group: Claude Opus 5.5","buckets":[
    {"window":"weekly","remaining_fraction":1}
  ]}
]}}}`

var gemini = []agent.UsageWindow{
	{IntervalSeconds: 604800, UsedPercent: 25, ResetsAt: time.Date(2026, 12, 18, 12, 0, 0, 0, time.UTC)},
	{IntervalSeconds: 18000, UsedPercent: 50, ResetsAt: time.Date(2026, 12, 13, 18, 0, 0, 0, time.UTC)},
}

func TestQuota(t *testing.T) {
	if got, err := quota([]byte(sample), "Gemini 4 Hydrogen"); err != nil || !slices.Equal(got, gemini) {
		t.Errorf("Gemini: %+v, %v", got, err)
	}
	if got, err := quota([]byte(sample), "Claude Opus 5.5"); err != nil || len(got) != 0 {
		t.Errorf("full bucket: %+v, %v", got, err)
	}
	if _, err := quota([]byte(sample), "Gemini 4"); err == nil || err.Error() != "agy usage names no quota group for Gemini 4" {
		t.Errorf("unknown model: %v", err)
	}
	if _, err := quota([]byte(`{"status":"ERROR"}`), "Gemini 4 Hydrogen"); err == nil || err.Error() != `agy usage reported status "ERROR"` {
		t.Errorf("status: %v", err)
	}
}

func TestUsageNamesModel(t *testing.T) {
	command := filepath.Join(t.TempDir(), "agy")
	const script = `#!/bin/sh
case "$*" in
models) printf 'Fetching available models...\ngemini-4-hydrogen-low\tGemini 4 Hydrogen (Low)\ngemini-pro-orchestrator-argon\tOrchestrator (Argon)\n' ;;
'usage --json') printf '%s\n' '` + sample + `' ;;
*) exit 1 ;;
esac
`
	if err := os.WriteFile(command, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	read := usage(command, models(command))
	s := agent.ModelEffort{Model: "gemini-4-hydrogen", Effort: "low"}
	if got, err := read(s); err != nil || !slices.Equal(got, gemini) {
		t.Errorf("usage: %+v, %v", got, err)
	}
	s.Effort = "high"
	if _, err := read(s); err == nil || err.Error() != `agy does not list model "gemini-4-hydrogen" at thinking level "high"` {
		t.Errorf("unlisted effort: %v", err)
	}
	if got, err := read(agent.ModelEffort{Model: "gemini-pro-orchestrator-argon"}); err != nil || !slices.Equal(got, gemini) {
		t.Errorf("model without a level: %+v, %v", got, err)
	}
}
