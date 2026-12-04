package config

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestDefaultsMustBeConfiguredChoices(t *testing.T) {
	builtIn, err := Load(filepath.Join(t.TempDir(), "missing.json"))
	if err != nil {
		t.Fatalf("built-in configuration: %v", err)
	}
	if builtIn.ParkAfter() != 5*time.Minute {
		t.Errorf("built-in ParkAfter() = %v, want 5 minutes", builtIn.ParkAfter())
	}
	const harnesses = `"harnesses":{"h":{"models":[{"id":"m","name":"M","efforts":[{"id":"low","name":"Low"}]},{"id":"plain","name":"Plain","efforts":[]}]}}`
	const titling = `"titling":{"harness":"h","model":"m","effort":"low"}`
	for defaults, valid := range map[string]bool{
		`{"harness":"h","model":"m","effort":"low","permission_mode":"auto"}`:  true,
		`{"harness":"h","model":"plain","effort":"","permission_mode":"auto"}`: true,
		``: false,
		`{"harness":"x","model":"m","effort":"low","permission_mode":"auto"}`:        false,
		`{"harness":"h","model":"x","effort":"low","permission_mode":"auto"}`:        false,
		`{"harness":"h","model":"m","effort":"","permission_mode":"auto"}`:           false,
		`{"harness":"h","model":"plain","effort":"low","permission_mode":"auto"}`:    false,
		`{"harness":"h","model":"m","effort":"low","permission_mode":"x"}`:           false,
		`{"harness":"h","model":"m","effort":"low","permission_mode":"acceptEdits"}`: false,
		`{"harness":"h","model":"m","effort":"low"}`:                                 false,
	} {
		path := filepath.Join(t.TempDir(), "config.json")
		data := `{` + harnesses + `,` + titling + `,"max_child_depth":2,"auto_park_minutes":5}`
		if defaults != "" {
			data = `{` + harnesses + `,"defaults":` + defaults + `,` + titling + `,"max_child_depth":2,"auto_park_minutes":5}`
		}
		if err := os.WriteFile(path, []byte(data), 0o600); err != nil {
			t.Fatal(err)
		}
		if _, err := Load(path); (err == nil) != valid {
			t.Errorf("defaults %s: valid %v, got %v", defaults, valid, err)
		}
	}

	const defaults = `"defaults":{"harness":"h","model":"m","effort":"low","permission_mode":"auto"}`
	for _, depth := range []string{`,"max_child_depth":0`, ``} {
		path := filepath.Join(t.TempDir(), "config.json")
		if err := os.WriteFile(path, []byte(`{`+harnesses+`,`+defaults+`,`+titling+depth+`}`), 0o600); err != nil {
			t.Fatal(err)
		}
		if _, err := Load(path); err == nil || !strings.HasSuffix(err.Error(), "max_child_depth must be at least 1") {
			t.Errorf("max_child_depth %q: got %v", depth, err)
		}
	}

	for _, c := range []struct{ field, err string }{
		{``, "auto_park_minutes is required"},
		{`,"auto_park_minutes":-1`, "auto_park_minutes must be 0 or more"},
		{`,"auto_park_minutes":0`, ""},
	} {
		path := filepath.Join(t.TempDir(), "config.json")
		if err := os.WriteFile(path, []byte(`{`+harnesses+`,`+defaults+`,`+titling+`,"max_child_depth":2`+c.field+`}`), 0o600); err != nil {
			t.Fatal(err)
		}
		cfg, err := Load(path)
		switch {
		case c.err == "" && err != nil:
			t.Errorf("auto_park_minutes %q: %v", c.field, err)
		case c.err == "" && cfg.ParkAfter() != 0:
			t.Errorf("auto_park_minutes %q: ParkAfter() = %v", c.field, cfg.ParkAfter())
		case c.err != "" && (err == nil || !strings.HasSuffix(err.Error(), c.err)):
			t.Errorf("auto_park_minutes %q: got %v, want %q", c.field, err, c.err)
		}
	}

	path := filepath.Join(t.TempDir(), "config.json")
	if err := os.WriteFile(path, []byte(`{`+harnesses+`,`+defaults+`,`+titling+`,"max_child_depth":2,"auto_park_minutes":5,"web_address":"localhost:8080"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := Load(path); err == nil || !strings.Contains(err.Error(), `unknown field "web_address"`) {
		t.Errorf("with web_address: got %v", err)
	}

	path = filepath.Join(t.TempDir(), "config.json")
	data := `{` + harnesses + `,` + defaults + `,` + titling + `,"max_child_depth":2,"auto_park_minutes":5}}`
	if err := os.WriteFile(path, []byte(data), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := Load(path); err == nil {
		t.Error("a configuration followed by more content loaded")
	}
}

func TestIPhonePort(t *testing.T) {
	for _, test := range []struct {
		value string
		port  uint16
		valid bool
	}{
		{"", 0, true},
		{"1024", 1024, true},
		{"65535", 65535, true},
		{"0", 0, false},
		{"1023", 0, false},
		{"65536", 0, false},
		{"-1", 0, false},
		{"1024.5", 0, false},
		{`"17840"`, 0, false},
	} {
		t.Run(test.value, func(t *testing.T) {
			data := bytes.TrimSpace(defaultConfig)
			if test.value != "" {
				data = []byte(string(data[:len(data)-1]) + `,"iphone_port":` + test.value + "}")
			}
			path := filepath.Join(t.TempDir(), "config.json")
			if err := os.WriteFile(path, data, 0o600); err != nil {
				t.Fatal(err)
			}
			cfg, err := Load(path)
			if !test.valid {
				if err == nil || !strings.Contains(err.Error(), "iphone_port") {
					t.Fatalf("invalid iphone_port: %v", err)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if test.port == 0 {
				if cfg.IPhonePort != nil {
					t.Fatalf("iphone_port configured by default: %d", *cfg.IPhonePort)
				}
			} else if cfg.IPhonePort == nil || *cfg.IPhonePort != test.port {
				t.Fatalf("iphone_port %s did not select port %d", test.value, test.port)
			}
		})
	}
}

// Permission modes are Ox's own, so a configuration that lists a harness's
// permission modes is refused.
func TestPermissionModesAreNotConfigured(t *testing.T) {
	path := filepath.Join(t.TempDir(), "config.json")
	data := `{"harnesses":{"h":{"models":[{"id":"m","name":"M"}],"permission_modes":[{"id":"auto","name":"Auto"}]}},` +
		`"defaults":{"harness":"h","model":"m","effort":"","permission_mode":"auto"},` +
		`"titling":{"harness":"h","model":"m","effort":""},"max_child_depth":2,"auto_park_minutes":5}`
	if err := os.WriteFile(path, []byte(data), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := Load(path); err == nil || !strings.Contains(err.Error(), `unknown field "permission_modes"`) {
		t.Errorf("a configuration listing permission modes: got %v", err)
	}
}

// The configuration names the harness, model, and effort that title sessions,
// from those it offers.
func TestTitling(t *testing.T) {
	cfg, err := Load(filepath.Join(t.TempDir(), "missing.json"))
	if err != nil {
		t.Fatalf("built-in configuration: %v", err)
	}
	if cfg.Titling != (Titling{Harness: "claude", Model: "claude-haiku-5-5", Effort: "low"}) {
		t.Errorf("built-in titling = %+v", cfg.Titling)
	}
	const catalog = `"harnesses":{"h":{"models":[{"id":"m","name":"M","efforts":[{"id":"low","name":"Low"}]}]}},` +
		`"defaults":{"harness":"h","model":"m","effort":"low","permission_mode":"auto"},"max_child_depth":2,"auto_park_minutes":5`
	for _, c := range []struct{ titling, err string }{
		{`,"titling":{"harness":"h","model":"m","effort":"low"}`, ""},
		{``, "titling is required: name the harness, model, and effort that title sessions"},
		{`,"titling":{"harness":"","model":"m","effort":"low"}`, "titling is required: name the harness, model, and effort that title sessions"},
		{`,"titling":{"harness":"x","model":"m","effort":"low"}`, `titling: harness "x" is not configured`},
		{`,"titling":{"harness":"h","model":"x","effort":"low"}`, `titling: model "x" is not configured`},
		{`,"titling":{"harness":"h","model":"m","effort":"max"}`, `titling: effort "max" is not one of m's`},
	} {
		path := filepath.Join(t.TempDir(), "config.json")
		if err := os.WriteFile(path, []byte(`{`+catalog+c.titling+`}`), 0o600); err != nil {
			t.Fatal(err)
		}
		_, err := Load(path)
		if c.err == "" && err != nil || c.err != "" && (err == nil || err.Error() != path+": "+c.err) {
			t.Errorf("%s: want %q, got %v", c.titling, c.err, err)
		}
	}
}

