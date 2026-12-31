import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

/** How an agent runs the tool server that oxd gave it. */
export type ToolServer = { command: string; args: string[] };

/** Runs `server`, and returns its answer to a request, as an agent gets it. */
export async function askTools(
  { command, args }: ToolServer,
  method: string,
  params: object,
) {
  const server = spawn(command, args, { stdio: ["pipe", "pipe", "inherit"] });
  const hello = {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "agent", version: "1" },
  };
  const requests = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: hello },
    { jsonrpc: "2.0", id: 2, method, params },
  ];
  for (const request of requests) {
    server.stdin.write(`${JSON.stringify(request)}\n`);
  }
  try {
    for await (const line of createInterface({ input: server.stdout })) {
      const answer = JSON.parse(line) as { id: number };
      if (answer.id === 2) return answer as unknown;
    }
  } finally {
    // The server ends with its input.
    server.stdin.end();
  }
  throw new Error(`The tool server didn't answer ${method}`);
}
