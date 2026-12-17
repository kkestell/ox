package server

import (
	"encoding/base64"
	"encoding/json"
	"encoding/json/jsontext"
	jsonv2 "encoding/json/v2"
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/kkestell/ox/internal/agent"
	"github.com/kkestell/ox/internal/config"
	"github.com/kkestell/ox/internal/jsonrpc"
	"github.com/kkestell/ox/internal/openrouter"
	"github.com/kkestell/ox/internal/pairing"
	"github.com/kkestell/ox/internal/skills"
	"github.com/kkestell/ox/internal/store"
)

const (
	operationFailed    = -32000
	notFound           = -32001
	sessionBusy        = -32002
	approvalNotPending = -32003
	worktreeUnsaved    = -32004
)

type replyFunc func(*jsonrpc.Response)

// catalog is the choices `harness/list` and the `list_models` tool serve.
type catalog struct {
	Harnesses       map[string]servedHarness     `json:"harnesses"`
	PermissionModes []agent.PermissionModeOption `json:"permission_modes"`
	Defaults        config.Defaults              `json:"defaults"`
	OxTools         oxTools                      `json:"ox_tools"`
	Commands        []builtinCommand             `json:"commands"`
}

type builtinCommand struct {
	Name        agent.Builtin `json:"name"`
	Description string        `json:"description"`
}

var builtinCommands = []builtinCommand{
	{agent.Clear, "Start fresh model context"},
	{agent.Compact, "Compact the current conversation"},
}

func builtin(name string) agent.Builtin {
	for _, command := range builtinCommands {
		if string(command.Name) == name {
			return command.Name
		}
	}
	return ""
}

// servedHarness is what the catalog serves of a configured harness.
type servedHarness struct {
	Models []config.Model `json:"models"`
	Skills bool           `json:"skills"`
}

// oxTools names Ox's MCP server and its tools, which harnesses show prefixed
// with the server's name.
type oxTools struct {
	Server string   `json:"server"`
	Names  []string `json:"names"`
}

func (s *Server) catalog() catalog {
	harnesses := make(map[string]servedHarness, len(s.config.Harnesses))
	for name, h := range s.config.Harnesses {
		harnesses[name] = servedHarness{Models: h.Models, Skills: s.harnesses[name].Skills}
	}
	return catalog{
		Harnesses: harnesses, PermissionModes: agent.PermissionModes(), Defaults: s.config.Defaults,
		OxTools: oxTools{Server: mcpServerName, Names: toolNames()}, Commands: builtinCommands,
	}
}

// handle runs one request. Each method queues its own response through
// reply, from wherever it holds the state the response reports.
func (s *Server) handle(reply replyFunc, request jsonrpc.Request) {
	id, params := request.ID, request.Params
	switch request.Method {
	case "workspace/create":
		s.createWorkspace(reply, id, params)
	case "workspace/list":
		s.listWorkspaces(reply, id)
	case "workspace/remove":
		s.removeWorkspace(reply, id, params)
	case "workspace/rename":
		s.renameWorkspace(reply, id, params)
	case "workspace/get":
		s.getWorkspace(reply, id, params)
	case "harness/list":
		reply(jsonrpc.Success(id, s.catalog()))
	case "skill/list":
		s.listSkills(reply, id)
	case "remote/pairing":
		s.getPairing(reply, id)
	case "remote/unpair":
		s.unpairClients(reply, id)
	case "openrouter/get":
		s.getOpenRouterKey(reply, id)
	case "openrouter/set":
		s.setOpenRouterKey(reply, id, params)
	case "openrouter/clear":
		s.clearOpenRouterKey(reply, id)
	case "session/create":
		s.createSession(reply, id, params)
	case "session/get":
		s.getSession(reply, id, params)
	case "session/send":
		s.sendSession(reply, id, params, (*session).sendPrompt)
	case "session/queue_follow_up":
		s.sendSession(reply, id, params, (*session).queueFollowUp)
	case "session/stop_and_send":
		s.sendSession(reply, id, params, (*session).stopAndSend)
	case "session/edit_follow_up", "session/remove_follow_up":
		s.changeFollowUp(reply, id, params, request.Method == "session/remove_follow_up")
	case "session/image":
		s.imageSession(reply, id, params)
	case "session/list_folder":
		s.listSessionFolder(reply, id, params)
	case "session/read_file":
		s.readSessionFile(reply, id, params)
	case "session/list_changes":
		s.listSessionChanges(reply, id, params)
	case "session/stop_process":
		var p struct {
			sessionParams
			ProcessID string `json:"process_id"`
		}
		if !readSessionParams(reply, id, params, &p) {
			return
		}
		if p.ProcessID == "" {
			reply(invalidParams(id, "process_id is required"))
			return
		}
		s.onSession(reply, id, p.SessionID, func(sess *session) { replyEmpty(reply, id)(sess.stopProcess(p.ProcessID)) })
	case "session/approve":
		s.approveSession(reply, id, params)
	case "session/resume":
		s.onSessionID(reply, id, params, func(sess *session) {
			replyEmpty(reply, id)(sess.resume())
		})
	case "session/interrupt":
		s.interruptSession(reply, id, params)
	case "session/configure":
		s.configureSession(reply, id, params)
	case "session/mark_read":
		s.markReadSession(reply, id, params)
	case "session/destroy":
		s.destroySession(reply, id, params)
	case "session/archive":
		s.archiveSession(reply, id, params)
	case "session/unarchive":
		s.unarchiveSession(reply, id, params)
	case "session/pin":
		s.pinSession(reply, id, params, true)
	case "session/unpin":
		s.pinSession(reply, id, params, false)
	case "session/rename":
		s.renameSession(reply, id, params)
	default:
		reply(jsonrpc.Failure(id, jsonrpc.MethodNotFound, "Method not found"))
	}
}