// Claude's command is a name looked up on PATH or an absolute path, never a
// path relative to the directory the harness happens to run in.
func TestHarnessCommand(t *testing.T) {
	for _, harness := range []string{"claude", "pi"} {
		for command, ok := range map[string]bool{
			harness:           true,
			"/opt/" + harness: true,
			"bin/" + harness:  false,
		} {
			harnesses := `"harnesses":{"h":{"models":[{"id":"m","name":"M"}]},"` + harness + `":{"models":[{"id":"m","name":"M"}],"command":"` + command + `"}}`
			_, err := load(t, harnesses+strings.TrimPrefix(catalog, harnessH))
			if (err == nil) != ok {
				t.Errorf("command %q: want accepted %v, got %v", command, ok, err)
			}
		}
	}
}

// Only Claude and Pi set command, which they need, and only Claude sets
// thinking_summaries.
func TestClaudeOnlySettings(t *testing.T) {
	for _, c := range []struct{ harness, settings, err string }{
		{"claude", `,"command":"claude"`, ""},
		{"claude", `,"command":"claude","thinking_summaries":true`, ""},
		{"claude", `,"thinking_summaries":false`, `harness "claude": needs command`},
		{"pi", `,"command":"pi"`, ""},
		{"pi", ``, `harness "pi": needs command`},
		{"pi", `,"command":"pi","thinking_summaries":true`, `harness "pi": takes no thinking_summaries`},
		{"h", `,"command":"ur"`, `harness "h": takes no command`},
		{"h", `,"thinking_summaries":true`, `harness "h": takes no thinking_summaries`},
	} {
		harnesses := `"harnesses":{"h":{"models":[{"id":"m","name":"M"}]` + c.settings + `}}`
		if c.harness != "h" {
			harnesses = `"harnesses":{"h":{"models":[{"id":"m","name":"M"}]},"` + c.harness + `":{"models":[{"id":"m","name":"M"}]` + c.settings + `}}`
		}
		_, err := load(t, harnesses+strings.TrimPrefix(catalog, harnessH))
		if c.err == "" && err != nil || c.err != "" && (err == nil || !strings.HasSuffix(err.Error(), c.err)) {
			t.Errorf("%s with %s: want %q, got %v", c.harness, c.settings, c.err, err)
		}
	}
}

