package agent

import (
	"cmp"
	"context"
	"encoding/json"
	jsonv2 "encoding/json/v2"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"time"
)

var (
	ErrExited                = errors.New("agent has exited")
	ErrBusy                  = errors.New("agent is busy")
	ErrApprovalNotFound      = errors.New("approval request is no longer pending")
	ErrApprovalInputRequired = errors.New("updatedInput is required to allow this request")
)

// Style is Ox's instruction on how every harness's model writes.
const Style = "Lead with the big idea up front. " +
	"Use crisp, deadpan, military-efficient delivery. " +
	"Use dry wit with complete emotional neutrality."

// OxPrompt introduces the session and its MCP server to the model.
func OxPrompt(sessionID, workspace string, mcp MCPServer) string {
	return Style + "\n\n" +
		"You are running inside Ox, which runs several agent sessions side by side. " +
		"You are Ox session `" + sessionID + "` in `" + workspace + "`. The user talks to you through Ox.\n\n" +
		mcp.Instructions
}

// KillAfter is how long a harness process has to exit once asked before it
// is killed.
const KillAfter = 10 * time.Second

// StartupLimit bounds how long a harness process has to answer at startup.
const StartupLimit = time.Minute

// LostConversation tells the user that harness's next prompt starts a new
// conversation. The prompt that found the conversation gone is dropped, so
// the user decides whether to send it without the earlier context.
func LostConversation(harness string) string {
	return harness + " could not resume the earlier conversation; the next prompt starts a new one without its context"
}

// Agent runs one harness instance. The session goroutine owns all method
// calls and runs the Options callbacks during those calls.
type Agent interface {
	// Events delivers the harness's own input, such as its process's output
	// and its timers, until the agent has exited.
	Events() <-chan Event
	Handle(Event)
	Snapshot() Snapshot
	// Send accepts the input behind every input the harness has not taken,
	// and the harness takes them in that order. A Tracker keeps them,
	// publishes each input's lifecycle updates, and derives the published
	// state. Send returns ErrExited once the agent has ended, or the error of
	// a failed write, and then publishes and keeps nothing. Each harness
	// documents when it writes the input to its process.
	Send(input Input) error
	// Approve answers a pending approval, or returns ErrApprovalNotFound
	// for a stale answer or ErrApprovalInputRequired for a missing input.
	Approve(requestID string, response ApprovalResponse) error
	// Interrupt stops the running turn and drops every input the harness has
	// not taken, each with prompt_cancelled marked Interrupted. The turn's end
	// arrives as updates; an idle agent has no turn to stop. Interrupt calls
	// endCalls once, when it is safe to answer the stopped turn's pending tool
	// calls without releasing queued input. Each harness documents when.
	// Interrupt calls done(nil) once the turn's updates are published, or at
	// once when there is nothing to stop. A failure to send the interrupt can
	// reach done before endCalls. Either callback may run from a later Handle.
	Interrupt(endCalls func(), done func(error))
	// Idle reports that the agent has no turn, untaken input, approval, or
	// configuration in progress, though background tasks may run. The session
	// is free to be archived only while its agent is idle.
	Idle() bool
	// SetPermissionMode sets the permission mode, in any state, and reports a
	// change through OnConfigured once the harness uses it, now or from a
	// later Handle. From then, the next tool call the harness routes uses it;
	// a call already waiting on the user or the decision model keeps its
	// routing. It returns the error of a failed write.
	SetPermissionMode(mode PermissionMode) error
	// SetDirectory sets the directory the session works in, in any state.
	// From then, Auto checks each native file call the harness routes
	// against it; the process keeps running where it was launched.
	SetDirectory(dir string)
	// Configure applies the model and effort, and calls done with the
	// outcome, now or from a later Handle. It is called only while Idle.
	// Already applied changes are reported through OnConfigured even if a
	// later change fails. Configure reports ErrExited if the process exits
	// first.
	Configure(change ModelEffort, done func(error))
	// Parkable reports that nothing is using the process, so stopping it
	// loses no work.
	Parkable() bool
	// Stop ends the agent at once, dropping every input the harness has not
	// taken and publishing its last update, and asks the process to exit. A
	// process that does not exit when asked is killed.
	Stop()
	// Exited reports that the agent has ended and published its last update.
	Exited() bool
	// Reaped is closed once every process the agent started has exited. It
	// is called once the agent has ended.
	Reaped() <-chan struct{}
}

