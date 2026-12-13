import { expect, it } from "vitest";
import type { ShellCompletion } from "./protocol.ts";
import { presentTool } from "./toolInput.ts";
import { callView, completionView } from "./toolView.ts";
import { emptyTranscript, project } from "./transcript.ts";

const catalog = { server: "ox", names: ["shell"] };
const command = "printf '<literal>\\n'";
const output = "  <literal>\nline 2\n";
const result = {
  process_id: "opaque-id",
  command,
  started_at: "2026-12-10T08:30:00Z",
  output,
};

function view(name: string, text: string, is_error = false) {
  const { rows } = project(emptyTranscript, [
    { type: "tool_use", tool_use_id: "call", tool_name: name, input: { command, description: "Print text" } },
    { type: "tool_result", tool_use_id: "call", result: { text, is_error } },
  ]);
  const row = rows[0];
  if (row.kind !== "tool") throw new Error("expected a tool row");
  return callView(row, presentTool(row.input, catalog), false);
}

it.each([
  [{ state: "background" }, "Background", "done"],
  [{ state: "stopping" }, "Stopping", "done"],
  [{ state: "exited", exit_code: 0 }, "Exit 0", "done"],
  [{ state: "exited", exit_code: 2 }, "Exit 2", "failed"],
  [{ state: "signaled", signal: 9 }, "Signal 9", "failed"],
  [{ state: "signaled", signal: 15, stopped: true }, "Stopped · Signal 15", "stopped"],
  [{ state: "exited", exit_code: 0, stopped: true }, "Stopped · Exit 0", "stopped"],
] as const)("presents an Ox shell process %j as %s", (state, detail, status) => {
  const text = JSON.stringify({ ...result, ...state });
  for (const name of ["mcp__ox__shell", "shell"])
    expect(view(name, text, status === "failed")).toMatchObject({
      label: "Shell",
      summary: { kind: "text", text: "Print text" },
      command,
      detail,
      status,
      output,
    });
});

it("preserves launch errors and literal native shell output", () => {
  expect(view("mcp__ox__shell", "launch refused", true)).toMatchObject({ status: "failed", output: "launch refused" });
  const text = JSON.stringify({ ...result, state: "exited", exit_code: 0 });
  expect(view("Bash", text)).toMatchObject({ output: text, status: "done", label: "Bash" });
});

it.each([
  [{ exit_code: 0 }, "Exit 0", "done"],
  [{ exit_code: 1 }, "Exit 1", "failed"],
  [{ signal: 9 }, "Signal 9", "failed"],
  [{ signal: 15, stopped: true }, "Stopped · Signal 15", "stopped"],
] as const)("presents a detached completion %j as %s", (termination, detail, status) => {
  const completion: ShellCompletion = { ...result, ...termination, command: "first line\nsecond line" };
  expect(completionView(completion)).toMatchObject({
    label: "Shell completed",
    summary: { kind: "text", text: "first line" },
    command: completion.command,
    status,
    detail,
    output,
  });
});
