package server

import (
	"bufio"
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"slices"
	"sync"
	"time"

	"github.com/kkestell/ox/internal/agent"
	"github.com/kkestell/ox/internal/config"
	"github.com/kkestell/ox/internal/jsonrpc"
	"github.com/kkestell/ox/internal/openrouter"
	"github.com/kkestell/ox/internal/pairing"
	"github.com/kkestell/ox/internal/store"
)

type Server struct {
	store      *store.Store
	config     *config.Config
	harnesses  map[string]agent.Harness
	parkAfter  time.Duration
	mcp        MCP
	worktrees  string // the absolute directory new worktrees are made in
	skills     string // the user's skills directory
	openrouter openrouter.Key
	// pairing is what pairs iPhones with oxd, nil without an iPhone port. It
	// is replaced, and a remote connection is checked against it and joins
	// conns, while connsMu is held, so no connection outlives the pairing
	// that admitted it.
	pairing *pairing.File
	// host is the name iPhones on the local network reach this Mac by.
	host func() (string, error)
	// ask is the titling harness's Ask.
	ask func(ctx context.Context, model, effort, instructions, text string) (string, error)

	// mu guards which workspaces and sessions exist, which sessions are
	// archived or pinned, and closed. A change to them is broadcast, and an
	// answer listing them is queued, while it is held, so every connection
	// sees both in one order. Nothing launches a harness or hands an agent
	// input while holding it, and the only post made under it is a new
	// session's first operation, which its just-started goroutine takes.
	mu         sync.Mutex
	workspaces []*workspace
	sessions   map[string]*session
	closed     bool

	connsMu sync.Mutex // guards conns; taken after mu
	conns   map[*conn]struct{}
}

type workspace struct {
	id        string
	path      string
	createdAt time.Time
	sessions  []*session
}

// MCP locates Ox's MCP server for harnesses: the forwarder they run and the
// socket it reaches oxd on.
type MCP struct{ Forwarder, Socket string }

// New loads the server's workspaces and sessions from st, and parks sessions
// after the time cfg sets. skill/list serves the skills in
// skills, iPhones pair with iphone, which is nil when cfg sets no iPhone
// port, and the openrouter/ methods read and change key.
func New(st *store.Store, cfg *config.Config, harnesses map[string]agent.Harness, mcp MCP, worktrees, skills string, iphone *pairing.File, key openrouter.Key) (*Server, error) {
	s, err := open(st, cfg, cfg.ParkAfter(), harnesses, mcp, worktrees, skills, key)
	if err != nil {
		return nil, err
	}
	s.pairing = iphone
	s.host = pairing.Host
	return s, nil
}

// open is New with parkAfter in place of cfg's time.
func open(st *store.Store, cfg *config.Config, parkAfter time.Duration, harnesses map[string]agent.Harness, mcp MCP, worktrees, skills string, key openrouter.Key) (*Server, error) {
	titler := harnesses[cfg.Titling.Harness].Ask
	if titler == nil {
		return nil, fmt.Errorf("titling harness %q cannot title sessions", cfg.Titling.Harness)
	}
	stored, err := st.Workspaces()
	if err != nil {
		return nil, err
	}
	s := &Server{
		store: st, config: cfg, harnesses: harnesses, parkAfter: parkAfter, mcp: mcp, worktrees: worktrees, skills: skills, openrouter: key, ask: titler,
		sessions: make(map[string]*session), conns: make(map[*conn]struct{}),
	}
	for _, w := range stored {
		ws := &workspace{id: w.ID, path: w.Path, createdAt: w.CreatedAt}
		for _, record := range w.Sessions {
			var first store.UserPrompt
			if record.Child == nil {
				for prompt, err := range st.UserPrompts(record.ID) {
					if err != nil {
						return nil, err
					}
					if firstLine(prompt.Text) != "" {
						first = prompt
						break
					}
				}
			}
			sess := s.newSession(record, w.Path, first)
			// A session starts parked, so any earlier process has ended.
			sess.history.recordEnd()
			go sess.run()
			ws.sessions = append(ws.sessions, sess)
			s.sessions[record.ID] = sess
		}
		s.workspaces = append(s.workspaces, ws)
	}
	return s, nil
}

// Serve accepts app and harness connections on the Unix socket.
func (s *Server) Serve(listener net.Listener) error {
	return s.serve(listener, nil)
}

// ServeRemote accepts app connections through the optional iPhone port, each
// over TLS from an iPhone that proves it is paired.
func (s *Server) ServeRemote(listener net.Listener) error {
	return s.serve(listener, s.pairing.TLS())
}

// maxUnproven is how many connections on the iPhone port can be short of
// proving they are paired at once.
const maxUnproven = 16

// serve accepts listener's connections, as iPhones' over TLS when iphone is
// not nil. A connection on the iPhone port beyond maxUnproven is closed at
// once, so strangers hold a bounded share of oxd's files.
func (s *Server) serve(listener net.Listener, iphone *tls.Config) error {
	unproven := make(chan struct{}, maxUnproven)
	for {
		c, err := listener.Accept()
		if errors.Is(err, net.ErrClosed) {
			return nil
		}
		if err != nil {
			return err
		}
		if iphone == nil {
			go s.serveConn(c)
			continue
		}
		select {
		case unproven <- struct{}{}:
			go s.serveIPhone(tls.Server(deadlineWriter{c}, iphone), func() { <-unproven })
		default:
			c.Close()
		}
	}
}

