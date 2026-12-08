package pi

import (
	"encoding/json"
	"fmt"
	"os/exec"
	"path/filepath"
	"testing"
)

// driver loads the extension at its first argument with a stand-in for Pi's
// API, runs fn with the registered tool and event handlers, and prints fn's
// result as JSON.
const driver = `
import { pathToFileURL } from "node:url"
import assert from "node:assert/strict"
const { default: extension } = await import(pathToFileURL(process.argv[1]))
let tool
const handlers = {}
extension({ registerMcpServer() {}, registerTool: (t) => (tool = t), on: (name, h) => (handlers[name] = h) })
const fn = %s
console.log(JSON.stringify(await fn(tool, handlers.tool_call, handlers)))
`

// runExtension runs fn, a JavaScript async function of the extension's tool
// and event handlers, in Node, and decodes its result into v.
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

// Each OpenAI request drops the summary but preserves reasoning effort. A
// transient reminder is due on the first request and after 15 seconds without
// visible text; only nonblank text resets the timer.
func TestProgressReminders(t *testing.T) {
	var ok bool
	runExtension(t, `async (_, __, handlers) => {
		let now = 0
		Object.defineProperty(performance, "now", { value: () => now })
		const payload = { input: [{ role: "user", content: "task" }], reasoning: { effort: "high", summary: "auto" }, include: ["reasoning.encrypted_content"] }
		const request = (provider = "openai", body = payload) => handlers.before_provider_request({ payload: body }, { model: { provider } })
		const check = (due, provider) => {
			const result = request(provider)
			assert.deepEqual(result.reasoning, { effort: "high" })
			assert.deepEqual(result.include, payload.include)
			assert.deepEqual(result.input.slice(0, 1), payload.input)
			assert.equal(result.input.length, due ? 2 : 1)
			if (due) {
				assert.equal(result.input[1].role, "developer")
				assert.match(result.input[1].content, /progress update is due/)
			}
		}
		const delta = (type, delta) => handlers.message_update({ assistantMessageEvent: { type, delta } })
		handlers.agent_start()
		check(true)
		check(true, "openai-codex")
		delta("text_delta", "starting")
		now = 14999
		check(false)
		delta("thinking_delta", "thinking")
		delta("text_delta", " ")
		now = 15000
		check(true)
		delta("text_delta", "found something")
		check(false)
		handlers.agent_start()
		check(true)
		assert.equal(request("anthropic"), undefined)
		assert.equal(request("openrouter"), undefined)
		assert.equal(request("openai", { input: [] }), undefined)
		assert.deepEqual(payload.reasoning, { effort: "high", summary: "auto" })
		assert.equal(payload.input.length, 1)
		return true
	}`, &ok)
	if !ok {
		t.Fatal("progress checks did not run")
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