// harnessH is catalog's harness.
const harnessH = `"harnesses":{"h":{"models":[{"id":"m","name":"M"}]}}`

// catalog is a configuration's fields.
const catalog = harnessH + `,` +
	`"defaults":{"harness":"h","model":"m","effort":"","permission_mode":"auto"},` +
	`"titling":{"harness":"h","model":"m","effort":""},"max_child_depth":2,"auto_park_minutes":5`

// load loads a configuration file holding fields.
func load(t *testing.T, fields string) (*Config, error) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "config.json")
	if err := os.WriteFile(path, []byte(`{`+fields+`}`), 0o600); err != nil {
		t.Fatal(err)
	}
	return Load(path)
}

// harness/list serves the catalog as loaded, and a client reads every list in
// it, for every harness.
func TestCatalogListsArePresent(t *testing.T) {
	load := func(other string) (*Config, error) {
		path := filepath.Join(t.TempDir(), "config.json")
		data := `{"harnesses":{"h":{"models":[{"id":"m","name":"M"}]},` +
			`"other":` + other + `},"defaults":{"harness":"h","model":"m","effort":"","permission_mode":"auto"},` +
			`"titling":{"harness":"h","model":"m","effort":""},"max_child_depth":2,"auto_park_minutes":5}`
		if err := os.WriteFile(path, []byte(data), 0o600); err != nil {
			t.Fatal(err)
		}
		return Load(path)
	}
	if _, err := load(`{}`); err == nil {
		t.Error("a harness without models loaded")
	}
	cfg, err := load(`{"models":[{"id":"m","name":"M"}]}`)
	if err != nil {
		t.Fatal(err)
	}
	if data, _ := json.Marshal(cfg.Harnesses); strings.Contains(string(data), "null") {
		t.Errorf("a model without effort levels is served null: %s", data)
	}
}

