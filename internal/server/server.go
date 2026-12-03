package server

import (
	"bufio"
	"context"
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
	"github.com/kkestell/ox/internal/store"
)

type Server struct {
	store     *store.Store
	config    *config.Config
	harnesses map[string]agent.Harness
	parkAfter time.Duration
	// archiveAfter is how long a family stays idle before it is archived, 0
	// for never.
	archiveAfter time.Duration
	mcp          MCP
	worktrees    string   // the absolute directory new worktrees are made in
	skills       string   // the user's skills directory
	tailscale    []net.IP // the Tailscale addresses the iPhone port listens on
	openrouter   openrouter.Key
	// ask is the titling harness's Ask.
	ask func(ctx context.Context, model, effort, instructions, text string) (string, error)

	// mu guards which workspaces and sessions exist, which sessions are
	// archived or pinned, when each was last used, and closed. A change to
	// them is broadcast, and an answer listing them is queued, while it is
	// held, so every connection sees both in one order. Nothing posts to a session, launches a harness, or hands
	// an agent input while holding it.
	mu         sync.Mutex
	workspaces []*workspace
	sessions   map[string]*session
	closed     bool

	// creations counts the top-level creations admitted under mu while not
	// closed that have not returned, so Close waits for each to publish or
	// discard its session and worktree.
	creations sync.WaitGroup

	// quit is closed with closed to stop the auto-archive sweep, which
	// closes swept when it returns. Without a sweep, swept starts closed.
	quit, swept chan struct{}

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

// New loads the server's workspaces and sessions from st, and parks and
// archives sessions after the times cfg sets. skill/list serves the skills in
// skills, iphone/addresses reports tailscale, the Tailscale addresses the
// iPhone port listens on, and the openrouter/ methods read and change key.
func New(st *store.Store, cfg *config.Config, harnesses map[string]agent.Harness, mcp MCP, worktrees, skills string, tailscale []net.IP, key openrouter.Key) (*Server, error) {
	s, err := open(st, cfg, cfg.ParkAfter(), cfg.ArchiveAfter(), harnesses, mcp, worktrees, skills, key)
	if err != nil {
		return nil, err
	}
	s.tailscale = tailscale
	return s, nil
}

// open is New with parkAfter and archiveAfter in place of cfg's times.
func open(st *store.Store, cfg *config.Config, parkAfter, archiveAfter time.Duration, harnesses map[string]agent.Harness, mcp MCP, worktrees, skills string, key openrouter.Key) (*Server, error) {
	titler := harnesses[cfg.Titling.Harness].Ask
	if titler == nil {
		return nil, fmt.Errorf("titling harness %q cannot title sessions", cfg.Titling.Harness)
	}
	stored, err := st.Workspaces()
	if err != nil {
		return nil, err
	}
	s := &Server{
		store: st, config: cfg, harnesses: harnesses, parkAfter: parkAfter, archiveAfter: archiveAfter, mcp: mcp, worktrees: worktrees, skills: skills, openrouter: key, ask: titler,
		sessions: make(map[string]*session), conns: make(map[*conn]struct{}),
		quit: make(chan struct{}), swept: make(chan struct{}),
	}
	for _, w := range stored {
		ws := &workspace{id: w.ID, path: w.Path, createdAt: w.CreatedAt}
		for _, record := range w.Sessions {
			var first string
			if record.Child == nil {
				for text, err := range st.UserPrompts(record.ID) {
					if err != nil {
						return nil, err
					}
					if first = firstLine(text); first != "" {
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
	if archiveAfter > 0 {
		go s.autoArchive()
	} else {
		close(s.swept)
	}
	return s, nil
}

// Serve accepts app and harness connections on the Unix socket.
func (s *Server) Serve(listener net.Listener) error {
	return s.serve(listener, false)
}

// ServeRemote accepts app connections through the optional iPhone port.
func (s *Server) ServeRemote(listener net.Listener) error {
	return s.serve(listener, true)
}

func (s *Server) serve(listener net.Listener, remote bool) error {
	for {
		c, err := listener.Accept()
		if errors.Is(err, net.ErrClosed) {
			return nil
		}
		if err != nil {
			return err
		}
		go s.serveConn(c, remote)
	}
}

// serveConn handles each request on its own goroutine, so a slow session
// holds up only the requests waiting for it.
func (s *Server) serveConn(netConn net.Conn, remote bool) {
	reader := bufio.NewReader(netConn)
	var initial jsonrpc.Request
	if remote {
		var ok bool
		initial, ok = readRemoteRequest(netConn, reader)
		if !ok {
			netConn.Close()
			return
		}
	}

	c := newConn(netConn)
	s.connsMu.Lock()
	s.conns[c] = struct{}{}
	s.connsMu.Unlock()
	defer func() {
		s.connsMu.Lock()
		delete(s.conns, c)
		s.connsMu.Unlock()
		c.close()
	}()
	reply := func(response *jsonrpc.Response) { c.queue(response) }
	if len(initial.ID) != 0 {
		go s.handle(reply, initial)
	}

	var mcpSession string // set by an mcp/attach first line on the Unix socket
	for canAttach := !remote; ; canAttach = false {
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
		if mcpSession != "" {
			go s.handleMCP(reply, mcpSession, request)
		} else {
			go s.handle(reply, request)
		}
	}
}

// readRemoteRequest rejects streams such as HTTP before they can receive
// notifications or put a valid Ox request after invalid lines.
func readRemoteRequest(c net.Conn, reader *bufio.Reader) (jsonrpc.Request, bool) {
	if c.SetReadDeadline(time.Now().Add(5*time.Second)) != nil {
		return jsonrpc.Request{}, false
	}
	line, err := reader.ReadBytes('\n')
	if err != nil {
		return jsonrpc.Request{}, false
	}
	request, invalid := jsonrpc.Parse(line)
	return request, invalid == nil && c.SetReadDeadline(time.Time{}) == nil
}

func (s *Server) Close() {
	s.mu.Lock()
	if !s.closed {
		close(s.quit)
	}
	s.closed = true
	sessions := make([]*session, 0, len(s.sessions))
	for _, sess := range s.sessions {
		sessions = append(sessions, sess)
	}
	s.mu.Unlock()
	<-s.swept

	for _, sess := range sessions {
		sess.post(sess.end)
	}
	for _, sess := range sessions {
		<-sess.done
	}
	s.creations.Wait()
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

// depthLocked is the number of sess's ancestors. Every ancestor is a member
// while its descendant is, since a session with children cannot be deleted,
// so sess must be a member, as it is on its own goroutine. The caller holds
// s.mu.
func (s *Server) depthLocked(sess *session) int {
	depth := 0
	for sess.child != nil {
		sess = s.sessions[sess.child.ParentID]
		depth++
	}
	return depth
}

// topLocked is sess's top-level ancestor, or sess itself when it is
// top-level. sess must be a member, as for depthLocked. The caller holds s.mu.
func (s *Server) topLocked(sess *session) *session {
	for sess.child != nil {
		sess = s.sessions[sess.child.ParentID]
	}
	return sess
}

func (s *Server) broadcast(method string, params any) {
	notification := jsonrpc.Notify(method, params)
	s.connsMu.Lock()
	defer s.connsMu.Unlock()
	for c := range s.conns {
		c.queue(notification)
	}
}
