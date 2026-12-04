package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/kkestell/ox/internal/agent"
	"github.com/kkestell/ox/internal/autocheck"
	"github.com/kkestell/ox/internal/claude"
	"github.com/kkestell/ox/internal/config"
	"github.com/kkestell/ox/internal/fake"
	"github.com/kkestell/ox/internal/openrouter"
	"github.com/kkestell/ox/internal/pi"
	"github.com/kkestell/ox/internal/store"
	"github.com/kkestell/ox/internal/ur"
)

func TestListenIPhone(t *testing.T) {
	listeners, err := listenIPhone(nil, nil)
	if listeners != nil || err != nil {
		t.Fatalf("without iphone_port: got %v, %v", listeners, err)
	}

	// Let the system select an unused port, then try to bind it a second time.
	// The IPv6 loopback address stands in for a Tailscale address.
	var port uint16
	listeners, err = listenIPhone(&port, []net.IP{net.IPv6loopback})
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		for _, l := range listeners {
			l.Close()
		}
	}()
	if len(listeners) != 2 {
		t.Fatalf("got %d iPhone listeners, want loopback and the Tailscale address", len(listeners))
	}
	address := listeners[0].Addr().(*net.TCPAddr)
	other := listeners[1].Addr().(*net.TCPAddr)
	if !address.IP.Equal(net.IPv4(127, 0, 0, 1)) || !other.IP.Equal(net.IPv6loopback) || other.Port != address.Port {
		t.Fatalf("iPhone listeners bound to %s and %s", address, other)
	}
	port = uint16(address.Port)
	second, err := listenIPhone(&port, nil)
	if err == nil {
		second[0].Close()
		t.Fatal("a second iPhone listener bound to the same port")
	}
	if !strings.Contains(err.Error(), address.String()) {
		t.Fatalf("the bind error did not name %s: %v", address, err)
	}
}

func TestIsTailscale(t *testing.T) {
	for address, want := range map[string]bool{
		"100.110.111.81":            true,
		"100.64.0.1":                true,
		"100.128.0.1":               false,
		"192.168.1.10":              false,
		"127.0.0.1":                 false,
		"fd7a:115c:a1e0::a501:6f95": true,
		"fd7a:115c:a1e1::1":         false,
		"fe80::1":                   false,
	} {
		if got := isTailscale(net.ParseIP(address)); got != want {
			t.Errorf("isTailscale(%s) = %v, want %v", address, got, want)
		}
	}
}

// A ".." after a symlink names the symlink target's parent, which is where
// ox and ox-mcp find the socket when they dial the path.
func TestSocketPathResolvesLinksBeforeDotDot(t *testing.T) {
	// t.TempDir is too long for a socket path on macOS.
	dir, err := os.MkdirTemp("", "oxd")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	if dir, err = filepath.EvalSymlinks(dir); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(dir, "other", "inner"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join("other", "inner"), filepath.Join(dir, "link")); err != nil {
		t.Fatal(err)
	}
	t.Chdir(dir)
	for _, c := range []struct{ given, want string }{
		{filepath.Join(dir, "link") + "/../a.sock", "other/a.sock"},
		{"link/../b.sock", "other/b.sock"},
		{"link/../sub/c.sock", "other/sub/c.sock"},
	} {
		socket, err := absolute(c.given)
		if err != nil {
			t.Fatal(err)
		}
		l, err := listen(socket)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := os.Stat(filepath.Join(dir, c.want)); err != nil {
			t.Errorf("%s did not bind %s: %v", c.given, c.want, err)
		}
		if _, err := os.Stat(filepath.Join(dir, filepath.Base(c.want))); err == nil {
			t.Errorf("%s bound the socket in the directory that removes the link", c.given)
		}
		l.Close()
	}
	if _, err := os.Stat(filepath.Join(dir, "sub")); err == nil {
		t.Error("listen created the directory that removes the link")
	}
}

