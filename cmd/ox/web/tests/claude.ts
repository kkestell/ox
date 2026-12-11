import { execFileSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { expect, type TestInfo } from "@playwright/test";

// One byte releases one step in this test's local Claude process.
export async function advance(info: TestInfo) {
  await expect.poll(() => existsSync(info.outputPath("step.ready"))).toBe(true);
  await writeFile(info.outputPath("step.fifo"), "x", { flag: "r+" });
}

export function claudeScript(info: TestInfo, body: string): string {
  const path = info.outputPath("claude");
  const fifo = info.outputPath("step.fifo");
  execFileSync("mkfifo", [fifo]);
  writeFileSync(
    path,
    `#!/usr/bin/env python3
import json, os, socket, sys

def receive():
    return json.loads(input())

def emit(message):
    print(json.dumps(message), flush=True)

def take(prompt=None):
    emit({"type": "command_lifecycle", "state": "started", "command_uuid": (prompt or receive())["uuid"]})

if "--safe-mode" in sys.argv:
    init = receive()
    model = {"value": "claude-sonnet-5-5", "supportsEffort": True, "supportedEffortLevels": ["medium"]}
    emit({"type": "control_response", "response": {"subtype": "success", "request_id": init["request_id"], "response": {"models": [model]}}})
    sys.exit()

def mcp():
    env = json.loads(sys.argv[sys.argv.index("--mcp-config") + 1])["mcpServers"]["ox"]["env"]
    conn = socket.socket(socket.AF_UNIX)
    conn.connect(env["OX_SOCKET"])
    stream = conn.makefile("rwb")
    def call(method, params):
        stream.write((json.dumps({"jsonrpc":"2.0", "id":1, "method":method, "params":params}) + "\\n").encode())
        stream.flush()
        for line in stream:
            msg = json.loads(line)
            if msg.get("id") == 1:
                assert "error" not in msg, msg
                return msg["result"]
        raise RuntimeError("daemon disconnected")
    call("mcp/attach", {"session_id":env["OX_SESSION_ID"], "run_id":env["OX_RUN_ID"]})
    return call

call = None
def tool(name, arguments):
    global call
    if call is None:
        call = mcp()
    return call("tools/call", {"name":name, "arguments":arguments})

gate = os.open(${JSON.stringify(fifo)}, os.O_RDWR)
open(${JSON.stringify(info.outputPath("step.ready"))}, "w").close()
def step():
    os.read(gate, 1)

init = receive()
emit({"type": "control_response", "response": {"subtype": "success", "request_id": init["request_id"]}})
${body}
for _ in sys.stdin:
    pass
`,
    { mode: 0o755 },
  );
  return path;
}
