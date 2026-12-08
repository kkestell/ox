// Services runs oxd and the ox relay for a test, on a temporary socket,
// database, and port, from the binaries in OX_E2E_BIN.
import { type ChildProcess, spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

// stopProcess sends child signal unless it has exited, and waits for its
// exit. An exit with status 0, on signal, or with status 128 plus its number,
// as a process that handles the signal exits, resolves; any other rejects,
// such as the status 66 of a race report.
async function stopProcess(child: ChildProcess, signal: NodeJS.Signals = "SIGTERM") {
  if (child.exitCode === null && child.signalCode === null) {
    const exited = new Promise((resolve) => child.once("exit", resolve));
    child.kill(signal);
    await exited;
  }
  const { exitCode, signalCode } = child;
  if (exitCode === 0 || signalCode === signal) return;
  if (exitCode !== null && exitCode > 128) return;
  throw new Error(`${child.spawnfile} exited with ${exitCode ?? signalCode}`);
}

const fake = {
  models: [
    {
      id: "echo",
      name: "Echo",
      efforts: [
        { id: "low", name: "Low" },
        { id: "high", name: "High" },
      ],
    },
  ],
};

const claude = {
  models: [{ id: "claude-haiku-5-5", name: "Haiku 5.5", efforts: [{ id: "low", name: "Low" }] }],
  command: "claude",
};

export const fakeConfig = {
  harnesses: { fake },
  defaults: { harness: "fake", model: "echo", effort: "low", permission_mode: "manual" },
  titling: { harness: "fake", model: "echo", effort: "low" },
  max_child_depth: 2,
  auto_park_minutes: 5,
};

export const haikuConfig = {
  harnesses: { claude },
  defaults: { harness: "claude", model: "claude-haiku-5-5", effort: "low", permission_mode: "manual" },
  titling: { harness: "claude", model: "claude-haiku-5-5", effort: "low" },
  max_child_depth: 2,
  auto_park_minutes: 5,
};

export type Services = {
  url: string;
  // socket is oxd's socket.
  socket: string;
  // workspace is an empty directory for the sessions to run in.
  workspace: string;
  // skills is the isolated skill directory the fake harness advertises.
  skills: string;
  // worktrees is the directory oxd makes session worktrees in.
  worktrees: string;
  // callTool calls an MCP tool as session from's Claude does, through an MCP
  // connection to oxd's socket attached to it, and returns the tool's text.
  callTool(from: string, name: string, args: Record<string, string>): Promise<string>;
  // request makes one JSON-RPC request over oxd's socket and returns its
  // result.
  request<T>(method: string, params: object): Promise<T>;
  restartRelay(): Promise<void>;
  // restartDaemon restarts oxd over the same database with config. SIGKILL
  // stops it without its shutdown, as a crash does.
  restartDaemon(config: object, signal?: NodeJS.Signals): Promise<void>;
  stop(): Promise<void>;
};

// startServices starts oxd and a relay that reports its own OS-assigned port.
export async function startServices(config: object): Promise<Services> {
  const bin = process.env.OX_E2E_BIN;
  if (!bin) throw new Error("global-setup.ts did not build ox");
  const dir = mkdtempSync(join(tmpdir(), "ox-e2e-"));
  const workspace = mkdtempSync(join(tmpdir(), "ox-e2e-workspace-"));
  const socket = join(dir, "oxd.sock");
  const database = join(dir, "ox.db");
  const worktrees = join(dir, "worktrees");
  let address = "127.0.0.1:0";
  let url = "";
  // Every configuration the test writes serves the web UI at url.
  const writeConfig = (config: object) =>
    writeFileSync(join(dir, "config.json"), JSON.stringify({ ...config, web_address: address }));
  writeConfig(config);
  // The OpenRouter key stays in memory, so no test reaches the Keychain.
  const env = {
    ...process.env,
    GORACE: "halt_on_error=1",
    OPENROUTER_API_KEY: "stand-in",
    XDG_CONFIG_HOME: join(dir, "config"),
    XDG_DATA_HOME: join(dir, "data"),
    XDG_STATE_HOME: join(dir, "state"),
    XDG_RUNTIME_DIR: dir,
  };

  const startDaemon = () =>
    run(join(bin, "oxd"), [
      `-socket=${socket}`,
      `-db=${database}`,
      `-config=${join(dir, "config.json")}`,
      `-worktrees=${worktrees}`,
      `-ur=${join(dir, "ur")}`,
      `-plugin=${join(dir, "plugin")}`,
      `-pi=${join(dir, "pi", "ox.js")}`,
      `-pairing=${join(dir, "pairing.json")}`,
      "-openrouter-key-env",
      "-fake",
    ]);
  let daemon = startDaemon();
  let relay!: ChildProcess;
  const startRelay = async () => {
    relay = run(
      join(bin, "ox"),
      [`-socket=${socket}`, `-config=${join(dir, "config.json")}`, `-web-address=${address}`],
      true,
    );
    const bound = await relayAddress(relay);
    if (url && url !== bound) throw new Error(`relay changed URL from ${url} to ${bound}`);
    url = bound;
    address = new URL(url).host;
    await waitFor(url, [relay, daemon]);
  };
  function run(command: string, args: string[], pipe = false) {
    const child = spawn(command, args, { env, stdio: ["ignore", pipe ? "pipe" : "inherit", "inherit"] });
    child.on("exit", (code, signal) => {
      // A race report stops oxd with exit status 66.
      if (code) console.error(`${command} exited with status ${code}`);
      else if (signal && signal !== "SIGTERM") console.error(`${command} exited on ${signal}`);
    });
    return child;
  }
  async function cleanup() {
    try {
      const stopped = await Promise.allSettled([...(relay ? [stopProcess(relay)] : []), stopProcess(daemon)]);
      for (const result of stopped) if (result.status === "rejected") throw result.reason;
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(workspace, { recursive: true, force: true });
    }
  }
  try {
    await startRelay();
  } catch (error) {
    await cleanup().catch(() => {});
    throw error;
  }

  return {
    url,
    socket,
    workspace,
    skills: join(dir, "config", "ox", "skills"),
    worktrees,
    callTool: (from, name, args) => callTool(socket, from, name, args),
    request: <T>(method: string, params: object) => request(socket, method, params) as Promise<T>,
    async restartRelay() {
      await stopProcess(relay);
      await startRelay();
    },
    async restartDaemon(config: object, signal: NodeJS.Signals = "SIGTERM") {
      await stopProcess(daemon, signal);
      writeConfig(config);
      daemon = startDaemon();
      await waitFor(url, [relay, daemon]);
    },
    async stop() {
      const exited = daemon.exitCode;
      await cleanup();
      if (exited !== null) throw new Error(`oxd exited during the tests with status ${exited}`);
    },
  };
}

// Readiness comes from the actual child, never from a listener that might
// already occupy the requested port after a restart.
function relayAddress(child: ChildProcess): Promise<string> {
  return new Promise((resolve, reject) => {
    const lines = createInterface({ input: child.stdout! });
    const timer = setTimeout(() => finish(new Error("relay did not report its address")), 10_000);
    const exited = () => finish(new Error("relay exited before reporting its address"));
    const finish = (error?: Error, url?: string) => {
      clearTimeout(timer);
      child.off("exit", exited);
      child.off("error", finish);
      lines.close();
      child.stdout?.resume();
      if (error) reject(error);
      else resolve(url!);
    };
    child.once("exit", exited);
    child.once("error", finish);
    lines.once("line", (line) => {
      if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(line)) finish(new Error(`unexpected relay address: ${line}`));
      else finish(undefined, line);
    });
  });
}