func TestListenReplacesOnlyAStaleSocket(t *testing.T) {
	// t.TempDir is too long for a socket path on macOS.
	dir, err := os.MkdirTemp("", "oxd")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	stale := filepath.Join(dir, "stale.sock")
	staleSocket(t, stale)
	if l, err := listen(stale); err != nil {
		t.Fatalf("a stale socket was not replaced: %v", err)
	} else {
		l.Close()
	}

	file := filepath.Join(dir, "file")
	if err := os.WriteFile(file, []byte("kept"), 0o600); err != nil {
		t.Fatal(err)
	}
	if l, err := listen(file); err == nil {
		l.Close()
		t.Error("listen took the path of a regular file")
	}
	if data, err := os.ReadFile(file); err != nil || string(data) != "kept" {
		t.Fatalf("listen changed the regular file at its path: %q, %v", data, err)
	}
}

// staleSocket leaves a socket file at path that refuses connections, as an
// oxd that exited without closing its listener does.
func staleSocket(t *testing.T, path string) {
	t.Helper()
	l, err := net.ListenUnix("unix", &net.UnixAddr{Name: path, Net: "unix"})
	if err != nil {
		t.Fatal(err)
	}
	l.SetUnlinkOnClose(false)
	l.Close()
}

// A starter that finds a stale socket while another starter replaces it waits
// for the other, and then refuses the live socket it left.
func TestListenWaitsForAnotherStarter(t *testing.T) {
	// t.TempDir is too long for a socket path on macOS.
	dir, err := os.MkdirTemp("", "oxd")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	path := filepath.Join(dir, "oxd.sock")
	staleSocket(t, path)

	other, err := os.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer other.Close()
	if err := syscall.Flock(int(other.Fd()), syscall.LOCK_EX); err != nil {
		t.Fatal(err)
	}
	type result struct {
		l   net.Listener
		err error
	}
	done := make(chan result, 1)
	go func() {
		l, err := listen(path)
		done <- result{l, err}
	}()
	select {
	case r := <-done:
		if r.l != nil {
			r.l.Close()
		}
		t.Fatalf("listen did not wait for the starter holding the lock: %v", r.err)
	case <-time.After(200 * time.Millisecond):
	}

	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	live, err := net.Listen("unix", path)
	if err != nil {
		t.Fatal(err)
	}
	defer live.Close()
	if err := syscall.Flock(int(other.Fd()), syscall.LOCK_UN); err != nil {
		t.Fatal(err)
	}
	r := <-done
	if r.l != nil {
		r.l.Close()
	}
	if r.err == nil || !strings.Contains(r.err.Error(), "another oxd is serving") {
		t.Fatalf("listen after the other starter = %v, want it to refuse the live socket", r.err)
	}
}

// modelList is Claude's answer to initialize: the built-in models, by
// alias, Haiku 4.5, which takes no effort, and Opus 4.6, which takes no xhigh.
const modelList = `{"type":"control_response","response":{"subtype":"success","request_id":"initialize","response":{"models":[` +
	`{"value":"opus","resolvedModel":"claude-opus-5-5","supportsEffort":true,"supportedEffortLevels":["low","medium","high","xhigh","max"]},` +
	`{"value":"sonnet","resolvedModel":"claude-sonnet-5-5","supportsEffort":true,"supportedEffortLevels":["low","medium","high","xhigh","max"]},` +
	`{"value":"haiku","resolvedModel":"claude-haiku-5-5","supportsEffort":true,"supportedEffortLevels":["low","medium","high","xhigh","max"]},` +
	`{"value":"claude-haiku-4-5-20251001","resolvedModel":"claude-haiku-4-5-20251001"},` +
	`{"value":"claude-opus-4-6","resolvedModel":"claude-opus-4-6","supportsEffort":true,"supportedEffortLevels":["low","medium","high","max"]}]}}}`

// listsModels is the start of a stand-in Claude's script that answers model
// discovery, which runs Claude without --model, with modelList.
const listsModels = `case "$*" in
  *--model=*) ;;
  *) echo '` + modelList + `'; exit;;
esac
`