// AskUserQuestion is the tool through which a model asks the user questions,
// with Claude Code's schema. An approval of it is a question; an allow's
// UpdatedInput is its input with the user's answers.
const AskUserQuestion = "AskUserQuestion"

// Questioner is an agent of a harness with OxQuestions. It keeps the input the
// user's answer allowed until Ox's AskUserQuestion tool takes it.
type Questioner interface {
	// TakeAnswers returns and forgets the allowed input of the running turn's
	// earliest answered question asked with arguments.
	TakeAnswers(arguments json.RawMessage) (json.RawMessage, bool)
}

// Event is a harness's own input, opaque to the server.
type Event any

// Harness starts an agent and may check the configuration
// offered for it. Start returns at once with the agent starting, and an error
// only when the harness cannot be launched; a start that fails later ends the
// agent.
type Harness struct {
	Start func(Options) (Agent, error)
	// CheckEfforts reports whether the harness runs model at each of
	// efforts; nil means the harness takes every model and effort level.
	CheckEfforts           func(model string, efforts []string) error
	TakesThinkingSummaries bool // whether the configuration may turn thinking_summaries on
	Skills                 bool // whether its sessions run the user's skills
	// OxQuestions is whether the harness's model asks the user through Ox's
	// AskUserQuestion tool. Its agents implement Questioner.
	OxQuestions bool
	// Optional is whether oxd leaves out a model CheckEfforts refuses, and
	// the harness when it refuses every model, instead of refusing to start.
	Optional bool
	// Ask sends one stateless request to model at effort, with instructions
	// as the system prompt and text as the user's message, and returns the
	// reply's text. nil means the harness takes no one-shot requests.
	Ask func(ctx context.Context, model, effort, instructions, text string) (string, error)
}

type Options struct {
	SessionID string // the session's ID, which the harness's own log lines name
	// Workspace is the directory the harness launches in, fixed for the
	// session.
	Workspace string
	// Directory is the directory the session works in, which Auto checks
	// native file calls against. SetDirectory changes it.
	Directory string
	// Resume is the harness's token for the conversation to continue; empty
	// starts a new one.
	Resume string
	// Called reports whether the session's history records a call of the
	// named tool. The harness calls it during Start.
	Called   func(toolName string) (bool, error)
	Settings Settings
	MCP      MCPServer
	OnUpdate func(Update)
	// OnIdle reports the harness returning to idle, even when untaken input
	// keeps its published state running. Some commands end without a result.
	OnIdle func()
	// OnResumable receives the token when a newly observed conversation is
	// saved and can be resumed, including when the conversation changes, and
	// an empty token when the harness no longer has the conversation to
	// resume.
	OnResumable func(token string)
	// OnConfigured receives each settings change of a Configure or
	// SetPermissionMode as the harness applies it.
	OnConfigured func(Settings)
	// OnError receives failures that no call returns, for the session's log.
	OnError func(error)
}

// MCPServer is Ox's MCP server for one session: a stdio command the harness
// registers for its agent.
type MCPServer struct {
	Name    string            // the server's name, which the harness registers it under
	Command string            // absolute path of the forwarder
	Env     map[string]string // the forwarder's environment
	// Instructions tell the model how to work with Ox's other sessions
	// through the server's tools.
	Instructions string
	// Tools lists every tool on the server. The harness passes these calls
	// without a user prompt; oxd decides their permissions.
	Tools []string
}

// ToolPrefix begins the name Claude Code and Pi give each of the server's
// tools.
func (m MCPServer) ToolPrefix() string {
	return "mcp__" + m.Name + "__"
}

type Settings struct {
	Model          string         `json:"model"`
	Effort         string         `json:"effort"`
	PermissionMode PermissionMode `json:"permission_mode"`
}

// ModelEffort is the part of Settings a harness applies between turns.
type ModelEffort struct {
	Model  string `json:"model"`
	Effort string `json:"effort"`
}

func (s Settings) ModelEffort() ModelEffort {
	return ModelEffort{Model: s.Model, Effort: s.Effort}
}