// listSkills serves the user's skills as the skills directory holds them now.
func (s *Server) listSkills(reply replyFunc, id json.RawMessage) {
	list, err := skills.Read(s.skills)
	if err != nil {
		reply(failure(id, err))
		return
	}
	list = slices.DeleteFunc(list, func(skill skills.Skill) bool { return builtin(skill.Name) != "" })
	reply(jsonrpc.Success(id, map[string][]skills.Skill{"skills": list}))
}

// remotePairing is what `remote/pairing` and `remote/unpair` serve: the code
// a client reads to pair, absent without a remote port.
type remotePairing struct {
	Code string `json:"code,omitempty"`
}

// pairingCode is the code for p: this Mac's name on the local network, the
// remote port, and p's fingerprint and secret.
func (s *Server) pairingCode(p *pairing.Pairing) (remotePairing, error) {
	host, err := s.host()
	if err != nil {
		return remotePairing{}, fmt.Errorf("read this Mac's local name: %w", err)
	}
	return remotePairing{Code: p.Code(host, *s.config.RemotePort)}, nil
}

// getPairing serves the code of the pairing in force.
func (s *Server) getPairing(reply replyFunc, id json.RawMessage) {
	if s.pairing == nil {
		reply(jsonrpc.Success(id, remotePairing{}))
		return
	}
	code, err := s.pairingCode(s.pairing.Current())
	if err != nil {
		reply(failure(id, err))
		return
	}
	reply(jsonrpc.Success(id, code))
}

// unpairClients replaces the pairing and closes every remote client's
// connection, then serves the new code.
func (s *Server) unpairClients(reply replyFunc, id json.RawMessage) {
	if s.pairing == nil {
		reply(failure(id, errors.New("remote_port is not configured")))
		return
	}
	s.connsMu.Lock()
	p, err := s.pairing.Reset()
	if err == nil {
		for c := range s.conns {
			if c.remote {
				c.close()
			}
		}
	}
	s.connsMu.Unlock()
	if err != nil {
		reply(failure(id, fmt.Errorf("replace the pairing: %w", err)))
		return
	}
	code, err := s.pairingCode(p)
	if err != nil {
		reply(failure(id, err))
		return
	}
	reply(jsonrpc.Success(id, code))
}

// getOpenRouterKey serves whether an OpenRouter API key is stored, never the
// key.
func (s *Server) getOpenRouterKey(reply replyFunc, id json.RawMessage) {
	_, err := s.openrouter.Get()
	if err != nil && !errors.Is(err, openrouter.ErrNoKey) {
		reply(failure(id, err))
		return
	}
	reply(jsonrpc.Success(id, map[string]bool{"key_set": err == nil}))
}

