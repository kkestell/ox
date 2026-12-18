package pi

import (
	"encoding/json"
	"fmt"
	"os/exec"
	"path/filepath"
	"testing"
)

// driver loads the extension at its first argument with a stand-in for Pi's
// API, runs fn with the registered tool, event handlers, and a function that
// emits on the event bus, and prints fn's result as JSON.
const driver = `
import { pathToFileURL } from "node:url"
const { default: extension } = await import(pathToFileURL(process.argv[1]))
let tool
const handlers = {}
const listeners = {}
const events = { on: (name, h) => (listeners[name] = h) }
extension({ registerMcpServer() {}, registerTool: (t) => (tool = t), on: (name, h) => (handlers[name] = h), events })
const emit = (name, data) => listeners[name]?.(data)
const fn = %s
console.log(JSON.stringify(await fn(tool, handlers.tool_call, handlers, emit)))
`

// runExtension runs fn, a JavaScript async function of the extension's tool,
// tool_call handler, event handlers, and emit function, in Node, and decodes
// its result into v.
func runExtension(t *testing.T, fn string, v any) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "ox.js")
	if err := WriteExtension(path); err != nil {
		t.Fatal(err)
	}
	out, err := exec.Command("node", "--input-type=module", "-e", fmt.Sprintf(driver, fn), path).CombinedOutput()
	if err != nil {
		t.Fatalf("node: %v\n%s", err, out)
	}
	if err := json.Unmarshal(out, v); err != nil {
		t.Fatalf("%s: %v", out, err)
	}
}

// AskUserQuestion's result is Claude Code's text for the answers it carries:
// option labels, free text, or none.
func TestAskUserQuestionResult(t *testing.T) {
	var results []string
	runExtension(t, `async (tool) => {
		const questions = [
			{ question: "Color?", header: "Color", multiSelect: false, options: [{ label: "Red", description: "" }, { label: "Blue", description: "" }] },
			{ question: "Parts?", header: "Parts", multiSelect: true, options: [{ label: "A", description: "" }, { label: "B", description: "" }] },
		]
		const results = []
		for (const answers of [{ "Color?": "Red", "Parts?": "A, B" }, { "Color?": "Green" }, undefined]) {
			const result = await tool.execute("id", { questions, answers })
			results.push(result.content[0].text)
		}
		return results
	}`, &results)
	want := []string{
		`Your questions have been answered: "Color?"="Red", "Parts?"="A, B". You can now continue with these answers in mind.`,
		`The user answered: "Color?"="Green". Read the answers carefully — they may request clarification, changes, or that you not proceed — and follow what they actually say.`,
		`The user did not answer the questions.`,
	}
	if len(results) != len(want) {
		t.Fatalf("results %q", results)
	}
	for i := range want {
		if results[i] != want[i] {
			t.Errorf("result %d is %q, want %q", i, results[i], want[i])
		}
	}
}

// An allow's updatedInput replaces the call's input, an allow without one
// leaves it, and a deny blocks the call with the user's message.
func TestToolCallAnswers(t *testing.T) {
	var got []struct {
		Input  map[string]any `json:"input"`
		Result map[string]any `json:"result"`
	}
	runExtension(t, `async (_, onToolCall) => {
		const answers = ['{"behavior":"allow","updatedInput":{"b":2}}', '{"behavior":"allow"}', '{"behavior":"deny","message":"no"}']
		const got = []
		for (const answer of answers) {
			const event = { toolName: "t", toolCallId: "c", input: { a: 1 } }
			const result = await onToolCall(event, { ui: { input: async () => answer } })
			got.push({ input: event.input, result: result ?? null })
		}
		return got
	}`, &got)
	if len(got) != 3 {
		t.Fatalf("got %+v", got)
	}
	if b, ok := got[0].Input["b"]; len(got[0].Input) != 1 || !ok || b != 2.0 || got[0].Result != nil {
		t.Errorf("allow with updatedInput: %+v", got[0])
	}
	if a, ok := got[1].Input["a"]; len(got[1].Input) != 1 || !ok || a != 1.0 || got[1].Result != nil {
		t.Errorf("allow: %+v", got[1])
	}
	if got[2].Result["block"] != true || got[2].Result["reason"] != "The user denied this tool call: no" {
		t.Errorf("deny: %+v", got[2])
	}
}

func TestCompletedStepWaitsForOx(t *testing.T) {
	var ok bool
	runExtension(t, `async (_, __, {turn_end}) => {
		const gate = Promise.withResolvers(); let finished = false, calls = 0;
		const signal = new AbortController().signal;
		const ctx = {signal, ui:{input(title, _, opts) {
			if (title !== 'ox:next-input' || opts.signal !== signal) throw Error(title);
			calls++; return gate.promise;
		}}};
		await turn_end({outcome:'aborted'}, ctx);
		const held = turn_end({outcome:'completed'}, ctx).then(() => {finished=true});
		await Promise.resolve(); if (finished || calls !== 1) return false;
		gate.resolve(); await held; return finished;
	}`, &ok)
	if !ok {
		t.Fatal("completed step did not wait for its reply")
	}
}

// A ready status event of pi-subscription-usage reaches the current session's
// status entry ox:usage as JSON; an unavailable one is dropped.
func TestUsageForwarded(t *testing.T) {
	var got [][2]string
	runExtension(t, `async (_, __, handlers, emit) => {
		const got = []
		const ui = { setStatus: (key, text) => got.push([key, text]) }
		handlers.session_start({}, { ui })
		emit("subscription-usage/status/v1", { v: 1, status: "unavailable" })
		emit("subscription-usage/status/v1", { v: 1, status: "ready", windows: [] })
		return got
	}`, &got)
	want := [][2]string{{"ox:usage", `{"v":1,"status":"ready","windows":[]}`}}
	if len(got) != 1 || got[0] != want[0] {
		t.Fatalf("got %q, want %q", got, want)
	}
}