// With is s with change's model and effort.
func (s Settings) With(change ModelEffort) Settings {
	s.Model, s.Effort = change.Model, change.Effort
	return s
}

// SettingsPatch names only the fields the request changes.
type SettingsPatch struct {
	Model          *string         `json:"model"`
	Effort         *string         `json:"effort"`
	PermissionMode *PermissionMode `json:"permission_mode"`
}

// PermissionMode controls how internal/autocheck routes a session's tool
// calls, the same for every harness.
type PermissionMode string

const (
	Manual PermissionMode = "manual"
	Auto   PermissionMode = "auto"
	YOLO   PermissionMode = "yolo"
)

type PermissionModeOption struct {
	ID   PermissionMode `json:"id"`
	Name string         `json:"name"`
}

// PermissionModes lists the modes every harness accepts, in display order.
func PermissionModes() []PermissionModeOption {
	return []PermissionModeOption{{Manual, "Manual"}, {Auto, "Auto"}, {YOLO, "YOLO"}}
}

// ParsePermissionMode returns the mode with ID s.
func ParsePermissionMode(s string) (PermissionMode, error) {
	modes := PermissionModes()
	ids := make([]string, len(modes))
	for i, mode := range modes {
		if string(mode.ID) == s {
			return mode.ID, nil
		}
		ids[i] = string(mode.ID)
	}
	ids[len(ids)-1] = "or " + ids[len(ids)-1]
	return "", fmt.Errorf("permission mode %q is not %s", s, strings.Join(ids, ", "))
}

func (m *PermissionMode) UnmarshalJSON(data []byte) error {
	var s string
	if err := json.Unmarshal(data, &s); err != nil {
		return err
	}
	parsed, err := ParsePermissionMode(s)
	if err != nil {
		return err
	}
	*m = parsed
	return nil
}

func (p SettingsPatch) Apply(s Settings) Settings {
	if p.Model != nil {
		s.Model = *p.Model
	}
	if p.Effort != nil {
		s.Effort = *p.Effort
	}
	if p.PermissionMode != nil {
		s.PermissionMode = *p.PermissionMode
	}
	return s
}

// Update types.
const (
	UpdatePrompt            = "prompt"           // the harness took an input
	UpdatePromptQueued      = "prompt_queued"    // an input was accepted; the harness has not taken it yet
	UpdatePromptCancelled   = "prompt_cancelled" // a queued input was dropped before the harness took it
	UpdateState             = "state"
	UpdateTextDelta         = "text_delta"
	UpdateReasoningDelta    = "reasoning_delta"
	UpdateToolUse           = "tool_use"
	UpdateToolResult        = "tool_result"
	UpdateResult            = "result"
	UpdateApproval          = "approval"
	UpdateApprovalAnswered  = "approval_answered"
	UpdateApprovalCancelled = "approval_cancelled"
	UpdateExited            = "exited"
	UpdateParked            = "parked"
	UpdateUsage             = "usage"   // the harness's subscription usage, after a turn
	UpdateContext           = "context" // the context in use and the model's context window
)

// Who asked Ox to stop a turn, as Result.StoppedBy names it.
const (
	StoppedByUser   = "user"   // session/interrupt or session/stop_and_send
	StoppedByParent = "parent" // the parent session's interrupt_session
)

// Execution states, which state updates and snapshots carry.
const (
	StateIdle           = "idle"
	StateRunning        = "running"
	StateRequiresAction = "requires_action"
	StateBackground     = "background" // idle while background tasks the harness started still run
	StateParked         = "parked"     // snapshots only: the harness has stopped, though its process may still be exiting
)

