// globalSetup builds the web client and the binaries, with the race
// detector, into a temporary directory that services.ts runs them from.
// OX_SCREENSHOTS builds oxd with the scene player. It also reserves the run's
// block of relay ports.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// The relays serve on ports below the range the OS hands out for outgoing
// connections and port 0, so no connection takes a relay's port while the
// relay restarts. A run holds the first port of its block, OX_E2E_PORTS, for
// its whole run, so concurrent runs in other worktrees take other blocks.
const firstBlock = 20000;
const blockSize = 100;
const blocks = 120;

async function reservePorts(): Promise<Server> {
  for (let block = 0; block < blocks; block++) {
    const port = firstBlock + block * blockSize;
    const server = createServer();
    const listening = await new Promise<boolean>((resolve) => {
      server.once("error", () => resolve(false));
      server.listen(port, "127.0.0.1", () => resolve(true));
    });
    if (listening) {
      process.env.OX_E2E_PORTS = String(port);
      return server;
    }
  }
  throw new Error("every block of e2e relay ports is in use");
}

export default async function globalSetup() {
  const ports = await reservePorts();
  const root = resolve(import.meta.dirname, "../../../..");
  const bin = mkdtempSync(join(tmpdir(), "ox-e2e-bin-"));
  execFileSync("npm", ["run", "build"], { cwd: join(root, "cmd/ox/web"), stdio: "inherit" });
  const tags = process.env.OX_SCREENSHOTS ? ["-tags=screenshots"] : [];
  execFileSync(
    "go",
    ["build", "-race", ...tags, "-o", `${bin}/`, "./cmd/ox", "./cmd/ox-mcp", "./cmd/oxd", "./cmd/ur"],
    {
      cwd: root,
      stdio: "inherit",
    },
  );
  process.env.OX_E2E_BIN = bin;
  return () => {
    ports.close();
    rmSync(bin, { recursive: true, force: true });
  };
}