// setOpenRouterKey stores the key, without surrounding whitespace.
func (s *Server) setOpenRouterKey(reply replyFunc, id, params json.RawMessage) {
	var input struct {
		Key string `json:"key"`
	}
	if err := json.Unmarshal(params, &input); err != nil {
		reply(invalidParams(id, "key is not a string"))
		return
	}
	key := strings.TrimSpace(input.Key)
	if key == "" {
		reply(invalidParams(id, "key is empty"))
		return
	}
	if err := s.openrouter.Set(key); err != nil {
		reply(failure(id, err))
		return
	}
	reply(jsonrpc.Success(id, struct{}{}))
}

// clearOpenRouterKey removes the stored key, if any.
func (s *Server) clearOpenRouterKey(reply replyFunc, id json.RawMessage) {
	if err := s.openrouter.Clear(); err != nil {
		reply(failure(id, err))
		return
	}
	reply(jsonrpc.Success(id, struct{}{}))
}

// codedError is an error whose reply carries code.
type codedError struct {
	code    int
	message string
}

func (e *codedError) Error() string { return e.message }

var (
	errWorkspaceNotFound = &codedError{notFound, "workspace not found"}
	errSessionNotFound   = &codedError{notFound, "session not found"}
	errShuttingDown      = &codedError{operationFailed, "daemon is shutting down"}
)

func failure(id json.RawMessage, err error) *jsonrpc.Response {
	var coded *codedError
	switch {
	case errors.As(err, &coded):
		return jsonrpc.Failure(id, coded.code, err.Error())
	case errors.Is(err, agent.ErrBusy):
		return jsonrpc.Failure(id, sessionBusy, "session is busy")
	case errors.Is(err, agent.ErrApprovalNotFound):
		return jsonrpc.Failure(id, approvalNotPending, err.Error())
	case errors.Is(err, agent.ErrApprovalInputRequired):
		return invalidParams(id, err.Error())
	default:
		return jsonrpc.Failure(id, operationFailed, err.Error())
	}
}

func invalidParams(id json.RawMessage, message string) *jsonrpc.Response {
	return jsonrpc.Failure(id, jsonrpc.InvalidParams, message)
}

func (s *Server) onSession(reply replyFunc, id json.RawMessage, sessionID string, op func(*session)) {
	s.mu.Lock()
	closed, sess := s.closed, s.sessions[sessionID]
	s.mu.Unlock()
	switch {
	case closed:
		reply(failure(id, errShuttingDown))
	case sess == nil || !sess.post(func() { op(sess) }):
		reply(failure(id, errSessionNotFound))
	}
}

// JSON null otherwise decodes as a zero value. Only lists accept null as
// empty, as sent by clients with no images.
var rejectNull = jsonv2.WithUnmarshalers(jsonv2.UnmarshalFromFunc(func(d *jsontext.Decoder, dst any) error {
	if _, list := dst.(*[]string); !list && d.PeekKind() == 'n' {
		return &jsonv2.SemanticError{JSONKind: 'n'}
	}
	return errors.ErrUnsupported
}))

func decodeParams(params json.RawMessage, dst any) error {
	if len(params) == 0 {
		return nil
	}
	if params[0] != '{' {
		return errors.New("params must be an object")
	}
	err := jsonv2.Unmarshal(params, dst, jsonv2.RejectUnknownMembers(true), rejectNull)
	if e, ok := errors.AsType[*jsonv2.SemanticError](err); ok {
		name := strings.TrimPrefix(string(e.JSONPointer), "/")
		switch {
		case errors.Is(e.Err, jsonv2.ErrUnknownName):
			return fmt.Errorf("unknown parameter %s", e.JSONPointer.LastToken())
		case e.Err == nil:
			return fmt.Errorf("invalid parameter %s", name)
		default:
			return fmt.Errorf("invalid parameter %s: %w", name, e.Err)
		}
	}
	return err
}

type sessionParams struct {
	SessionID string `json:"session_id"`
}

func (p sessionParams) sessionID() string { return p.SessionID }

func readSessionParams(reply replyFunc, id, params json.RawMessage, input interface{ sessionID() string }) bool {
	if err := decodeParams(params, input); err != nil {
		reply(invalidParams(id, err.Error()))
		return false
	}
	if input.sessionID() == "" {
		reply(invalidParams(id, "session_id is required"))
		return false
	}
	return true
}

