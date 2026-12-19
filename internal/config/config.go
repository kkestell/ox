package config

import (
	"bytes"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/kkestell/ox/internal/agent"
)

//go:embed default.json
var defaultConfig []byte

type Config struct {
	Harnesses map[string]Harness `json:"harnesses"`
	Defaults  Defaults           `json:"defaults"`
	Titling   Titling            `json:"titling"`
	// MaxChildDepth is how many levels of child sessions a top-level session
	// can have beneath it.
	MaxChildDepth int `json:"max_child_depth"`
	// AutoParkMinutes is how long a session's harness process stays unused
	// before oxd stops it, 0 for never. A pointer, so a missing field is told
	// from 0.
	AutoParkMinutes *int `json:"auto_park_minutes"`
	// RemotePort is the optional remote port, the TCP port for paired clients
	// on other devices, on every interface.
	RemotePort *uint16 `json:"remote_port,omitempty"`
}

type Defaults struct {
	Harness        string               `json:"harness"`
	Model          string               `json:"model"`
	Effort         string               `json:"effort"`
	PermissionMode agent.PermissionMode `json:"permission_mode"`
}

// Titling is the harness, model, and effort that title top-level sessions.
type Titling struct {
	Harness string `json:"harness"`
	Model   string `json:"model"`
	Effort  string `json:"effort"`
}

type Harness struct {
	Models []Model `json:"models"`
	// Command is the executable that runs the harness: a name looked up on
	// PATH or an absolute path.
	Command string `json:"command,omitempty"`
	// ThinkingSummaries is whether the harness streams a summary of its
	// thinking to show in the transcript.
	ThinkingSummaries bool `json:"thinking_summaries,omitempty"`
}

type Model struct {
	ID      string   `json:"id"`
	Name    string   `json:"name"`
	Efforts []Option `json:"efforts"`
}

type Option struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

func Load(path string) (*Config, error) {
	data, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		if err := writeDefault(path); err != nil {
			return nil, fmt.Errorf("write default configuration to %s: %w", path, err)
		}
		data, err = os.ReadFile(path)
	}
	if err != nil {
		return nil, err
	}
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	var config Config
	// Decode harnesses separately: old files include Ur models with
	// provider settings that aren't valid on any supported harness.
	file := struct {
		*Config
		Harnesses map[string]json.RawMessage `json:"harnesses"`
	}{Config: &config}
	if err := decoder.Decode(&file); err != nil {
		return nil, fmt.Errorf("read %s: %w", path, err)
	}
	if decoder.Decode(&struct{}{}) != io.EOF {
		return nil, fmt.Errorf("read %s: content after the configuration", path)
	}
	delete(file.Harnesses, "ur")
	if config.Titling.Harness == "ur" || config.Defaults.Harness == "ur" {
		var builtIn Config
		if err := json.Unmarshal(defaultConfig, &builtIn); err != nil {
			return nil, err
		}
		if config.Titling.Harness == "ur" {
			config.Titling = builtIn.Titling
		}
		if config.Defaults.Harness == "ur" {
			builtIn.Defaults.PermissionMode = config.Defaults.PermissionMode
			config.Defaults = builtIn.Defaults
		}
	}
	config.Harnesses = make(map[string]Harness, len(file.Harnesses))
	for name, raw := range file.Harnesses {
		var harness Harness
		decoder := json.NewDecoder(bytes.NewReader(raw))
		decoder.DisallowUnknownFields()
		if err := decoder.Decode(&harness); err != nil {
			return nil, fmt.Errorf("read %s: harness %q: %w", path, name, err)
		}
		if err := harness.check(); err != nil {
			return nil, fmt.Errorf("%s: harness %q: %w", path, name, err)
		}
		config.Harnesses[name] = harness
	}
	if err := config.Defaults.check(config.Harnesses); err != nil {
		return nil, fmt.Errorf("%s: defaults: %w", path, err)
	}
	if err := config.Titling.check(config.Harnesses); err != nil {
		return nil, fmt.Errorf("%s: %w", path, err)
	}
	if config.MaxChildDepth < 1 {
		return nil, fmt.Errorf("%s: max_child_depth must be at least 1", path)
	}
	if config.AutoParkMinutes == nil {
		return nil, fmt.Errorf("%s: auto_park_minutes is required", path)
	}
	if *config.AutoParkMinutes < 0 {
		return nil, fmt.Errorf("%s: auto_park_minutes must be 0 or more", path)
	}
	if config.RemotePort != nil && *config.RemotePort < 1024 {
		return nil, fmt.Errorf("%s: remote_port must be at least 1024", path)
	}
	return &config, nil
}

