import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { root } from "./oxd.ts";

// globalSetup builds the current client and the ox relay that embeds it, and
// passes the relay's path to the workers in OX_RELAY.
export default function globalSetup() {
  execFileSync("make", ["build-web"], { cwd: root, stdio: "inherit", timeout: 120_000 });
  const folder = mkdtempSync(join(tmpdir(), "ox-playwright."));
  const ox = join(folder, "ox");
  const cleanup = () => rmSync(folder, { recursive: true, force: true });
  try {
    execFileSync("go", ["build", "-o", ox, "./cmd/ox"], { cwd: root, stdio: "inherit", timeout: 120_000 });
    process.env.OX_RELAY = ox;
    return cleanup;
  } catch (error) {
    cleanup();
    throw error;
  }
}