// onSessionID runs op on the goroutine of the session params name.
func (s *Server) onSessionID(reply replyFunc, id, params json.RawMessage, op func(*session)) {
	var input sessionParams
	if readSessionParams(reply, id, params, &input) {
		s.onSession(reply, id, input.SessionID, op)
	}
}

// replyEmpty returns a function that answers a request whose success has no
// result.
func replyEmpty(reply replyFunc, id json.RawMessage) func(error) {
	return func(err error) {
		if err != nil {
			reply(failure(id, err))
			return
		}
		reply(jsonrpc.Success(id, struct{}{}))
	}
}

func (s *Server) createWorkspace(reply replyFunc, id, params json.RawMessage) {
	var input struct {
		Path string `json:"path"`
	}
	if err := json.Unmarshal(params, &input); err != nil {
		reply(invalidParams(id, "path must be an absolute directory path"))
		return
	}
	w, err := s.addWorkspace(input.Path)
	if err != nil {
		reply(failure(id, err))
		return
	}
	reply(jsonrpc.Success(id, struct {
		WorkspaceID string `json:"workspace_id"`
	}{w.id}))
}

// addWorkspace registers an existing directory or returns its workspace.
func (s *Server) addWorkspace(path string) (*workspace, error) {
	if !filepath.IsAbs(path) {
		return nil, &codedError{jsonrpc.InvalidParams, "path must be an absolute directory path"}
	}
	// Keep the path as given: the filesystem resolves a symlink before any
	// following .., unlike filepath.Clean.
	info, err := os.Stat(path)
	if err != nil || !info.IsDir() {
		return nil, &codedError{jsonrpc.InvalidParams, "path must be an existing directory"}
	}
	physical, err := filepath.EvalSymlinks(path)
	if err != nil {
		return nil, err
	}

	// While workspaceAt checks directories without s.mu, a workspace can
	// disappear, but no other addition can register this directory.
	s.addingWorkspace.Lock()
	defer s.addingWorkspace.Unlock()
	match := s.workspaceAt(info)
	owner := s.worktreeOwner(physical)

	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return nil, errShuttingDown
	}
	if owner != nil {
		return nil, &codedError{jsonrpc.InvalidParams, "path is inside a session's worktree"}
	}
	if match != nil && slices.Contains(s.workspaces, match) {
		return match, nil
	}
	w := &workspace{id: newID(), path: path, createdAt: time.Now()}
	if err := s.store.AddWorkspace(&store.Workspace{ID: w.id, Path: w.path, CreatedAt: w.createdAt}); err != nil {
		return nil, err
	}
	s.workspaces = append(s.workspaces, w)
	s.broadcast("workspace/created", struct {
		WorkspaceID string    `json:"workspace_id"`
		Path        string    `json:"path"`
		CreatedAt   time.Time `json:"created_at"`
	}{w.id, w.path, w.createdAt})
	return w, nil
}

// workspaceAt finds the directory in a snapshot of the workspaces. A symlink
// or a path that differs only in case can name the same directory.
func (s *Server) workspaceAt(info os.FileInfo) *workspace {
	s.mu.Lock()
	workspaces := slices.Clone(s.workspaces)
	s.mu.Unlock()
	for _, w := range workspaces {
		if existing, err := os.Stat(w.path); err == nil && os.SameFile(info, existing) {
			return w
		}
	}
	return nil
}

// sessionInfo is a session's wire form in workspace/list and
// session/created.
type sessionInfo struct {
	SessionID      string       `json:"session_id"`
	Label          string       `json:"label"`
	Harness        string       `json:"harness"`
	CreatedAt      time.Time    `json:"created_at"`
	Directory      string       `json:"directory"`
	Worktree       string       `json:"worktree,omitempty"`
	Child          *store.Child `json:"child,omitempty"`
	Archived       bool         `json:"archived,omitempty"`
	Pinned         bool         `json:"pinned,omitempty"`
	Paused         bool         `json:"paused,omitempty"`
	State          string       `json:"state"`
	TurnStartedAt  time.Time    `json:"turn_started_at,omitzero"`
	SidebarRecency int64        `json:"sidebar_recency,omitempty"`
	// Unread is the history position of the latest turn the user has not
	// read, absent when none is.
	Unread        int64              `json:"unread,omitempty"`
	ProcessStarts []time.Time        `json:"process_starts,omitempty"`
	Pending       *agent.ModelEffort `json:"pending,omitempty"`
}