type Update struct {
	MessageID       string           `json:"message_id,omitempty"` // empty for turns the harness started itself
	Type            string           `json:"type"`
	Text            string           `json:"text,omitempty"`
	From            string           `json:"from,omitempty"` // the sending session of a message's prompt updates
	FromLabel       string           `json:"from_label,omitempty"`
	FromName        string           `json:"from_name,omitempty"`
	State           string           `json:"state,omitempty"`
	Result          *Result          `json:"result,omitempty"`
	Error           string           `json:"error,omitempty"`
	RequestID       string           `json:"request_id,omitempty"`
	Request         json.RawMessage  `json:"request,omitempty"`
	ToolUseID       string           `json:"tool_use_id,omitempty"`
	ToolName        string           `json:"tool_name,omitempty"`
	Input           json.RawMessage  `json:"input,omitempty"`
	Images          []Image          `json:"images,omitempty"` // the images of a prompt's lifecycle updates or a tool_result
	ShellCompletion *ShellCompletion `json:"shell_completion,omitempty"`
	Reports         []Report         `json:"reports,omitempty"` // the session reports of a reports input's lifecycle updates
	Usage           []UsageWindow    `json:"usage,omitempty"`   // a usage update's windows, shortest first
	Context         *ContextUsage    `json:"context,omitempty"` // a context update's figure; nil when the harness no longer knows it
	Time            time.Time        `json:"time,omitzero"`     // when the agent published it
	// Interrupted marks a prompt_cancelled update whose input an interrupt
	// dropped. A refusal instead carries Error; process exit sets neither.
	// Only the server reads Interrupted, as the update passes through.
	Interrupted bool `json:"-"`
}

// UsageWindow is one subscription usage window: its length, how much of it
// is used, and when it resets.
type UsageWindow struct {
	IntervalSeconds int64     `json:"interval_seconds"`
	UsedPercent     float64   `json:"used_percent"`
	ResetsAt        time.Time `json:"resets_at"`
}

// UsageUpdate builds the usage update for windows, which is non-empty, sorted
// shortest first. Every harness builds its usage updates with it.
func UsageUpdate(windows []UsageWindow) Update {
	windows = slices.Clone(windows)
	slices.SortFunc(windows, func(a, b UsageWindow) int { return cmp.Compare(a.IntervalSeconds, b.IntervalSeconds) })
	return Update{Type: UpdateUsage, Usage: windows}
}

// ContextUsage is the tokens in the model's context and the model's context
// window, which is positive.
type ContextUsage struct {
	Tokens int64 `json:"tokens"`
	Window int64 `json:"window"`
}

// ContextUpdate builds the context update for usage, or the update saying the
// figure is unknown when usage is nil. Every harness builds its context
// updates with it.
func ContextUpdate(usage *ContextUsage) Update {
	return Update{Type: UpdateContext, Context: usage}
}

type Result struct {
	Text        string `json:"text"`
	IsError     bool   `json:"is_error"`
	Interrupted bool   `json:"interrupted,omitempty"` // the harness reported an aborted turn, whatever the cause
	StoppedBy   string `json:"stopped_by,omitempty"`  // set by oxd while a Stop of this turn is pending: StoppedByUser or StoppedByParent
	Quiet       bool   `json:"quiet,omitempty"`       // set by oxd on a turn that ended without notifying the user
}

type Snapshot struct {
	State     string     `json:"state"`
	Approvals []Approval `json:"approvals"`
	// Queued is every input the harness has not taken, oldest first.
	Queued []Input `json:"queued"`
}

// Input is the user prompt, wrapped message, or session reports the harness
// writes to the model.
type Input struct {
	MessageID       string           `json:"message_id"`
	Text            string           `json:"text"`
	From            string           `json:"from,omitempty"` // the sending session of a message
	FromLabel       string           `json:"from_label,omitempty"`
	FromName        string           `json:"from_name,omitempty"`
	Images          []Image          `json:"images,omitempty"` // a user prompt's images, which the model receives with Content
	ShellCompletion *ShellCompletion `json:"shell_completion,omitempty"`
	Reports         []Report         `json:"reports,omitempty"` // the session reports of a reports input
	Content         string           `json:"-"`                 // model input, or instructions for Compact
	Builtin         Builtin          `json:"-"`
}

// ShellCompletion is machine input from a managed shell, never a user instruction.
type ShellCompletion struct {
	ProcessID string `json:"process_id"`
	Command   string `json:"command"`
	ExitCode  *int   `json:"exit_code,omitempty"`
	Signal    int    `json:"signal,omitempty"`
	Stopped   bool   `json:"stopped,omitempty"`
	Output    string `json:"output"`
}

// Builtin is an Ox command resolved before delivery. The zero value is model input.
type Builtin string

const (
	Clear   Builtin = "clear"
	Compact Builtin = "compact"
)

