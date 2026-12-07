package main

import (
	"errors"
	"flag"
	"fmt"
	"io/fs"
	"log"
	"net"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"

	"github.com/kkestell/ox/internal/agent"
	"github.com/kkestell/ox/internal/autocheck"
	"github.com/kkestell/ox/internal/children"
	"github.com/kkestell/ox/internal/claude"
	"github.com/kkestell/ox/internal/config"
	"github.com/kkestell/ox/internal/fake"
	"github.com/kkestell/ox/internal/openrouter"
	"github.com/kkestell/ox/internal/paths"
	"github.com/kkestell/ox/internal/pi"
	"github.com/kkestell/ox/internal/server"
	"github.com/kkestell/ox/internal/store"
	"github.com/kkestell/ox/internal/ur"
)

func main() {
	socketPath := flag.String("socket", "", "override the socket in the user runtime directory")
	dbPath := flag.String("db", "", "override the database in the user state directory")
	configPath := flag.String("config", "", "override the configuration in the user config directory")
	urDir := flag.String("ur", "", "override Ur's directory in the user state directory")
	worktreesDir := flag.String("worktrees", "", "override the session worktree directory in the user data directory")
	pluginDir := flag.String("plugin", "", "override the directory of Claude's ox plugin in the user data directory")
	piPath := flag.String("pi", "", "override Pi's ox extension in the user data directory")
	menuBar := flag.Bool("menu-bar", false, "show a menu bar item with Quit; Ox.app passes it")
	keyFromEnv := flag.Bool("openrouter-key-env", false, "keep the OpenRouter API key from OPENROUTER_API_KEY in memory instead of the Keychain; make run-dev passes it")
	urEndpoint := flag.String("ur-endpoint", "", "override the chat completions endpoint Ur posts to, OpenRouter's; the Mac UI tests pass a stand-in")
	fakeHarness := flag.Bool("fake", false, "add the in-process fake harness as fake; the UI tests pass it")
	flag.Parse()
	key := openRouterKey(*keyFromEnv)
	defaultPath(socketPath, paths.Socket)
	defaultPath(dbPath, paths.Database)
	defaultPath(configPath, paths.Config)
	defaultPath(urDir, paths.Ur)
	defaultPath(worktreesDir, paths.Worktrees)
	defaultPath(pluginDir, paths.Plugin)
	defaultPath(piPath, paths.Pi)
	// The forwarder runs in a session's workspace, so it needs an absolute
	// socket path.
	socket, err := absolute(*socketPath)
	if err != nil {
		log.Fatal(err)
	}
	// Git resolves a relative worktree path against the workspace.
	worktrees, err := absolute(*worktreesDir)
	if err != nil {
		log.Fatal(err)
	}
	cfg, err := config.Load(*configPath)
	if err != nil {
		log.Fatal(err)
	}
	// Without ox-mcp, every harness would run with its ox server failed.
	forwarder, err := findBeside("ox-mcp")
	if err != nil {
		log.Fatalf("ox-mcp not found beside oxd: %v", err)
	}
	urPath, err := findBeside("ur")
	if err != nil {
		log.Fatalf("ur not found beside oxd: %v", err)
	}
	// Claude runs in a session's workspace, so it needs an absolute plugin
	// directory.
	plugin, err := absolute(*pluginDir)
	if err != nil {
		log.Fatal(err)
	}
	skills, err := paths.Skills()
	if err != nil {
		log.Fatal(err)
	}
	if err := claude.WritePlugin(plugin, skills); err != nil {
		log.Fatalf("write Claude's ox plugin: %v", err)
	}
	// Pi runs in a session's workspace, so it needs an absolute extension
	// path.
	extension, err := absolute(*piPath)
	if err != nil {
		log.Fatal(err)
	}
	if _, ok := cfg.Harnesses["pi"]; ok {
		if err := pi.WriteExtension(extension); err != nil {
			log.Fatalf("write Pi's ox extension: %v", err)
		}
	}
	harnesses := newHarnesses(cfg, urPath, *urEndpoint, *urDir, plugin, extension, key)
	if *fakeHarness {
		harnesses["fake"] = agent.Harness{Start: fake.Start, Ask: fake.Ask}
	}
	if err := checkConfig(cfg, harnesses); err != nil {
		log.Fatalf("%s: %v", *configPath, err)
	}

	// Bind before showing the menu bar item, so only an oxd that owns its
	// listening addresses shows one.
	listener, err := listen(socket)
	if err != nil {
		log.Fatal(err)
	}
	tailscale := tailscaleAddresses()
	iphone, err := listenIPhone(cfg.IPhonePort, tailscale)
	if err != nil {
		listener.Close()
		log.Fatal(err)
	}
	if cfg.IPhonePort != nil && len(iphone) == 1 {
		log.Printf("no Tailscale address on this Mac: the iPhone port listens on loopback only")
	}
	serve := func() error {
		return run(listener, iphone, *dbPath, cfg, harnesses, server.MCP{Forwarder: forwarder, Socket: socket}, worktrees, skills, tailscale, key)
	}
	if *menuBar {
		err = runInMenuBar(serve)
	} else {
		err = serve()
	}
	if err != nil {
		log.Fatal(err)
	}
}