// Providers serves Ur the provider order of each model that sets one.
func TestProviders(t *testing.T) {
	h := Harness{Models: []Model{
		{ID: "pinned", Providers: []string{"a/x", "b/y"}},
		{ID: "free"},
	}}
	providers := h.Providers()
	if len(providers) != 1 || strings.Join(providers["pinned"], ",") != "a/x,b/y" {
		t.Errorf("Providers() = %v", providers)
	}
}

// A choice needs a name and an ID that identifies exactly one option in its own list.
func TestChoiceIDsAndNames(t *testing.T) {
	for _, c := range []struct{ harness, want string }{
		{`{"models":[{"id":"","name":"M","efforts":[{"id":"low","name":"Low"}]},{"id":"m","name":"M","efforts":[{"id":"low","name":"Low"}]}]}`, "every model needs an id"},
		{`{"models":[{"id":"m","name":"M","efforts":[{"id":"low","name":"Low"},{"id":"","name":"High"}]}]}`, "every effort level needs an id"},
		{`{"models":[{"id":"m","name":"M","efforts":[{"id":"low","name":"Low"}]},{"id":"m","name":"Other"}]}`, `duplicate model id "m"`},
		{`{"models":[{"id":"m","name":"M","efforts":[{"id":"low","name":"Low"},{"id":"low","name":"Other"}]}]}`, `duplicate effort level id "low"`},
		{`{"models":[{"id":"m","name":"","efforts":[{"id":"low","name":"Low"}]}]}`, `every model needs a name, and "m" has none`},
		{`{"models":[{"id":"m","efforts":[{"id":"low","name":"Low"}]}]}`, `every model needs a name, and "m" has none`},
		{`{"models":[{"id":"m","name":"M","efforts":[{"id":"low","name":""}]}]}`, `every effort level needs a name, and "low" has none`},
		{`{"models":[{"id":"m","name":"M","efforts":[{"id":"low"}]}]}`, `every effort level needs a name, and "low" has none`},
	} {
		path := filepath.Join(t.TempDir(), "config.json")
		data := `{"harnesses":{"h":` + c.harness + `},"defaults":{"harness":"h","model":"m","effort":"low","permission_mode":"auto"},"titling":{"harness":"h","model":"m","effort":"low"},"max_child_depth":2,"auto_park_minutes":5}`
		if err := os.WriteFile(path, []byte(data), 0o600); err != nil {
			t.Fatal(err)
		}
		if _, err := Load(path); err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("loading %s: got error %v, not one saying %q", c.harness, err, c.want)
		}
	}
}

// A session moving to a model keeps its effort when the model offers it, or
// takes the model's first, or none for a model without effort levels.
func TestEffort(t *testing.T) {
	h := Harness{Models: []Model{
		{ID: "m", Efforts: []Option{{ID: "low"}, {ID: "high"}}},
		{ID: "flat", Efforts: []Option{}},
	}}
	for _, c := range []struct{ model, current, want string }{
		{"m", "high", "high"},
		{"m", "medium", "low"},
		{"m", "", "low"},
		{"flat", "high", ""},
	} {
		if got := h.Effort(c.model, c.current); got != c.want {
			t.Errorf("Effort(%q, %q) = %q, not %q", c.model, c.current, got, c.want)
		}
	}
}

