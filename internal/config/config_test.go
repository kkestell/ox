package config

import (
	"bytes"
	"encoding/json"
	"net/netip"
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
	if builtIn.ArchiveAfter() != time.Hour {
		t.Errorf("built-in ArchiveAfter() = %v, want an hour", builtIn.ArchiveAfter())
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
		data := `{` + harnesses + `,` + titling + `,"max_child_depth":2,"auto_archive_minutes":60,"auto_park_minutes":5,"web_address":"localhost:8080"}`
		if defaults != "" {
			data = `{` + harnesses + `,"defaults":` + defaults + `,` + titling + `,"max_child_depth":2,"auto_archive_minutes":60,"auto_park_minutes":5,"web_address":"localhost:8080"}`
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
		{``, "auto_archive_minutes is required"},
		{`,"auto_archive_minutes":-1`, "auto_archive_minutes must be 0 or more"},
		{`,"auto_archive_minutes":0`, ""},
	} {
		path := filepath.Join(t.TempDir(), "config.json")
		if err := os.WriteFile(path, []byte(`{`+harnesses+`,`+defaults+`,`+titling+`,"max_child_depth":2,"auto_park_minutes":5,"web_address":"localhost:8080"`+c.field+`}`), 0o600); err != nil {
			t.Fatal(err)
		}
		cfg, err := Load(path)
		switch {
		case c.err == "" && err != nil:
			t.Errorf("auto_archive_minutes %q: %v", c.field, err)
		case c.err == "" && cfg.ArchiveAfter() != 0:
			t.Errorf("auto_archive_minutes %q: ArchiveAfter() = %v", c.field, cfg.ArchiveAfter())
		case c.err != "" && (err == nil || !strings.HasSuffix(err.Error(), c.err)):
			t.Errorf("auto_archive_minutes %q: got %v, want %q", c.field, err, c.err)
		}
	}

	for _, c := range []struct{ field, err string }{
		{``, "auto_park_minutes is required"},
		{`,"auto_park_minutes":-1`, "auto_park_minutes must be 0 or more"},
		{`,"auto_park_minutes":0`, ""},
	} {
		path := filepath.Join(t.TempDir(), "config.json")
		if err := os.WriteFile(path, []byte(`{`+harnesses+`,`+defaults+`,`+titling+`,"max_child_depth":2,"auto_archive_minutes":60,"web_address":"localhost:8080"`+c.field+`}`), 0o600); err != nil {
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
	if err := os.WriteFile(path, []byte(`{`+harnesses+`,`+defaults+`,`+titling+`,"max_child_depth":2,"auto_archive_minutes":60,"auto_park_minutes":5}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := Load(path); err == nil || !strings.HasSuffix(err.Error(), "web_address is required") {
		t.Errorf("without web_address: got %v", err)
	}

	path = filepath.Join(t.TempDir(), "config.json")
	data := `{` + harnesses + `,` + defaults + `,` + titling + `,"max_child_depth":2,"auto_archive_minutes":60,"auto_park_minutes":5,"web_address":"localhost:8080"}}`
	if err := os.WriteFile(path, []byte(data), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := Load(path); err == nil {
		t.Error("a configuration followed by more content loaded")
	}
}

// Permission modes are Ox's own, so a configuration that lists a harness's
// permission modes is refused.
func TestPermissionModesAreNotConfigured(t *testing.T) {
	path := filepath.Join(t.TempDir(), "config.json")
	data := `{"harnesses":{"h":{"models":[{"id":"m","name":"M"}],"permission_modes":[{"id":"auto","name":"Auto"}]}},` +
		`"defaults":{"harness":"h","model":"m","effort":"","permission_mode":"auto"},` +
		`"titling":{"harness":"h","model":"m","effort":""},"max_child_depth":2,"auto_archive_minutes":60,"auto_park_minutes":5,"web_address":"localhost:8080"}`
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
		`"defaults":{"harness":"h","model":"m","effort":"low","permission_mode":"auto"},"max_child_depth":2,"auto_archive_minutes":60,"auto_park_minutes":5,"web_address":"localhost:8080"`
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

// A tailscale_ip must be an IPv4 address within Tailscale's range, set
// together with a tailscale_port. Without them, Ox serves only its web
// address.
func TestTailnet(t *testing.T) {
	for _, c := range []struct {
		setting string
		ok      bool
		want    netip.AddrPort
	}{
		{``, true, netip.AddrPort{}},
		{`,"tailscale_ip":""`, true, netip.AddrPort{}},
		{`,"tailscale_ip":"100.64.0.1","tailscale_port":17840`, true, netip.MustParseAddrPort("100.64.0.1:17840")},
		{`,"tailscale_ip":"100.127.255.255","tailscale_port":1`, true, netip.MustParseAddrPort("100.127.255.255:1")},
		{`,"tailscale_port":17840`, false, netip.AddrPort{}},
		{`,"tailscale_ip":"100.64.0.1"`, false, netip.AddrPort{}},
		{`,"tailscale_ip":"100.64.0.1","tailscale_port":65536`, false, netip.AddrPort{}},
		{`,"tailscale_ip":"not-an-ip","tailscale_port":17840`, false, netip.AddrPort{}},
		{`,"tailscale_ip":"100.63.255.255","tailscale_port":17840`, false, netip.AddrPort{}},
		{`,"tailscale_ip":"100.128.0.0","tailscale_port":17840`, false, netip.AddrPort{}},
		{`,"tailscale_ip":"::ffff:100.64.0.1","tailscale_port":17840`, false, netip.AddrPort{}},
		{`,"tailscale_ip":"fd7a:115c:a1e0::1","tailscale_port":17840`, false, netip.AddrPort{}},
	} {
		cfg, err := load(t, catalog+`,"web_address":"localhost:8080"`+c.setting)
		if (err == nil) != c.ok || err == nil && cfg.Tailnet() != c.want {
			t.Errorf("%s: want %v, %v; got %v", c.setting, c.ok, c.want, err)
		}
	}
}

// The web address names a host, so ox never serves every interface.
func TestWebAddress(t *testing.T) {
	for addr, ok := range map[string]bool{
		":8080":           false,
		"0.0.0.0:8080":    false,
		"[::]:8080":       false,
		"localhost":       false,
		"localhost:8080":  true,
		"127.0.0.1:8080":  true,
		"100.64.1.2:8080": true,
	} {
		if _, err := load(t, catalog+`,"web_address":"`+addr+`"`); (err == nil) != ok {
			t.Errorf("web_address %q: want accepted %v, got %v", addr, ok, err)
		}
	}
}

// A harness's command is a name looked up on PATH or an absolute path, never
// a path relative to the directory the harness happens to run in.
func TestHarnessCommand(t *testing.T) {
	for command, ok := range map[string]bool{
		"claude":      true,
		"/opt/claude": true,
		"bin/claude":  false,
	} {
		harness := `"harnesses":{"h":{"models":[{"id":"m","name":"M"}],"command":"` + command + `"}}`
		_, err := load(t, harness+strings.TrimPrefix(catalog, harnessH)+`,"web_address":"localhost:8080"`)
		if (err == nil) != ok {
			t.Errorf("command %q: want accepted %v, got %v", command, ok, err)
		}
	}
}

// harnessH is catalog's harness.
const harnessH = `"harnesses":{"h":{"models":[{"id":"m","name":"M"}]}}`

// catalog is a configuration's fields other than web_address and Tailscale's.
const catalog = harnessH + `,` +
	`"defaults":{"harness":"h","model":"m","effort":"","permission_mode":"auto"},` +
	`"titling":{"harness":"h","model":"m","effort":""},"max_child_depth":2,"auto_archive_minutes":60,"auto_park_minutes":5`

// load loads a configuration file holding fields.
func load(t *testing.T, fields string) (*Config, error) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "config.json")
	if err := os.WriteFile(path, []byte(`{`+fields+`}`), 0o600); err != nil {
		t.Fatal(err)
	}
	return Load(path)
}

// harness/list serves the catalog as loaded, and the web client reads every
// list in it, for every harness.
func TestCatalogListsArePresent(t *testing.T) {
	load := func(other string) (*Config, error) {
		path := filepath.Join(t.TempDir(), "config.json")
		data := `{"harnesses":{"h":{"models":[{"id":"m","name":"M"}]},` +
			`"other":` + other + `},"defaults":{"harness":"h","model":"m","effort":"","permission_mode":"auto"},` +
			`"titling":{"harness":"h","model":"m","effort":""},"max_child_depth":2,"auto_archive_minutes":60,"auto_park_minutes":5,"web_address":"localhost:8080"}`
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
		data := `{"harnesses":{"h":` + c.harness + `},"defaults":{"harness":"h","model":"m","effort":"low","permission_mode":"auto"},"titling":{"harness":"h","model":"m","effort":"low"},"max_child_depth":2,"auto_archive_minutes":60,"auto_park_minutes":5,"web_address":"localhost:8080"}`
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