// infoLocked returns the session's wire form. The caller holds s.mu.
func (sess *session) infoLocked() sessionInfo {
	return sessionInfo{sess.id, sess.labelLocked(), sess.harness, sess.createdAt, sess.directory, sess.worktree, sess.child, sess.archived, sess.pinned, sess.paused, sess.state, sess.turnStartedAt, sess.sidebarRecency, sess.unreadLocked(), sess.processStarts, sess.publishedPending}
}

func (s *Server) listWorkspaces(reply replyFunc, id json.RawMessage) {
	type workspaceInfo struct {
		WorkspaceID string        `json:"workspace_id"`
		Path        string        `json:"path"`
		Name        string        `json:"name,omitempty"`
		CreatedAt   time.Time     `json:"created_at"`
		Sessions    []sessionInfo `json:"sessions"`
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	workspaces := make([]workspaceInfo, len(s.workspaces))
	for i, w := range s.workspaces {
		workspaces[i] = workspaceInfo{WorkspaceID: w.id, Path: w.path, Name: w.name, CreatedAt: w.createdAt, Sessions: make([]sessionInfo, len(w.sessions))}
		for j, sess := range w.sessions {
			workspaces[i].Sessions[j] = sess.infoLocked()
		}
	}
	reply(jsonrpc.Success(id, struct {
		Workspaces []workspaceInfo `json:"workspaces"`
	}{workspaces}))
}

func (s *Server) removeWorkspace(reply replyFunc, id, params json.RawMessage) {
	var input struct {
		WorkspaceID string `json:"workspace_id"`
	}
	if err := json.Unmarshal(params, &input); err != nil || input.WorkspaceID == "" {
		reply(invalidParams(id, "workspace_id is required"))
		return
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	replyEmpty(reply, id)(s.removeWorkspaceLocked(input.WorkspaceID))
}

func (s *Server) renameWorkspace(reply replyFunc, id, params json.RawMessage) {
	var input struct {
		WorkspaceID string  `json:"workspace_id"`
		Name        *string `json:"name"`
	}
	if err := json.Unmarshal(params, &input); len(params) != 0 && err != nil {
		reply(invalidParams(id, "workspace_id and name must be strings"))
		return
	}
	if input.WorkspaceID == "" {
		reply(invalidParams(id, "workspace_id is required"))
		return
	}
	if input.Name == nil {
		reply(invalidParams(id, "name is required"))
		return
	}
	name, err := checkWorkspaceName(*input.Name)
	if err != nil {
		reply(invalidParams(id, err.Error()))
		return
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		reply(failure(id, errShuttingDown))
		return
	}
	w := s.workspace(input.WorkspaceID)
	if w == nil {
		reply(failure(id, errWorkspaceNotFound))
		return
	}
	if err := s.store.SetWorkspaceName(w.id, name); err != nil {
		reply(failure(id, err))
		return
	}
	w.name = name
	s.broadcast("workspace/renamed", struct {
		WorkspaceID string `json:"workspace_id"`
		Name        string `json:"name,omitempty"`
	}{w.id, name})
	reply(jsonrpc.Success(id, struct{}{}))
}

// getWorkspace reports whether a workspace can have a worktree session, by
// the check session/create makes. Git runs outside s.mu, so a slow git holds
// up no other request. Any failure is false.
func (s *Server) getWorkspace(reply replyFunc, id, params json.RawMessage) {
	var input struct {
		WorkspaceID string `json:"workspace_id"`
	}
	if err := json.Unmarshal(params, &input); err != nil || input.WorkspaceID == "" {
		reply(invalidParams(id, "workspace_id is required"))
		return
	}
	s.mu.Lock()
	w := s.workspace(input.WorkspaceID)
	s.mu.Unlock()
	if w == nil {
		reply(failure(id, errWorkspaceNotFound))
		return
	}
	// A workspace's path never changes.
	_, _, err := repository(w.path, s.worktrees)
	reply(jsonrpc.Success(id, struct {
		Repository bool `json:"repository"`
	}{err == nil}))
}

// removeWorkspaceLocked removes a workspace that has no sessions and tells
// every client. The caller holds s.mu, and replies under it, so the reply
// follows the broadcast.
func (s *Server) removeWorkspaceLocked(workspaceID string) error {
	if s.closed {
		return errShuttingDown
	}
	w := s.workspace(workspaceID)
	switch {
	case w == nil:
		return errWorkspaceNotFound
	case len(w.sessions) > 0:
		return &codedError{operationFailed, "workspace has sessions"}
	}
	if err := s.store.DeleteWorkspace(w.id); err != nil {
		return err
	}
	s.workspaces = slices.DeleteFunc(s.workspaces, func(other *workspace) bool { return other == w })
	s.broadcast("workspace/removed", struct {
		WorkspaceID string `json:"workspace_id"`
	}{w.id})
	return nil
}

// createSession creates a top-level session from a client's request and hands
// it the request's prompt. Every check runs before the session is stored, so
// a refusal makes nothing. The answer, the session's and prompt's IDs, precedes
// session/created.
func (s *Server) createSession(reply replyFunc, id, params json.RawMessage) {
	var input struct {
		WorkspaceID string `json:"workspace_id"`
		Harness     string `json:"harness"`
		Worktree    bool   `json:"worktree"`
		agent.Settings
		promptParams
	}
	if err := decodeParams(params, &input); err != nil {
		reply(invalidParams(id, err.Error()))
		return
	}
	if input.WorkspaceID == "" || input.Harness == "" || input.Model == "" || input.PermissionMode == "" {
		reply(invalidParams(id, "workspace_id, harness, model, and permission_mode are required"))
		return
	}
	prompt, err := s.checkPrompt(input.Harness, input.promptParams)
	if err != nil {
		reply(failure(id, err))
		return
	}
	record := &store.Session{Harness: input.Harness, Model: input.Model, Effort: input.Effort, PermissionMode: input.PermissionMode}
	messageID := prompt.MessageID
	answer := func(c created) {
		reply(jsonrpc.Success(id, struct {
			SessionID string `json:"session_id"`
			MessageID string `json:"message_id"`
		}{c.SessionID, messageID}))
	}
	first := func(*session) agent.Input { return prompt }
	if err := s.createTopLevel(input.WorkspaceID, record, input.Worktree, prompt.Text, answer, first); err != nil {
		reply(failure(id, err))
	}
}

// getSession returns a session's settings, its pending model and effort
// change, history, queue, approvals, and current state. Every connection
// already receives the session's updates; those queued before the response
// are reflected in it, and those after it are not.
func (s *Server) getSession(reply replyFunc, id, params json.RawMessage) {
	s.onSessionID(reply, id, params, func(sess *session) {
		history, err := sess.history.entries()
		if err != nil {
			reply(failure(id, err))
			return
		}
		reply(jsonrpc.Success(id, struct {
			agent.Snapshot
			agent.Settings
			Pending   *agent.ModelEffort `json:"pending,omitempty"`
			History   []agent.Update     `json:"history"`
			FollowUps []followUp         `json:"follow_ups,omitempty"`
			Processes []processRow       `json:"processes"`
		}{sess.snapshot(), sess.settings, sess.pending(), history, sess.followUps(), sess.processes()}))
	})
}

// maxImageBytes is the most image data, decoded, one prompt takes.
const maxImageBytes = 10 << 20

// decodeImages decodes a prompt's base64 images, taking each one's type from
// its bytes.
func decodeImages(encoded []string) ([]agent.Image, error) {
	var images []agent.Image
	for _, e := range encoded {
		data, err := base64.StdEncoding.DecodeString(e)
		if err != nil {
			return nil, errors.New("images must be base64")
		}
		image, ok := agent.NewImage(data)
		if !ok {
			return nil, errors.New("images must be PNG, JPEG, GIF, or WebP")
		}
		images = append(images, image)
	}
	return images, nil
}

// promptParams is a user's prompt as session/send and session/create take it.
type promptParams struct {
	Text   string   `json:"text"`
	Images []string `json:"images"`
}

// checkPrompt resolves a user prompt into the exact input delivered to an agent.
func (s *Server) checkPrompt(harness string, p promptParams) (agent.Input, error) {
	images, err := decodeImages(p.Images)
	if err != nil {
		return agent.Input{}, &codedError{jsonrpc.InvalidParams, err.Error()}
	}
	return s.resolvePrompt(harness, newID(), p.Text, images)
}

func (s *Server) resolvePrompt(harness, id, prompt string, images []agent.Image) (agent.Input, error) {
	refuse := func(message string) (agent.Input, error) {
		return agent.Input{}, &codedError{jsonrpc.InvalidParams, message}
	}
	switch {
	case strings.TrimSpace(prompt) == "" && len(images) == 0:
		return refuse("text or images are required")
	case len(prompt) > 1<<20:
		return refuse("prompt is larger than 1 MiB")
	}
	total := 0
	for _, im := range images {
		if total += len(im.Data); total > maxImageBytes {
			return refuse("images are larger than 10 MiB")
		}
	}
	input := agent.Input{MessageID: id, Text: prompt, Images: images, Content: prompt}
	text := strings.TrimSpace(prompt)
	if !strings.HasPrefix(text, "/") {
		return input, nil
	}
	name := strings.Fields(text)[0][1:]
	arguments := strings.TrimSpace(text[len(name)+1:])
	if command := builtin(name); command != "" {
		if len(images) != 0 {
			return refuse("/" + name + " does not take images")
		}
		if command == agent.Clear && arguments != "" {
			return refuse("/clear does not take arguments")
		}
		input.Builtin = command
		input.Content = ""
		if command == agent.Compact {
			input.Content = arguments
		}
		return input, nil
	}
	if s.harnesses[harness].Skills {
		entries, err := skills.Scan(s.skills, false)
		if err != nil {
			return agent.Input{}, err
		}
		for _, entry := range entries {
			if entry.Name == name {
				input.Content = entry.Expand(arguments)
				return input, nil
			}
		}
	}
	return refuse("Unknown skill: " + name)
}

func (s *Server) sendSession(reply replyFunc, id, params json.RawMessage, send func(*session, agent.Input) (string, error)) {
	var input struct {
		sessionParams
		promptParams
	}
	if !readSessionParams(reply, id, params, &input) {
		return
	}
	s.onSession(reply, id, input.SessionID, func(sess *session) {
		prompt, err := s.checkPrompt(sess.harness, input.promptParams)
		if err != nil {
			reply(failure(id, err))
			return
		}
		messageID, err := send(sess, prompt)
		if err != nil {
			reply(failure(id, err))
			return
		}
		reply(jsonrpc.Success(id, struct {
			MessageID string `json:"message_id"`
		}{messageID}))
	})
}

// imageSession returns an image attached to one of a session's prompts or
// returned by one of its tool calls.
func (s *Server) imageSession(reply replyFunc, id, params json.RawMessage) {
	var input struct {
		sessionParams
		ImageID string `json:"image_id"`
	}
	if !readSessionParams(reply, id, params, &input) {
		return
	}
	if input.ImageID == "" {
		reply(invalidParams(id, "image_id is required"))
		return
	}
	s.onSession(reply, id, input.SessionID, func(sess *session) {
		if image := sess.followUpImage(input.ImageID); image != nil {
			reply(jsonrpc.Success(id, imageData{image.MimeType, image.Data}))
			return
		}
		image, err := s.store.Image(sess.id, input.ImageID)
		switch {
		case err != nil:
			reply(failure(id, err))
		case image == nil:
			reply(jsonrpc.Failure(id, notFound, "image not found"))
		default:
			reply(jsonrpc.Success(id, imageData{image.MimeType, image.Data}))
		}
	})
}

func (s *Server) approveSession(reply replyFunc, id, params json.RawMessage) {
	var input struct {
		sessionParams
		RequestID string          `json:"request_id"`
		Response  json.RawMessage `json:"response"`
	}
	if !readSessionParams(reply, id, params, &input) {
		return
	}
	if input.RequestID == "" {
		reply(invalidParams(id, "request_id is required"))
		return
	}
	if len(input.Response) == 0 {
		reply(invalidParams(id, "response is required"))
		return
	}
	response, err := agent.ParseApprovalResponse(input.Response)
	if err != nil {
		reply(invalidParams(id, err.Error()))
		return
	}
	s.onSession(reply, id, input.SessionID, func(sess *session) {
		replyEmpty(reply, id)(sess.approve(input.RequestID, response))
	})
}

func (s *Server) interruptSession(reply replyFunc, id, params json.RawMessage) {
	s.onSessionID(reply, id, params, func(sess *session) {
		sess.interrupt(agent.StoppedByUser, replyEmpty(reply, id))
	})
}

func (s *Server) configureSession(reply replyFunc, id, params json.RawMessage) {
	var input struct {
		sessionParams
		agent.SettingsPatch
	}
	if !readSessionParams(reply, id, params, &input) {
		return
	}
	if input.Model == nil && input.Effort == nil && input.PermissionMode == nil {
		reply(invalidParams(id, "at least one of model, effort, and permission_mode is required"))
		return
	}
	s.onSession(reply, id, input.SessionID, func(sess *session) {
		replyEmpty(reply, id)(sess.configure(input.SettingsPatch))
	})
}

// markReadSession moves a session's read position forward through the
// position the client holds, and replies after the broadcast that reflects it.
func (s *Server) markReadSession(reply replyFunc, id, params json.RawMessage) {
	var input struct {
		sessionParams
		Through int64 `json:"through"`
	}
	if !readSessionParams(reply, id, params, &input) {
		return
	}
	if input.Through <= 0 {
		reply(invalidParams(id, "through must be positive"))
		return
	}
	s.onSession(reply, id, input.SessionID, func(sess *session) {
		sess.markRead(input.Through)
		replyEmpty(reply, id)(nil)
	})
}

func (s *Server) destroySession(reply replyFunc, id, params json.RawMessage) {
	s.onSessionID(reply, id, params, func(sess *session) {
		sess.destroy(replyEmpty(reply, id))
	})
}

// archiveSession archives a session on its goroutine, which replies once
// every member has stopped and any worktree cleanup has finished.
func (s *Server) archiveSession(reply replyFunc, id, params json.RawMessage) {
	var input struct {
		sessionParams
		DiscardChanges bool `json:"discard_changes"`
	}
	if !readSessionParams(reply, id, params, &input) {
		return
	}
	s.onSession(reply, id, input.SessionID, func(sess *session) {
		result, err := sess.archive(input.DiscardChanges)
		if err != nil {
			reply(failure(id, err))
			return
		}
		reply(jsonrpc.Success(id, result))
	})
}

// unarchiveSession unarchives a session on its goroutine, so it waits for
// an archive of the session in progress, and replies under s.mu, so the reply
// follows the broadcasts it reflects and precedes any later one.
func (s *Server) unarchiveSession(reply replyFunc, id, params json.RawMessage) {
	s.onSessionID(reply, id, params, func(sess *session) {
		sess.unarchive(replyEmpty(reply, id))
	})
}

// pinSession pins or unpins a top-level session and replies under s.mu, so the
// reply follows the broadcast it reflects and precedes any later one.
func (s *Server) pinSession(reply replyFunc, id, params json.RawMessage, pinned bool) {
	var input sessionParams
	if !readSessionParams(reply, id, params, &input) {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	replyEmpty(reply, id)(s.setPinnedLocked(input.SessionID, pinned))
}

// setPinnedLocked stores and sets the session's pinned flag and tells every
// client. The caller holds s.mu.
func (s *Server) setPinnedLocked(sessionID string, pinned bool) error {
	sess := s.sessions[sessionID]
	switch {
	case sess == nil:
		return errSessionNotFound
	case sess.child != nil:
		return errors.New("only a top-level session can be pinned")
	case s.closed:
		return errShuttingDown
	}
	if err := s.store.SetPinned(sess.id, pinned); err != nil {
		log.Printf("session %s: store pinned: %v", sess.id, err)
		return err
	}
	sess.pinned = pinned
	method := "session/pinned"
	if !pinned {
		method = "session/unpinned"
	}
	s.broadcast(method, struct {
		SessionID string `json:"session_id"`
	}{sess.id})
	return nil
}

// renameSession titles a top-level session with the title the user gave it
// and replies under s.mu, so the reply follows the broadcast it reflects and
// precedes any later one.
func (s *Server) renameSession(reply replyFunc, id, params json.RawMessage) {
	var input struct {
		sessionParams
		Title string `json:"title"`
	}
	if !readSessionParams(reply, id, params, &input) {
		return
	}
	title, err := checkTitle(input.Title)
	if err != nil {
		reply(invalidParams(id, err.Error()))
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	sess := s.sessions[input.SessionID]
	switch {
	case sess == nil:
		err = errSessionNotFound
	case sess.child != nil:
		err = errors.New("only a top-level session can be renamed")
	case s.closed:
		err = errShuttingDown
	default:
		err = sess.setTitleLocked(title)
	}
	replyEmpty(reply, id)(err)
}