// claudeListsModels puts a stand-in Claude on PATH that answers model
// discovery with modelList.
func claudeListsModels(t *testing.T) {
	t.Helper()
	bin := t.TempDir()
	if err := os.WriteFile(filepath.Join(bin, "claude"), []byte("#!/bin/sh\n"+listsModels), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
}

func TestConfigOffersOnlyWhatHarnessesTake(t *testing.T) {
	claudeListsModels(t)
	builtIn, err := config.Load(filepath.Join(t.TempDir(), "none.json"))
	if err != nil {
		t.Fatal(err)
	}
	refuseEfforts := func(_ string, efforts []string) error {
		if len(efforts) > 0 {
			return errors.New("refused")
		}
		return nil
	}
	harnesses := map[string]agent.Harness{
		"claude":   claude.Harness("claude", false, "", autocheck.Decider{}),
		"ur":       ur.Harness("ur", "", "", t.TempDir(), nil, openrouter.NewMemory("").Get),
		"pi":       pi.Harness(filepath.Join(t.TempDir(), "no-pi"), "", nil, autocheck.Decider{}),
		"picky":    {Start: fake.Start, CheckEfforts: refuseEfforts},
		"optional": {Start: fake.Start, CheckEfforts: refuseEfforts, Optional: true},
		"plain":    {Start: fake.Start},
	}
	// Without a pi to run, oxd serves the built-in configuration without Pi.
	if err := checkConfig(builtIn, harnesses); err != nil {
		t.Fatalf("the built-in configuration was refused: %v", err)
	}
	if _, ok := builtIn.Harnesses["pi"]; ok {
		t.Error("oxd offered Pi without a pi to run")
	}
	// An optional harness is served without the models it refuses, and left
	// out when it refuses every one.
	optional := &config.Config{
		Harnesses: map[string]config.Harness{
			"plain":    {Models: []config.Model{{ID: "m"}}},
			"optional": {Models: []config.Model{{ID: "refused", Efforts: []config.Option{{ID: "low"}}}, {ID: "taken"}}},
		},
		Defaults: config.Defaults{Harness: "plain", Model: "m", PermissionMode: "manual"},
		Titling:  config.Titling{Harness: "plain", Model: "m"},
	}
	if err := checkConfig(optional, harnesses); err != nil {
		t.Fatalf("an optional harness's refused model refused the configuration: %v", err)
	}
	if models := optional.Harnesses["optional"].Models; len(models) != 1 || models[0].ID != "taken" {
		t.Errorf("oxd served the optional harness's models %+v", models)
	}
	optional.Harnesses["optional"] = config.Harness{Models: []config.Model{{ID: "refused", Efforts: []config.Option{{ID: "low"}}}}}
	if err := checkConfig(optional, harnesses); err != nil {
		t.Fatal(err)
	}
	if _, ok := optional.Harnesses["optional"]; ok {
		t.Error("oxd served an optional harness that refused every model")
	}
	plain := &config.Config{Harnesses: map[string]config.Harness{"plain": {
		Models: []config.Model{{ID: "m", Efforts: []config.Option{{ID: "any"}}}},
	}}}
	if err := checkConfig(plain, harnesses); err != nil {
		t.Fatalf("a harness without checks was refused: %v", err)
	}
	offeredClaude := func(models ...config.Model) *config.Config {
		return &config.Config{Harnesses: map[string]config.Harness{"claude": {Models: models, Command: "claude"}}}
	}
	for name, c := range map[string]struct {
		cfg  *config.Config
		want string
	}{
		"an effort level for a Claude model that takes none": {offeredClaude(
			config.Model{ID: "claude-haiku-4-5-20251001", Efforts: []config.Option{{ID: "low"}}},
		), ""},
		"an effort level Claude does not list for its model": {offeredClaude(
			config.Model{ID: "claude-opus-4-6", Efforts: []config.Option{{ID: "xhigh"}}},
		), ""},
		"a Claude model Claude does not list": {offeredClaude(config.Model{ID: "claude-haiku-9"}), ""},
		"an Ur effort level Ur does not take": {&config.Config{Harnesses: map[string]config.Harness{"ur": {
			Models: []config.Model{{ID: "m", Efforts: []config.Option{{ID: "extreme"}}}},
		}}}, ""},
		"an effort level a harness's own check refuses": {&config.Config{Harnesses: map[string]config.Harness{"picky": {
			Models: []config.Model{{ID: "m", Efforts: []config.Option{{ID: "low"}}}},
		}}}, ""},
		"a harness oxd does not have": {&config.Config{Harnesses: map[string]config.Harness{"nope": {
			Models: []config.Model{{ID: "m"}},
		}}}, ""},
		"a provider order on a Claude model": {offeredClaude(
			config.Model{ID: "claude-haiku-5-5", Providers: []string{"anthropic"}},
		), ""},
		"a provider order on a Pi model": {&config.Config{Harnesses: map[string]config.Harness{"pi": {
			Models: []config.Model{{ID: "openrouter/m", Providers: []string{"p"}}}, Command: "pi",
		}}}, `model "openrouter/m": harness "pi" takes no providers`},
		"defaults naming a model an optional harness refuses": {&config.Config{
			Harnesses: map[string]config.Harness{"optional": {Models: []config.Model{
				{ID: "refused", Efforts: []config.Option{{ID: "low"}}}, {ID: "taken"},
			}}},
			Defaults: config.Defaults{Harness: "optional", Model: "refused", Effort: "low", PermissionMode: "manual"},
		}, `defaults: model "refused" is not configured`},
	} {
		err := checkConfig(c.cfg, harnesses)
		if err == nil || c.want != "" && err.Error() != c.want {
			t.Errorf("%s: got %v, want an error %q", name, err, c.want)
		}
	}
}

// Claude runs as the configured command, loads oxd's plugin, and streams its
// thinking summaries when the configuration turns them on.
func TestConfiguredSettingsReachClaude(t *testing.T) {
	command, argv := filepath.Join(t.TempDir(), "my-claude"), filepath.Join(t.TempDir(), "argv")
	stand := "#!/bin/sh\n" + listsModels + "for a in \"$@\"; do printf '%s\\n' \"$a\"; done > " + argv + ".tmp && /bin/mv " + argv + ".tmp " + argv + "\n"
	if err := os.WriteFile(command, []byte(stand), 0o755); err != nil {
		t.Fatal(err)
	}
	// Only the configured command can run Claude.
	t.Setenv("PATH", t.TempDir())
	cfg := &config.Config{Harnesses: map[string]config.Harness{"claude": {Command: command, ThinkingSummaries: true}}}
	plugin := t.TempDir()
	a, err := newHarnesses(cfg, "ur", "", t.TempDir(), plugin, "", openrouter.NewMemory(""))["claude"].Start(agent.Options{
		Workspace: t.TempDir(), Settings: agent.Settings{Model: "claude-haiku-5-5", PermissionMode: "manual"},
	})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { a.Stop(); <-a.Reaped() }()
	var data []byte
	for deadline := time.Now().Add(10 * time.Second); ; time.Sleep(10 * time.Millisecond) {
		if data, err = os.ReadFile(argv); err == nil {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("Claude did not start: %v", err)
		}
	}
	args := strings.Split(string(data), "\n")
	if !slices.Contains(args, "--thinking-display=summarized") {
		t.Errorf("Claude started without thinking summaries: %q", data)
	}
	if !slices.Contains(args, "--plugin-dir="+plugin) {
		t.Errorf("Claude started without oxd's plugin: %q", data)
	}
}

// TestMain runs oxd itself when a test starts this binary as oxd.
func TestMain(m *testing.M) {
	if os.Getenv("OXD_TEST_MAIN") == "1" {
		main()
		return
	}
	os.Exit(m.Run())
}

// Without ox-mcp beside it, every Claude would run with its ox server
// failed, so oxd refuses to start.
func TestRefusesToStartWithoutForwarder(t *testing.T) {
	// t.TempDir is too long for a socket path on macOS.
	dir, err := os.MkdirTemp("", "oxd")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	socket := filepath.Join(dir, "oxd.sock")
	// The refusal comes before the database opens; an oxd still running at
	// the deadline started without ox-mcp, and is killed.
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	// Go's build directory holds the test binary and no ox-mcp.
	oxd := exec.CommandContext(ctx, os.Args[0], "-socket="+socket, "-db="+filepath.Join(dir, "ox.db"), "-config="+filepath.Join(dir, "none.json"))
	oxd.Env = append(os.Environ(), "OXD_TEST_MAIN=1")
	out, err := oxd.CombinedOutput()
	if ctx.Err() != nil {
		t.Fatalf("oxd started without ox-mcp:\n%s", out)
	}
	if err == nil || !strings.Contains(string(out), "ox-mcp") {
		t.Fatalf("oxd without ox-mcp: %v\n%s", err, out)
	}
	if _, err := os.Stat(socket); !errors.Is(err, fs.ErrNotExist) {
		t.Errorf("oxd without ox-mcp left its socket: %v", err)
	}
}

// Without ur beside it, no Ur session could start, so oxd refuses to start.
func TestRefusesToStartWithoutUr(t *testing.T) {
	// t.TempDir is too long for a socket path on macOS.
	dir, err := os.MkdirTemp("", "oxd")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	self, err := os.ReadFile(os.Args[0])
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"oxd", "ox-mcp"} {
		if err := os.WriteFile(filepath.Join(dir, name), self, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	socket := filepath.Join(dir, "oxd.sock")
	// The refusal comes before the database opens; an oxd still running at
	// the deadline started without ur, and is killed.
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	oxd := exec.CommandContext(ctx, filepath.Join(dir, "oxd"), "-socket="+socket, "-db="+filepath.Join(dir, "ox.db"), "-config="+filepath.Join(dir, "none.json"))
	oxd.Env = append(os.Environ(), "OXD_TEST_MAIN=1")
	out, err := oxd.CombinedOutput()
	if ctx.Err() != nil {
		t.Fatalf("oxd started without ur:\n%s", out)
	}
	if err == nil || !strings.Contains(string(out), "ur not found beside oxd") {
		t.Fatalf("oxd without ur: %v\n%s", err, out)
	}
	if _, err := os.Stat(socket); !errors.Is(err, fs.ErrNotExist) {
		t.Errorf("oxd without ur left its socket: %v", err)
	}
}

// Without Claude, oxd cannot read which models and effort levels Claude takes,
// so it refuses to start when the configuration offers Claude.
func TestRefusesToStartWithoutClaude(t *testing.T) {
	// t.TempDir is too long for a socket path on macOS.
	dir, err := os.MkdirTemp("", "oxd")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	self, err := os.ReadFile(os.Args[0])
	if err != nil {
		t.Fatal(err)
	}
	for name, data := range map[string][]byte{"oxd": self, "ox-mcp": self, "ur": nil} {
		if err := os.WriteFile(filepath.Join(dir, name), data, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	socket := filepath.Join(dir, "oxd.sock")
	// The refusal comes before the database opens; an oxd still running at
	// the deadline started without Claude, and is killed.
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	oxd := exec.CommandContext(ctx, filepath.Join(dir, "oxd"), "-socket="+socket, "-db="+filepath.Join(dir, "ox.db"), "-config="+filepath.Join(dir, "none.json"), "-plugin="+filepath.Join(dir, "plugin"), "-pi="+filepath.Join(dir, "pi", "ox.js"))
	oxd.Env = append(os.Environ(), "OXD_TEST_MAIN=1", "PATH="+t.TempDir())
	out, err := oxd.CombinedOutput()
	if ctx.Err() != nil {
		t.Fatalf("oxd started without Claude:\n%s", out)
	}
	if err == nil || !strings.Contains(string(out), "read Claude's models") {
		t.Fatalf("oxd without Claude: %v\n%s", err, out)
	}
	if _, err := os.Stat(socket); !errors.Is(err, fs.ErrNotExist) {
		t.Errorf("oxd without Claude left its socket: %v", err)
	}
}

// The socket and the database each exclude a second daemon while oxd is
// serving or still stopping. A second signal kills both running and
// initializing children.
func TestDaemonOwnsSocketAndDatabaseUntilShutdown(t *testing.T) {
	// t.TempDir is too long for a socket path on macOS.
	dir, err := os.MkdirTemp("", "oxd")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	bin := filepath.Join(dir, "bin")
	if err := os.Mkdir(bin, 0o700); err != nil {
		t.Fatal(err)
	}
	standIn := "#!/bin/sh\n" + listsModels + `trap '' TERM
case "$*" in
  *--effort=high*) echo $$ > initializing; exec sleep 60;;
esac
echo $$ > running
read line
printf '%s\n' '{"type":"control_response","response":{"subtype":"success","request_id":"initialize"}}'
read line
uuid=${line##*'"uuid":"'}; uuid=${uuid%%'"'*}
printf '{"type":"command_lifecycle","state":"started","command_uuid":"%s"}\n' "$uuid"
exec sleep 60
`
	if err := os.WriteFile(filepath.Join(bin, "claude"), []byte(standIn), 0o755); err != nil {
		t.Fatal(err)
	}
	// The stand-in Claude never starts the forwarder, and no session runs Ur;
	// oxd only needs them there. The stand-in gh keeps oxd's startup fetch
	// from running the user's own, and the stand-in pi, which cannot run,
	// keeps Pi out of the configuration oxd serves.
	for _, name := range []string{"ox-mcp", "ur", "gh", "pi"} {
		if err := os.WriteFile(filepath.Join(bin, name), nil, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	self, err := os.ReadFile(os.Args[0])
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(bin, "oxd"), self, 0o755); err != nil {
		t.Fatal(err)
	}
	socket, database := filepath.Join(dir, "oxd.sock"), filepath.Join(dir, "ox.db")
	// Every file oxd keeps is placed by a flag, as make dev places them in a
	// linked worktree.
	command := func(ctx context.Context, socket string) *exec.Cmd {
		cmd := exec.CommandContext(ctx, filepath.Join(bin, "oxd"), "-socket="+socket, "-db="+database, "-config="+filepath.Join(dir, "none.json"), "-ur="+filepath.Join(dir, "ur"), "-plugin="+filepath.Join(dir, "plugin"), "-pi="+filepath.Join(dir, "pi", "ox.js"))
		cmd.Env = append(os.Environ(), "OXD_TEST_MAIN=1", "PATH="+bin+string(os.PathListSeparator)+os.Getenv("PATH"))
		return cmd
	}
	oxd := command(t.Context(), socket)
	if err := oxd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { oxd.Process.Kill() })
	exited := make(chan struct{})
	go func() { oxd.Wait(); close(exited) }()

	var conn net.Conn
	for deadline := time.Now().Add(10 * time.Second); conn == nil; {
		if conn, err = net.Dial("unix", socket); err != nil {
			if time.Now().After(deadline) {
				t.Fatalf("oxd did not start: %v", err)
			}
			time.Sleep(50 * time.Millisecond)
		}
	}
	defer conn.Close()
	conn.SetDeadline(time.Now().Add(25 * time.Second))
	lines := bufio.NewScanner(conn)
	send := func(id int, method string, params map[string]string) {
		t.Helper()
		request, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": id, "method": method, "params": params})
		if _, err := fmt.Fprintf(conn, "%s\n", request); err != nil {
			t.Fatal(err)
		}
	}
	call := func(id int, method string, params map[string]string) map[string]string {
		t.Helper()
		send(id, method, params)
		for lines.Scan() {
			var r struct {
				ID     *int              `json:"id"`
				Result map[string]string `json:"result"`
				Error  *struct{ Message string }
			}
			if json.Unmarshal(lines.Bytes(), &r) != nil || r.ID == nil || *r.ID != id {
				continue
			}
			if r.Error != nil {
				t.Fatalf("%s: %s", method, r.Error.Message)
			}
			return r.Result
		}
		t.Fatalf("%s: %v", method, lines.Err())
		return nil
	}
	workspace := call(1, "workspace/create", map[string]string{"path": dir})["workspace_id"]
	session := call(2, "session/create", map[string]string{
		"workspace_id": workspace, "harness": "claude", "model": "claude-haiku-5-5", "effort": "low", "permission_mode": "manual", "text": "hello",
	})["session_id"]
	for lines.Scan() {
		if strings.Contains(lines.Text(), `"type":"prompt"`) {
			break
		}
	}
	if err := lines.Err(); err != nil {
		t.Fatal(err)
	}
	call(4, "session/create", map[string]string{
		"workspace_id": workspace, "harness": "claude", "model": "claude-haiku-5-5", "effort": "high", "permission_mode": "manual", "text": "hello",
	})
	pid := func(name string) int {
		for deadline := time.Now().Add(5 * time.Second); time.Now().Before(deadline); {
			data, _ := os.ReadFile(filepath.Join(dir, name))
			if p, err := strconv.Atoi(strings.TrimSpace(string(data))); err == nil && p > 0 {
				t.Cleanup(func() { syscall.Kill(p, syscall.SIGKILL) })
				return p
			}
			time.Sleep(10 * time.Millisecond)
		}
		t.Fatalf("Claude's %s process did not start", name)
		return 0
	}
	pids := []int{pid("running"), pid("initializing")}
	refusesSecond := func() {
		t.Helper()
		// A daemon on another socket in the same directory is refused by the
		// database before it loads anything; one still running at the
		// deadline was not refused, and is killed.
		for socket, refusal := range map[string]string{
			socket:                         "another oxd is serving",
			filepath.Join(dir, "two.sock"): "another oxd is using",
		} {
			ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
			out, err := command(ctx, socket).CombinedOutput()
			cancel()
			if err == nil || !strings.Contains(string(out), refusal) {
				t.Fatalf("a second daemon on %s was not refused: %v, %s", socket, err, out)
			}
		}
	}
	refusesSecond()

	// The first stop ends the sessions at once and waits for Claude.
	oxd.Process.Signal(syscall.SIGINT)
	select {
	case <-exited:
		t.Fatal("shutdown finished without waiting for Claude")
	case <-time.After(time.Second):
	}
	refusesSecond()
	oxd.Process.Signal(syscall.SIGINT)
	select {
	case <-exited:
	case <-time.After(3 * time.Second):
		t.Fatal("a second interrupt did not stop oxd")
	}
	for _, p := range pids {
		for deadline := time.Now().Add(3 * time.Second); !errors.Is(syscall.Kill(p, 0), syscall.ESRCH); {
			if time.Now().After(deadline) {
				t.Fatalf("Claude PID %d survived a second interrupt", p)
			}
			time.Sleep(10 * time.Millisecond)
		}
	}

	st, err := store.Open(database)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	events, err := st.Events(session)
	var got []string
	for _, e := range events {
		var u struct{ Type string }
		json.Unmarshal(e.Data, &u)
		got = append(got, u.Type)
	}
	if err != nil || !slices.Equal(got, []string{"prompt", "exited", "parked"}) {
		t.Fatalf("the stopped session's history is %q: %v", got, err)
	}
}

// oxd unsets OPENROUTER_API_KEY whichever source it uses, so no process it
// starts inherits the key; with -openrouter-key-env it keeps the variable's
// value in memory.
func TestOpenRouterKeyLeavesNoVariable(t *testing.T) {
	t.Setenv("OPENROUTER_API_KEY", "env-key")
	key := openRouterKey(true)
	if _, set := os.LookupEnv("OPENROUTER_API_KEY"); set {
		t.Error("-openrouter-key-env left OPENROUTER_API_KEY set")
	}
	if got, err := key.Get(); err != nil || got != "env-key" {
		t.Errorf("Get = %q, %v, not env-key", got, err)
	}
	t.Setenv("OPENROUTER_API_KEY", "env-key")
	if _, ok := openRouterKey(false).(openrouter.Keychain); !ok {
		t.Error("without -openrouter-key-env the key is not the Keychain's")
	}
	if _, set := os.LookupEnv("OPENROUTER_API_KEY"); set {
		t.Error("the Keychain source left OPENROUTER_API_KEY set")
	}
}
