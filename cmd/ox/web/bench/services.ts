// Services runs oxd with the fake harness and the ox relay for the benchmark,
// on a temporary socket, database, and port, from the binaries in bin.
import { type ChildProcess, spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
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

export const fakeConfig = {
  harnesses: {
    fake: {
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
    },
  },
  defaults: { harness: "fake", model: "echo", effort: "low", permission_mode: "manual" },
  titling: { harness: "fake", model: "echo", effort: "low" },
  max_child_depth: 2,
  auto_park_minutes: 5,
};

export type Services = {
  url: string;
  // socket is oxd's socket.
  socket: string;
  // workspace is an empty directory for the sessions to run in.
  workspace: string;
  stop(): Promise<void>;
};

// startServices starts oxd and a relay that reports its own OS-assigned port.
export async function startServices(bin: string, config: object): Promise<Services> {
  const dir = mkdtempSync(join(tmpdir(), "ox-bench-"));
  const workspace = mkdtempSync(join(tmpdir(), "ox-bench-workspace-"));
  const socket = join(dir, "oxd.sock");
  writeFileSync(join(dir, "config.json"), JSON.stringify(config));
  // The OpenRouter key stays in memory, so no run reaches the Keychain.
  const env = {
    ...process.env,
    GORACE: "halt_on_error=1",
    OPENROUTER_API_KEY: "stand-in",
    XDG_CONFIG_HOME: join(dir, "config"),
    XDG_DATA_HOME: join(dir, "data"),
    XDG_STATE_HOME: join(dir, "state"),
    XDG_RUNTIME_DIR: dir,
  };
  const run = (command: string, args: string[], pipe = false) => {
    const child = spawn(command, args, { env, stdio: ["ignore", pipe ? "pipe" : "inherit", "inherit"] });
    child.on("exit", (code, signal) => {
      // A race report stops oxd with exit status 66.
      if (code) console.error(`${command} exited with status ${code}`);
      else if (signal && signal !== "SIGTERM") console.error(`${command} exited on ${signal}`);
    });
    return child;
  };

  const daemon = run(join(bin, "oxd"), [
    `-socket=${socket}`,
    `-db=${join(dir, "ox.db")}`,
    `-config=${join(dir, "config.json")}`,
    `-worktrees=${join(dir, "worktrees")}`,
    `-ur=${join(dir, "ur")}`,
    `-plugin=${join(dir, "plugin")}`,
    `-pi=${join(dir, "pi", "ox.js")}`,
    `-pairing=${join(dir, "pairing.json")}`,
    "-openrouter-key-env",
    "-fake",
  ]);
  let relay: ChildProcess | undefined;
  async function cleanup() {
    try {
      const stopped = await Promise.allSettled([...(relay ? [stopProcess(relay)] : []), stopProcess(daemon)]);
      for (const result of stopped) if (result.status === "rejected") throw result.reason;
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(workspace, { recursive: true, force: true });
    }
  }
  let url: string;
  try {
    relay = run(
      join(bin, "ox"),
      [`-socket=${socket}`, `-config=${join(dir, "config.json")}`, "-web-address=127.0.0.1:0"],
      true,
    );
    url = await relayAddress(relay);
    await waitFor(url, [relay, daemon]);
  } catch (error) {
    await cleanup().catch(() => {});
    throw error;
  }

  return {
    url,
    socket,
    workspace,
    async stop() {
      const exited = daemon.exitCode;
      await cleanup();
      if (exited !== null) throw new Error(`oxd exited during the benchmark with status ${exited}`);
    },
  };
}

// Readiness comes from the actual child, never from a listener that might
// already occupy the requested port.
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