// listenIPhone binds port on loopback, for clients on this Mac, and on each of
// the Mac's Tailscale addresses, which only devices on the user's tailnet
// reach. Port 0 binds one system-chosen port on every address.
func listenIPhone(port *uint16, tailscale []net.IP) ([]net.Listener, error) {
	if port == nil {
		return nil, nil
	}
	number := int(*port)
	var listeners []net.Listener
	for _, ip := range append([]net.IP{net.IPv4(127, 0, 0, 1)}, tailscale...) {
		listener, err := net.ListenTCP("tcp", &net.TCPAddr{IP: ip, Port: number})
		if err != nil {
			for _, l := range listeners {
				l.Close()
			}
			return nil, err
		}
		number = listener.Addr().(*net.TCPAddr).Port
		listeners = append(listeners, listener)
	}
	return listeners, nil
}

// tailscaleAddresses are this Mac's Tailscale addresses, read from its
// network interfaces when oxd starts.
func tailscaleAddresses() []net.IP {
	addresses, err := net.InterfaceAddrs()
	if err != nil {
		log.Printf("read network addresses: %v", err)
		return nil
	}
	var ips []net.IP
	for _, address := range addresses {
		if prefix, ok := address.(*net.IPNet); ok && isTailscale(prefix.IP) {
			ips = append(ips, prefix.IP)
		}
	}
	return ips
}

// Tailscale assigns each device an IPv4 address in 100.64.0.0/10 and an IPv6
// address in fd7a:115c:a1e0::/48.
var tailscaleRanges = []*net.IPNet{
	{IP: net.IPv4(100, 64, 0, 0), Mask: net.CIDRMask(10, 32)},
	{IP: net.ParseIP("fd7a:115c:a1e0::"), Mask: net.CIDRMask(48, 128)},
}

func isTailscale(ip net.IP) bool {
	for _, r := range tailscaleRanges {
		if r.Contains(ip) {
			return true
		}
	}
	return false
}

// run holds the listeners until every session has stopped and every child
// process has exited. The database lock protects the history repair that
// loading the server does.
func run(listener net.Listener, iphone []net.Listener, dbPath string, cfg *config.Config, harnesses map[string]agent.Harness, mcp server.MCP, worktrees, skills string, tailscale []net.IP, key openrouter.Key) error {
	defer listener.Close()
	for _, l := range iphone {
		defer l.Close()
	}
	st, err := store.Open(dbPath)
	if err != nil {
		return fmt.Errorf("open database: %w", err)
	}
	defer st.Close()
	s, err := server.New(st, cfg, harnesses, mcp, worktrees, skills, tailscale, key)
	if err != nil {
		return fmt.Errorf("load database: %w", err)
	}

	signals := make(chan os.Signal, 2)
	signal.Notify(signals, os.Interrupt, syscall.SIGTERM)
	defer signal.Stop(signals)
	serving := make(chan error, 1+len(iphone))
	go func() { serving <- s.Serve(listener) }()
	for _, l := range iphone {
		go func() { serving <- s.ServeRemote(l) }()
	}
	select {
	case err = <-serving:
	case <-signals:
	}
	stopped := make(chan struct{})
	go func() {
		s.Close()
		children.WaitAll()
		close(stopped)
	}()
	select {
	case <-signals:
		children.KillAll()
		os.Exit(1)
	case <-stopped:
	}
	return err
}

// findBeside returns the executable name beside oxd's own.
func findBeside(name string) (string, error) {
	self, err := os.Executable()
	if err != nil {
		return "", err
	}
	if self, err = filepath.EvalSymlinks(self); err != nil {
		return "", err
	}
	return exec.LookPath(filepath.Join(filepath.Dir(self), name))
}

// openRouterKey is where oxd keeps the OpenRouter API key: in memory, from
// OPENROUTER_API_KEY, when fromEnv, and otherwise in its Keychain item. Either
// way the variable is unset, so no process oxd starts inherits it.
func openRouterKey(fromEnv bool) openrouter.Key {
	env := os.Getenv("OPENROUTER_API_KEY")
	os.Unsetenv("OPENROUTER_API_KEY")
	if fromEnv {
		return openrouter.NewMemory(env)
	}
	return openrouter.Keychain{Service: "com.kkestell.ox", Account: "openrouter", Label: "Ox OpenRouter API key"}
}