async function callTool(socket: string, from: string, name: string, args: Record<string, string>) {
  const line = await exchange(socket, [
    ["mcp/attach", { session_id: from }],
    ["tools/call", { name, arguments: args }],
  ]);
  const result = line.result as { isError?: boolean; content: { text: string }[] } | undefined;
  if (!result || result.isError) throw new Error(JSON.stringify(line));
  return result.content[0].text;
}

async function request(socket: string, method: string, params: object) {
  const line = await exchange(socket, [[method, params]]);
  if (line.error) throw new Error(`${method}: ${JSON.stringify(line.error)}`);
  return line.result;
}

// exchange sends calls, in order, over one connection to socket, and returns
// the response to the last.
function exchange(socket: string, calls: [string, object][]) {
  return new Promise<{ result?: unknown; error?: unknown }>((resolve, reject) => {
    const connection = createConnection(socket);
    let buffered = "";
    connection.on("data", (data) => {
      buffered += data;
      for (let i = buffered.indexOf("\n"); i >= 0; i = buffered.indexOf("\n")) {
        const line = JSON.parse(buffered.slice(0, i));
        buffered = buffered.slice(i + 1);
        if (line.id !== calls.length) continue;
        connection.end();
        resolve(line);
      }
    });
    connection.on("error", reject);
    calls.forEach(([method, params], i) => {
      connection.write(`${JSON.stringify({ jsonrpc: "2.0", id: i + 1, method, params })}\n`);
    });
  });
}

// waitFor resolves once url serves the page and its relay reaches oxd, and
// fails if either of children, the relay and oxd, exits first.
async function waitFor(url: string, children: ChildProcess[]) {
  for (let i = 0; i < 100; i++) {
    const exited = children.find((child) => child.exitCode !== null);
    if (exited) throw new Error(`${exited.spawnfile} exited with status ${exited.exitCode}`);
    try {
      const controller = new AbortController();
      const response = await fetch(`${url}/events`, { signal: controller.signal });
      controller.abort();
      if (response.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`${url} did not start`);
}