// serveConn serves a client on the Unix socket.
func (s *Server) serveConn(netConn net.Conn) {
	c := newConn(netConn)
	s.connsMu.Lock()
	s.conns[c] = struct{}{}
	s.connsMu.Unlock()
	s.read(c, bufio.NewReader(netConn), true)
}

// serveIPhone serves an iPhone that proves it is paired, and calls decided
// once it has or has not.
func (s *Server) serveIPhone(netConn *tls.Conn, decided func()) {
	reader := bufio.NewReader(netConn)
	c := s.admit(netConn, reader)
	decided()
	if c != nil {
		s.read(c, reader, false)
	}
}

// read handles each request c sends on its own goroutine, so a slow session
// holds up only the requests waiting for it, until c, which is in conns,
// closes. canAttach is whether c's first line may be mcp/attach. An iPhone's
// connection has no iphone/pairing or iphone/unpair.
func (s *Server) read(c *conn, reader *bufio.Reader, canAttach bool) {
	defer func() {
		s.connsMu.Lock()
		delete(s.conns, c)
		s.connsMu.Unlock()
		c.close()
	}()
	reply := func(response *jsonrpc.Response) { c.queue(response) }

	var mcpSession string // set by an mcp/attach first line
	for ; ; canAttach = false {
		line, err := reader.ReadBytes('\n')
		if err != nil {
			if err != io.EOF {
				log.Printf("client: %v", err)
			}
			return
		}
		request, invalid := jsonrpc.Parse(line)
		if invalid != nil {
			reply(invalid)
			continue
		}
		// Operations require a request ID so the client receives the outcome.
		if len(request.ID) == 0 {
			continue
		}
		if canAttach {
			if id, handled := s.attach(c, reply, request); handled {
				mcpSession = id
				continue
			}
		}
		// The pairing is the Mac's to show and replace. An iPhone that could
		// ask for it as it is unpaired would learn the code that replaces its
		// own.
		if c.remote && (request.Method == "iphone/pairing" || request.Method == "iphone/unpair") {
			reply(jsonrpc.Failure(request.ID, jsonrpc.MethodNotFound, "Method not found"))
			continue
		}
		if mcpSession != "" {
			go s.handleMCP(reply, mcpSession, request)
		} else {
			go s.handle(reply, request)
		}
	}
}

// admit returns the connection of an iPhone that proves it is paired, with
// oxd's own proof queued ahead of everything else it will receive. An iPhone
// with the wrong proof is told so and closed; any other stream, such as
// HTTP, is closed unanswered. Either returns nil.
func (s *Server) admit(netConn *tls.Conn, reader *bufio.Reader) *conn {
	id, proof, ok := pairing.Read(netConn, reader)
	if !ok {
		netConn.Close()
		return nil
	}
	s.connsMu.Lock()
	answer, paired := s.pairing.Current().Answer(netConn.ConnectionState(), proof)
	if !paired {
		s.connsMu.Unlock()
		log.Printf("iphone: refused %s: not paired", netConn.RemoteAddr())
		json.NewEncoder(netConn).Encode(jsonrpc.Failure(id, operationFailed, "not paired"))
		netConn.Close()
		return nil
	}
	c := newConn(netConn)
	c.remote = true
	c.queue(jsonrpc.Success(id, pairing.Proof{Proof: answer}))
	s.conns[c] = struct{}{}
	s.connsMu.Unlock()
	return c
}

func (s *Server) Close() {
	s.mu.Lock()
	s.closed = true
	sessions := make([]*session, 0, len(s.sessions))
	for _, sess := range s.sessions {
		sessions = append(sessions, sess)
	}
	s.mu.Unlock()
	for _, sess := range sessions {
		sess.post(sess.end)
	}
	for _, sess := range sessions {
		<-sess.done
	}
}

// workspace returns the workspace with id. The caller holds s.mu.
func (s *Server) workspace(id string) *workspace {
	for _, w := range s.workspaces {
		if w.id == id {
			return w
		}
	}
	return nil
}

// workspaceOf returns the workspace sess belongs to. The caller holds s.mu.
func (s *Server) workspaceOf(sess *session) *workspace {
	for _, w := range s.workspaces {
		if slices.Contains(w.sessions, sess) {
			return w
		}
	}
	return nil
}

// worktreeOwnerLocked returns the session whose worktree holds the physical
// path dir, or nil. The caller holds s.mu.
func (s *Server) worktreeOwnerLocked(dir string) *session {
	for _, sess := range s.sessions {
		if sess.worktree != "" && within(dir, sess.worktree) {
			return sess
		}
	}
	return nil
}

// children returns parent's child sessions. The caller holds s.mu.
func (s *Server) children(parent *session) []*session {
	var children []*session
	for _, sess := range s.sessions {
		if sess.child != nil && sess.child.ParentID == parent.id {
			children = append(children, sess)
		}
	}
	return children
}

// topLocked is sess's top-level ancestor (or sess itself) and the number
// of its ancestors. A session with children cannot be deleted, so every
// ancestor of a member is a member. The caller holds s.mu.
func (s *Server) topLocked(sess *session) (*session, int) {
	depth := 0
	for sess.child != nil {
		sess = s.sessions[sess.child.ParentID]
		depth++
	}
	return sess, depth
}

func (s *Server) broadcast(method string, params any) {
	notification := jsonrpc.Notify(method, params)
	s.connsMu.Lock()
	defer s.connsMu.Unlock()
	for c := range s.conns {
		c.queue(notification)
	}
}