// newHarnesses is every harness oxd has, set up as cfg configures them, with
// Claude loading the plugin directory plugin, Pi loading the extension file
// extension, and Ur run from urPath posting to urEndpoint, OpenRouter's when
// empty, and keeping its conversations in urDir, all reading the OpenRouter
// API key from key: Ur for its requests, Claude and Pi for Auto's decision
// model. A Claude or Pi cfg offers has its command, by checkConfig, and one it
// does not offer is never started.
func newHarnesses(cfg *config.Config, urPath, urEndpoint, urDir, plugin, extension string, key openrouter.Key) map[string]agent.Harness {
	c, p := cfg.Harnesses["claude"], cfg.Harnesses["pi"]
	decider := autocheck.Decider{URL: autocheck.DecisionsURL, Key: key.Get}
	models := make([]string, len(p.Models))
	for i, m := range p.Models {
		models[i] = m.ID
	}
	return map[string]agent.Harness{
		"claude": claude.Harness(c.Command, c.ThinkingSummaries, plugin, decider),
		"ur":     ur.Harness(urPath, urEndpoint, "", urDir, cfg.Harnesses["ur"].Providers(), key.Get),
		"pi":     pi.Harness(p.Command, extension, models, decider),
	}
}

// checkConfig refuses a configuration that offers a harness oxd does not
// have, or a setting or choice its harness does not take, or that omits a
// command its harness runs, except that it leaves out, and logs, each model
// an optional harness refuses.
func checkConfig(cfg *config.Config, harnesses map[string]agent.Harness) error {
	withheld := map[string][]string{}
	for name, offered := range cfg.Harnesses {
		harness := harnesses[name]
		if harness.Start == nil {
			return fmt.Errorf("unknown harness %q", name)
		}
		switch {
		case harness.TakesCommand && offered.Command == "":
			return fmt.Errorf("harness %q needs command", name)
		case !harness.TakesCommand && offered.Command != "":
			return fmt.Errorf("harness %q takes no command", name)
		case !harness.TakesThinkingSummaries && offered.ThinkingSummaries:
			return fmt.Errorf("harness %q takes no thinking_summaries", name)
		}
		for _, model := range offered.Models {
			if len(model.Providers) > 0 && !harness.TakesProviders {
				return fmt.Errorf("model %q: harness %q takes no providers", model.ID, name)
			}
			if harness.CheckEfforts == nil {
				continue
			}
			efforts := make([]string, len(model.Efforts))
			for i, effort := range model.Efforts {
				efforts[i] = effort.ID
			}
			if err := harness.CheckEfforts(model.ID, efforts); err != nil {
				if !harness.Optional {
					return fmt.Errorf("model %q: %w", model.ID, err)
				}
				log.Printf("left out %s model %q: %v", name, model.ID, err)
				withheld[name] = append(withheld[name], model.ID)
			}
		}
	}
	for name, models := range withheld {
		if err := cfg.Withhold(name, models); err != nil {
			return err
		}
	}
	return nil
}

// defaultPath sets an empty path flag to its default.
func defaultPath(flag *string, path func() (string, error)) {
	if *flag != "" {
		return
	}
	var err error
	if *flag, err = path(); err != nil {
		log.Fatal(err)
	}
}

// absolute returns path made absolute with the working directory. It keeps
// ".." so the filesystem resolves symlinks before it, as it does when Ox.app
// and ox-mcp dial the path.
func absolute(path string) (string, error) {
	if filepath.IsAbs(path) {
		return path, nil
	}
	wd, err := os.Getwd()
	if err != nil {
		return "", err
	}
	return wd + string(filepath.Separator) + path, nil
}

// listen serves the socket at path. A socket file that refuses connections
// was left by an oxd that exited without closing its listener, as a race
// report or a closed terminal does, and is replaced. Any other file at path
// is left alone: Linux also refuses connections to a regular file.
func listen(path string) (net.Listener, error) {
	// The directory is the path up to its last separator, with any ".." kept
	// so the filesystem resolves symlinks first, as the bind does.
	dir := path[:strings.LastIndexByte(path, filepath.Separator)+1]
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	// Serialize the check and replacement among starters. The directory
	// survives replacement of the socket and needs no lock file cleanup.
	parent, err := os.Open(dir)
	if err != nil {
		return nil, err
	}
	defer parent.Close()
	if err := syscall.Flock(int(parent.Fd()), syscall.LOCK_EX); err != nil {
		return nil, fmt.Errorf("lock socket directory: %w", err)
	}
	listener, err := net.Listen("unix", path)
	if !errors.Is(err, syscall.EADDRINUSE) {
		return listener, err
	}
	if info, statErr := os.Lstat(path); statErr != nil || info.Mode().Type() != fs.ModeSocket {
		return nil, fmt.Errorf("%s exists and is not a socket", path)
	}
	conn, dialErr := net.Dial("unix", path)
	if dialErr == nil {
		conn.Close()
		return nil, fmt.Errorf("another oxd is serving %s", path)
	}
	if !errors.Is(dialErr, syscall.ECONNREFUSED) {
		return nil, dialErr
	}
	if err := os.Remove(path); err != nil {
		return nil, err
	}
	return net.Listen("unix", path)
}
