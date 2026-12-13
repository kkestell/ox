import { type LucideIcon, SquareTerminal } from "lucide-react";
import type { ShellCompletion } from "./protocol.ts";
import { firstLine, type presentTool, type Summary } from "./toolInput.ts";
import type { ToolRow } from "./transcript.ts";

type Status = "waiting" | "running" | "done" | "failed" | "stopped";
type ResultView = { status: Status; detail?: string; output?: string };
export type ToolView = ResultView & {
  label: string;
  icon: LucideIcon;
  summary?: Summary;
  command?: string;
  images?: readonly string[];
};

function termination(kind: "Exit" | "Signal", code: number, stopped: boolean): ResultView {
  return {
    status: stopped ? "stopped" : kind === "Exit" && code === 0 ? "done" : "failed",
    detail: `${stopped ? "Stopped · " : ""}${kind} ${code}`,
  };
}

// Ox's MCP shell result is a process row with a literal output string. Refusals
// and launch errors are plain text instead of process rows.
function shellResult(text: string): ResultView | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!value || typeof value !== "object") return undefined;
  const result = value as Record<string, unknown>;
  if (typeof result.process_id !== "string" || typeof result.command !== "string" || typeof result.output !== "string")
    return undefined;
  const { state, output, exit_code, signal } = result;
  if (state === "background" || state === "stopping")
    return { status: "done", detail: state === "background" ? "Background" : "Stopping", output };
  if (state === "exited" && typeof exit_code === "number")
    return { ...termination("Exit", exit_code, result.stopped === true), output };
  if (state === "signaled" && typeof signal === "number")
    return { ...termination("Signal", signal, result.stopped === true), output };
  return { status: "failed", detail: "Unknown result", output };
}

export function callView(row: ToolRow, presentation: ReturnType<typeof presentTool>, waiting: boolean): ToolView {
  const { label, icon, summary, oxShell } = presentation;
  const base = { label, icon, summary, command: row.input.command };
  const { call } = row;
  if (call.kind === "active") return { ...base, status: waiting ? "waiting" : "running" };
  if (call.kind === "stopped") return { ...base, status: "stopped" };
  const result = oxShell && call.output !== undefined ? shellResult(call.output) : undefined;
  return {
    ...base,
    images: call.images,
    ...(result ?? { status: call.kind, output: call.output }),
  };
}

export function completionView(completion: ShellCompletion): ToolView {
  const { signal, exit_code, command, output, stopped } = completion;
  return {
    label: "Shell completed",
    icon: SquareTerminal,
    summary: { kind: "text", text: firstLine(command) },
    command,
    output,
    ...(signal !== undefined ? termination("Signal", signal, !!stopped) : termination("Exit", exit_code, !!stopped)),
  };
}
