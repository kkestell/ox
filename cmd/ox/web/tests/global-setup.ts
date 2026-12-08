import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { root } from "./oxd.ts";

// globalSetup builds the current client and the ox relay that embeds it, and
// passes the relay's path to the workers in OX_RELAY.
export default function globalSetup() {
  execFileSync("make", ["build-web"], { cwd: root, stdio: "inherit" });
  const folder = mkdtempSync(join(tmpdir(), "ox-playwright."));
  const ox = join(folder, "ox");
  execFileSync("go", ["build", "-o", ox, "./cmd/ox"], { cwd: root, stdio: "inherit" });
  process.env.OX_RELAY = ox;
  return () => rmSync(folder, { recursive: true, force: true });
}