// Withhold removes models from harness's offered models, and the harness when
// none is left, and refuses when defaults or titling name what it removed.
func (c *Config) Withhold(harness string, models []string) error {
	h := c.Harnesses[harness]
	h.Models = slices.DeleteFunc(h.Models, func(m Model) bool { return slices.Contains(models, m.ID) })
	if len(h.Models) == 0 {
		delete(c.Harnesses, harness)
	} else {
		c.Harnesses[harness] = h
	}
	if err := c.Defaults.check(c.Harnesses); err != nil {
		return fmt.Errorf("defaults: %w", err)
	}
	return c.Titling.check(c.Harnesses)
}

// ParkAfter is how long a session's harness process stays unused before oxd
// stops it, 0 for never.
func (c *Config) ParkAfter() time.Duration {
	return time.Duration(*c.AutoParkMinutes) * time.Minute
}

// writeDefault creates path with the built-in configuration. The file is
// published by linking a finished temporary file, so no reader sees a partial
// file, and a file that appears meanwhile is kept.
func writeDefault(path string) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	temp, err := os.CreateTemp(dir, ".config-*")
	if err != nil {
		return err
	}
	defer os.Remove(temp.Name())
	if _, err := temp.Write(defaultConfig); err != nil {
		temp.Close()
		return err
	}
	if err := temp.Close(); err != nil {
		return err
	}
	if err := os.Link(temp.Name(), path); err != nil && !errors.Is(err, fs.ErrExist) {
		return err
	}
	return nil
}

// check requires models, and an ID and a name for every choice; the harness
// receives the ID as a flag. It gives a model without effort levels an empty
// list, which is how it is served. A command must be a name on PATH or an
// absolute path.
func (h *Harness) check() error {
	if len(h.Models) == 0 {
		return errors.New("needs models")
	}
	// A relative path would resolve against each session's workspace.
	if !filepath.IsAbs(h.Command) && strings.ContainsRune(h.Command, filepath.Separator) {
		return errors.New("command must be a name on PATH or an absolute path")
	}
	models := make(map[string]bool)
	for i := range h.Models {
		m := &h.Models[i]
		if err := addChoice(models, "model", m.ID, m.Name); err != nil {
			return err
		}
		if m.Efforts == nil {
			m.Efforts = []Option{}
		}
		if err := checkOptions("effort level", m.Efforts); err != nil {
			return fmt.Errorf("model %q: %w", m.ID, err)
		}
	}
	return nil
}

func checkOptions(kind string, options []Option) error {
	seen := make(map[string]bool)
	for _, o := range options {
		if err := addChoice(seen, kind, o.ID, o.Name); err != nil {
			return err
		}
	}
	return nil
}

func addChoice(seen map[string]bool, kind, id, name string) error {
	if id == "" {
		return fmt.Errorf("every %s needs an id", kind)
	}
	if name == "" {
		return fmt.Errorf("every %s needs a name, and %q has none", kind, id)
	}
	if seen[id] {
		return fmt.Errorf("duplicate %s id %q", kind, id)
	}
	seen[id] = true
	return nil
}

func (d Defaults) check(harnesses map[string]Harness) error {
	harness, ok := harnesses[d.Harness]
	if !ok {
		return fmt.Errorf("harness %q is not configured", d.Harness)
	}
	if err := harness.CheckModel(d.Model, d.Effort); err != nil {
		return err
	}
	if d.PermissionMode == "" {
		return errors.New("permission_mode is required")
	}
	return nil
}

func (t Titling) check(harnesses map[string]Harness) error {
	if t.Harness == "" {
		return errors.New("titling is required: name the harness, model, and effort that title sessions")
	}
	harness, ok := harnesses[t.Harness]
	if !ok {
		return fmt.Errorf("titling: harness %q is not configured", t.Harness)
	}
	if err := harness.CheckModel(t.Model, t.Effort); err != nil {
		return fmt.Errorf("titling: %w", err)
	}
	return nil
}

// CheckModel reports whether model is one of h's models and effort one of its
// effort levels, empty for a model that has none.
func (h Harness) CheckModel(model, effort string) error {
	for _, m := range h.Models {
		if m.ID != model {
			continue
		}
		if len(m.Efforts) == 0 && effort == "" || has(m.Efforts, effort) {
			return nil
		}
		return fmt.Errorf("effort %q is not one of %s's", effort, model)
	}
	return fmt.Errorf("model %q is not configured", model)
}

// Effort is the effort a session takes with model, given its current effort:
// current when model offers it, else model's first effort level, or empty
// for a model that has none.
func (h Harness) Effort(model, current string) string {
	for _, m := range h.Models {
		if m.ID != model {
			continue
		}
		if has(m.Efforts, current) {
			return current
		}
		if len(m.Efforts) > 0 {
			return m.Efforts[0].ID
		}
	}
	return ""
}

func has(options []Option, id string) bool {
	for _, o := range options {
		if o.ID == id {
			return true
		}
	}
	return false
}