// Report carries a child's final reply, an update it sent with report_to_parent,
// or a notice from Ox. The sender's ID, label and child name are fixed when
// the report is made.
type Report struct {
	From      string `json:"from"`
	FromLabel string `json:"from_label"`
	FromName  string `json:"from_name,omitempty"`
	Text      string `json:"text"`
}

// Update builds a lifecycle update of kind for the input. Its Time is left for
// the publisher.
func (i Input) Update(kind string) Update {
	return Update{Type: kind, MessageID: i.MessageID, Text: i.Text, From: i.From, FromLabel: i.FromLabel, FromName: i.FromName, Images: i.Images, Reports: i.Reports, ShellCompletion: i.ShellCompletion}
}

// Image is an image attached to a prompt or returned by a tool, stored under
// its ID. Its type is PNG, JPEG, GIF, or WebP, taken from its bytes. It
// marshals as its ID, so updates and snapshots carry the IDs of the data the
// harness writes or reads, and it unmarshals from its ID alone.
type Image struct {
	ID       string
	MimeType string
	Data     []byte
}

// imageTypes are the image types Ox takes.
var imageTypes = []string{"image/png", "image/jpeg", "image/gif", "image/webp"}

// IsImageType reports whether mimeType is one of the image types Ox takes:
// PNG, JPEG, GIF, or WebP.
func IsImageType(mimeType string) bool {
	return slices.Contains(imageTypes, mimeType)
}

// NewImage returns data as an Image without an ID, typed from its first 512
// bytes, or false unless it is a PNG, JPEG, GIF, or WebP image.
func NewImage(data []byte) (Image, bool) {
	mimeType := http.DetectContentType(data)
	if !IsImageType(mimeType) {
		return Image{}, false
	}
	return Image{MimeType: mimeType, Data: data}, true
}

func (i Image) MarshalJSON() ([]byte, error) {
	return json.Marshal(i.ID)
}

func (i *Image) UnmarshalJSON(data []byte) error {
	*i = Image{}
	return json.Unmarshal(data, &i.ID)
}

type Approval struct {
	RequestID string          `json:"request_id"`
	ToolName  string          `json:"-"`
	Request   json.RawMessage `json:"request"`
}

// ApprovalResponse is the user's answer to an approval: Allow or Deny. Each
// encodes as the protocol's response.
type ApprovalResponse interface{ approvalResponse() }

// Allow runs the call with UpdatedInput, a JSON object. Harnesses that
// accept nil use the input as the model wrote it.
type Allow struct{ UpdatedInput json.RawMessage }

// Deny answers the call with the user's message.
type Deny struct{ Message string }

func (Allow) approvalResponse() {}
func (Deny) approvalResponse()  {}

func (a Allow) MarshalJSON() ([]byte, error) {
	return json.Marshal(struct {
		Behavior     string          `json:"behavior"`
		UpdatedInput json.RawMessage `json:"updatedInput,omitempty"`
	}{"allow", a.UpdatedInput})
}

func (d Deny) MarshalJSON() ([]byte, error) {
	return json.Marshal(struct {
		Behavior string `json:"behavior"`
		Message  string `json:"message"`
	}{"deny", d.Message})
}

// ParseApprovalResponse reads one JSON object holding behavior allow with an
// optional object updatedInput, or behavior deny with an optional string
// message, and nothing else.
func ParseApprovalResponse(raw json.RawMessage) (ApprovalResponse, error) {
	invalid := errors.New("response must be an allow or deny permission response")
	var response struct {
		Behavior     string          `json:"behavior"`
		UpdatedInput json.RawMessage `json:"updatedInput"`
		Message      json.RawMessage `json:"message"`
	}
	if jsonv2.Unmarshal(raw, &response, jsonv2.RejectUnknownMembers(true)) != nil {
		return nil, invalid
	}
	switch {
	case response.Behavior == "allow" && response.Message == nil &&
		(response.UpdatedInput == nil || response.UpdatedInput[0] == '{'):
		return Allow{response.UpdatedInput}, nil
	case response.Behavior == "deny" && response.UpdatedInput == nil:
		var deny Deny
		if response.Message != nil && (response.Message[0] != '"' || json.Unmarshal(response.Message, &deny.Message) != nil) {
			return nil, invalid
		}
		return deny, nil
	}
	return nil, invalid
}