func TestLoadWritesTheDefault(t *testing.T) {
	path := filepath.Join(t.TempDir(), "ox", "config.json")
	first, err := Load(path)
	if err != nil {
		t.Fatal(err)
	}
	if data, err := os.ReadFile(path); err != nil || !bytes.Equal(data, defaultConfig) {
		t.Fatalf("written file differs from the built-in configuration: %v", err)
	}
	for file, mode := range map[string]os.FileMode{path: 0o600, filepath.Dir(path): 0o700} {
		if info, err := os.Stat(file); err != nil || info.Mode().Perm() != mode {
			t.Errorf("%s: mode %v, %v; want %v", file, info.Mode().Perm(), err, mode)
		}
	}
	pi := first.Harnesses["pi"]
	if pi.Command != "pi" || len(pi.Models) != 4 || pi.Models[0].ID != "openai-codex/gpt-6.2-sol" {
		t.Errorf("the built-in configuration's Pi: %+v", pi)
	}
	second, err := Load(path)
	if err != nil || !reflect.DeepEqual(first, second) {
		t.Errorf("reload: %v; configurations equal: %v", err, reflect.DeepEqual(first, second))
	}

	for round := range 50 {
		racePath := filepath.Join(t.TempDir(), "config.json")
		configs := make([]*Config, 8)
		errs := make([]error, len(configs))
		var wg sync.WaitGroup
		for i := range configs {
			wg.Go(func() {
				configs[i], errs[i] = Load(racePath)
			})
		}
		wg.Wait()
		for i := range configs {
			if errs[i] != nil {
				t.Fatalf("round %d, concurrent load %d: %v", round, i, errs[i])
			}
			if !reflect.DeepEqual(configs[0], configs[i]) {
				t.Errorf("round %d, concurrent load %d differs from load 0", round, i)
			}
		}
		if entries, err := os.ReadDir(filepath.Dir(racePath)); err != nil || len(entries) != 1 || entries[0].Name() != "config.json" {
			t.Errorf("round %d, directory after concurrent loads: %v, %v", round, entries, err)
		}
	}

	invalid := filepath.Join(t.TempDir(), "config.json")
	if err := os.WriteFile(invalid, []byte("{"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := Load(invalid); err == nil {
		t.Error("an invalid file loaded")
	}
	if data, _ := os.ReadFile(invalid); string(data) != "{" {
		t.Errorf("invalid file rewritten as %q", data)
	}

	locked := t.TempDir()
	if err := os.Chmod(locked, 0o500); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.Chmod(locked, 0o700) })
	if _, err := Load(filepath.Join(locked, "ox", "config.json")); err == nil || !strings.HasPrefix(err.Error(), "write default configuration to") {
		t.Errorf("directory that cannot be created: got %v", err)
	}
}

// Withhold removes models, removes a harness left with none, and refuses
// when defaults or titling name a removed model.
func TestWithhold(t *testing.T) {
	both := `"harnesses":{"h":{"models":[{"id":"m","name":"M"}]},"o":{"models":[{"id":"a","name":"A"},{"id":"b","name":"B"}]}}`
	cfg, err := load(t, both+strings.TrimPrefix(catalog, harnessH))
	if err != nil {
		t.Fatal(err)
	}
	if err := cfg.Withhold("o", []string{"a"}); err != nil {
		t.Fatal(err)
	}
	if models := cfg.Harnesses["o"].Models; len(models) != 1 || models[0].ID != "b" {
		t.Errorf("after withholding a: %+v", models)
	}
	if err := cfg.Withhold("o", []string{"b"}); err != nil {
		t.Fatal(err)
	}
	if _, ok := cfg.Harnesses["o"]; ok {
		t.Error("a harness without models is still offered")
	}
	for _, c := range []struct{ fields, err string }{
		{`"defaults":{"harness":"o","model":"a","effort":"","permission_mode":"auto"},"titling":{"harness":"h","model":"m","effort":""}`, `defaults: model "a" is not configured`},
		{`"defaults":{"harness":"h","model":"m","effort":"","permission_mode":"auto"},"titling":{"harness":"o","model":"a","effort":""}`, `titling: model "a" is not configured`},
	} {
		cfg, err := load(t, both+","+c.fields+`,"max_child_depth":2,"auto_park_minutes":5`)
		if err != nil {
			t.Fatal(err)
		}
		if err := cfg.Withhold("o", []string{"a"}); err == nil || err.Error() != c.err {
			t.Errorf("got %v, want %q", err, c.err)
		}
	}
}
