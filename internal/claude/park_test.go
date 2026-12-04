package claude

import (
	"bytes"
	"encoding/json"
	"slices"
	"strings"
	"testing"

	"github.com/kkestell/ox/internal/agent"
)

func TestParkableFollowsActivity(t *testing.T) {
	a, input, _ := testAgent()
	if !a.Parkable() {
		t.Fatal("an idle agent is not parkable")
	}
	output(t, a, `{"type":"system","subtype":"background_tasks_changed","tasks":[{"task_id":"b1"}]}`)
	if a.Parkable() {
		t.Fatal("a background task left the agent parkable")
	}
	output(t, a, `{"type":"system","subtype":"background_tasks_changed","tasks":[]}`)
	if !a.Parkable() {
		t.Fatal("a finished background task kept the agent from parking")
	}

	var initialize struct {
		Hooks struct {
			Stop []struct {
				HookCallbackIDs []string `json:"hookCallbackIds"`
			}
		}
	}
	if err := json.Unmarshal([]byte(initializeRequest), &initialize); err != nil || len(initialize.Hooks.Stop) == 0 || len(initialize.Hooks.Stop[0].HookCallbackIDs) == 0 {
		t.Fatalf("initialize declares no Stop hook: %v, %+v", err, initialize)
	}
	callbackID := initialize.Hooks.Stop[0].HookCallbackIDs[0]
	stop := func(crons string) {
		output(t, a, `{"type":"control_request","request_id":"hook","request":{"subtype":"hook_callback","callback_id":"`+callbackID+`","input":{"hook_event_name":"Stop","session_crons":`+crons+`}}}`)
	}
	stop(`[{"id":"b2286d1a","schedule":"45 9 * * *","recurring":false,"prompt":"tick"}]`)
	if a.Parkable() {
		t.Fatal("a pending schedule left the agent parkable")
	}
	if !strings.Contains(input.String(), `"request_id":"hook"`) {
		t.Fatalf("Stop hook was not answered: %s", input)
	}
	stop(`[]`)
	if !a.Parkable() {
		t.Fatal("an empty schedule list kept the agent from parking")
	}
}

// A turn that ends by interrupt or error sends no Stop hook, so the schedules
// reported before it still count, and a scheduling tool call in it counts
// until the next Stop hook.
func TestTurnWithoutStopHookKeepsSchedules(t *testing.T) {
	stop := func(a *Agent, crons string) {
		output(t, a, `{"type":"control_request","request_id":"hook","request":{"subtype":"hook_callback","callback_id":"stop","input":{"hook_event_name":"Stop","session_crons":`+crons+`}}}`)
	}
	failedTurn := func(a *Agent, assistant string) {
		output(t, a, `{"type":"system","subtype":"session_state_changed","state":"running"}`)
		if assistant != "" {
			output(t, a, assistant)
		}
		output(t, a, `{"type":"result","subtype":"error_during_execution","is_error":true}`)
		output(t, a, `{"type":"system","subtype":"session_state_changed","state":"idle"}`)
	}

	earlier, _, _ := testAgent()
	stop(earlier, `[{"id":"c1","schedule":"*/30 * * * *","recurring":true,"prompt":"tick"}]`)
	failedTurn(earlier, "")
	if earlier.Parkable() {
		t.Fatal("a failed turn forgot the schedules from the last completed turn")
	}

	during, _, _ := testAgent()
	failedTurn(during, `{"type":"assistant","parent_tool_use_id":"toolu_agent","message":{"content":[{"type":"tool_use","id":"toolu_1","name":"ScheduleWakeup","input":{"delaySeconds":600}}]}}`)
	if during.Parkable() {
		t.Fatal("a scheduling tool call in a failed turn left the agent parkable")
	}
	stop(during, `[]`)
	if !during.Parkable() {
		t.Fatal("the next Stop hook did not settle the scheduling tool call")
	}

	deleted, _, _ := testAgent()
	failedTurn(deleted, `{"type":"assistant","message":{"content":[{"type":"tool_use","id":"toolu_1","name":"CronDelete","input":{"id":"c1"}}]}}`)
	if !deleted.Parkable() {
		t.Fatal("a CronDelete call in a failed turn kept a fresh agent from parking")
	}
}

// Claude restores only the jobs of main-thread CronCreate calls, so a resumed
// agent waits for a Stop report only when the session's history has one.
func TestResumeHoldsSchedulesOnlyAfterCronCreate(t *testing.T) {
	resumed := func(toolNames ...string) *Agent {
		a := newAgent(newWriter(new(bytes.Buffer)), make(chan agent.Event), make(chan struct{}), nil, agent.Options{
			Resume: "conversation", CronCreated: slices.Contains(toolNames, "CronCreate"),
			OnUpdate: func(agent.Update) {}, OnConfigured: func(agent.Settings) {}, OnError: func(err error) { panic(err) },
		})
		a.Handle(initialized)
		return a
	}
	failedTurn := func(a *Agent) {
		state(t, a, "running")
		output(t, a, `{"type":"result","subtype":"error_during_execution","is_error":true}`)
		state(t, a, "idle")
	}

	unscheduled := resumed("Bash", "ScheduleWakeup")
	if !unscheduled.Parkable() {
		t.Fatal("a resumed agent whose history has no CronCreate call is not parkable")
	}
	failedTurn(unscheduled)
	if !unscheduled.Parkable() {
		t.Fatal("a failed turn kept a resumed agent without CronCreate calls from parking")
	}

	scheduled := resumed("Bash", "CronCreate")
	if scheduled.Parkable() {
		t.Fatal("a resumed agent whose history has a CronCreate call is parkable before a Stop report")
	}
	failedTurn(scheduled)
	if scheduled.Parkable() {
		t.Fatal("a failed turn settled the restored schedules")
	}
	output(t, scheduled, `{"type":"control_request","request_id":"hook","request":{"subtype":"hook_callback","callback_id":"stop","input":{"hook_event_name":"Stop","session_crons":[]}}}`)
	if !scheduled.Parkable() {
		t.Fatal("a Stop report with no schedules kept the resumed agent from parking")
	}
}

// A command the decision model is judging keeps the agent from parking until
// it is settled.
func TestJudgingIsNotParkable(t *testing.T) {
	a, _, _ := testAgent()
	inAuto(t, a, &decisions{hold: true})
	output(t, a, `{"type":"control_request","request_id":"judged","request":{"subtype":"can_use_tool","tool_name":"Bash","input":{"command":"rm -rf build"}}}`)
	if a.Parkable() {
		t.Fatal("a judged command left the agent parkable")
	}
	output(t, a, `{"type":"control_cancel_request","request_id":"judged"}`)
	a.Handle(<-a.events)
	if !a.Parkable() {
		t.Fatal("a withdrawn judgment kept the agent from parking")
	}
}
