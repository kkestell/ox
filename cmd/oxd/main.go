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
	"strconv"
	"strings"
	"syscall"

	"github.com/kkestell/ox/internal/agent"
	"github.com/kkestell/ox/internal/children"
	"github.com/kkestell/ox/internal/claude"
	"github.com/kkestell/ox/internal/config"
	"github.com/kkestell/ox/internal/openrouter"
	"github.com/kkestell/ox/internal/pairing"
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
	pairingPath := flag.String("pairing", "", "override the pairing in the user state directory")
	menuBar := flag.Bool("menu-bar", false, "show a menu bar item with Show Ox and Quit; make install passes it")
	keyFromEnv := flag.Bool("openrouter-key-env", false, "keep the OpenRouter API key from OPENROUTER_API_KEY in memory instead of the Keychain; make run-dev passes it")
	urEndpoint := flag.String("ur-endpoint", "", "override the chat completions endpoint Ur posts to, OpenRouter's; the Mac UI tests pass a stand-in")
	var initialWorkspaces []string
	flag.Func("initial-workspace", "workspace to register when the database has no workspaces; repeatable, make run-dev passes it", func(path string) error {
		initialWorkspaces = append(initialWorkspaces, path)
		return nil
	})
	flag.Parse()
	key := openRouterKey(*keyFromEnv)
	// Reading the key now raises any Keychain prompt as Ox starts, not at the
	// first request that needs the key.
	go func() {
		if _, err := key.Get(); err != nil && !errors.Is(err, openrouter.ErrNoKey) {
			log.Printf("read the openrouter api key: %v", err)
		}
	}()
	defaultPath(socketPath, paths.Socket)
	defaultPath(dbPath, paths.Database)
	defaultPath(configPath, paths.Config)
	defaultPath(urDir, paths.Ur)
	defaultPath(worktreesDir, paths.Worktrees)
	defaultPath(pluginDir, paths.Plugin)
	defaultPath(piPath, paths.Pi)
	defaultPath(pairingPath, paths.Pairing)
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
	harnesses := newHarnesses(cfg, urPath, *urEndpoint, *urDir, plugin, extension, skills, key)
	if err := checkConfig(cfg, harnesses); err != nil {
		log.Fatalf("%s: %v", *configPath, err)
	}

	// Bind before showing the menu bar item, so only an oxd that owns its
	// listening addresses shows one.
	listener, err := listen(socket)
	if err != nil {
		log.Fatal(err)
	}
	remote, err := listenRemote(cfg.RemotePort, *pairingPath)
	if err != nil {
		listener.Close()
		log.Fatal(err)
	}
	serve := func() error {
		return run(listener, remote, *dbPath, cfg, harnesses, server.MCP{Forwarder: forwarder, Socket: socket}, worktrees, skills, key, initialWorkspaces)
	}
	if *menuBar {
		err = runInMenuBar(serve, cfg.WebAddress)
	} else {
		err = serve()
	}
	if err != nil {
		log.Fatal(err)
	}
}

// remoteListener is the remote port and the pairing clients connect to it
// with.
type remoteListener struct {
	net.Listener
	pairing *pairing.File
}

// listenRemote binds port on every interface, so a client reaches it over
// any network the Mac is on, and opens the pairing at path. Without a port it
// returns nil.
func listenRemote(port *uint16, path string) (*remoteListener, error) {
	if port == nil {
		return nil, nil
	}
	file, err := pairing.Open(path)
	if err != nil {
		return nil, fmt.Errorf("open the pairing: %w", err)
	}
	listener, err := net.Listen("tcp", net.JoinHostPort("", strconv.Itoa(int(*port))))
	if err != nil {
		return nil, err
	}
	return &remoteListener{listener, file}, nil
}

// run holds the listeners, remote's when it is not nil, until every session
// has stopped and every child process has exited. The database lock protects
// the history repair that loading the server does.
func run(listener net.Listener, remote *remoteListener, dbPath string, cfg *config.Config, harnesses map[string]agent.Harness, mcp server.MCP, worktrees, skills string, key openrouter.Key, initialWorkspaces []string) error {
	defer listener.Close()
	var paired *pairing.File
	if remote != nil {
		defer remote.Close()
		paired = remote.pairing
	}
	st, err := store.Open(dbPath)
	if err != nil {
		return fmt.Errorf("open database: %w", err)
	}
	defer st.Close()
	s, err := server.New(st, cfg, harnesses, mcp, worktrees, skills, paired, key)
	if err != nil {
		return fmt.Errorf("load database: %w", err)
	}
	if err := s.SeedWorkspaces(initialWorkspaces); err != nil {
		return fmt.Errorf("seed workspaces: %w", err)
	}

	signals := make(chan os.Signal, 2)
	signal.Notify(signals, os.Interrupt, syscall.SIGTERM)
	defer signal.Stop(signals)
	serving := make(chan error, 2)
	go func() { serving <- s.Serve(listener) }()
	if remote != nil {
		go func() { serving <- s.ServeRemote(remote) }()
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
func newHarnesses(cfg *config.Config, urPath, urEndpoint, urDir, plugin, extension, skills string, key openrouter.Key) map[string]agent.Harness {
	c, p := cfg.Harnesses["claude"], cfg.Harnesses["pi"]
	models := make([]string, len(p.Models))
	for i, m := range p.Models {
		models[i] = m.ID
	}
	return map[string]agent.Harness{
		"claude": claude.Harness(c.Command, c.ThinkingSummaries, plugin),
		"ur":     ur.Harness(urPath, urEndpoint, urDir, cfg.Harnesses["ur"].Providers(), key.Get),
		"pi":     pi.Harness(p.Command, extension, skills, models),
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
// ".." so the filesystem resolves symlinks before it, as it does when ox and
// ox-mcp dial the path.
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
