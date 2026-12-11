import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { root } from "./oxd.ts";

// Workers share binaries, never a scene's writable data.
export default function globalSetup() {
  execFileSync("make", ["build-web"], { cwd: root, stdio: "inherit", timeout: 120_000 });
  const folder = mkdtempSync(join(tmpdir(), "ox-playwright."));
  const ox = join(folder, "ox");
  const cleanup = () => rmSync(folder, { recursive: true, force: true });
  try {
    execFileSync("go", ["build", "-o", ox, "./cmd/ox"], { cwd: root, stdio: "inherit", timeout: 120_000 });
    const server = join(folder, "scene-server");
    execFileSync("go", ["test", "-c", "-o", server, "./internal/server"], {
      cwd: root,
      stdio: "inherit",
      timeout: 120_000,
    });
    process.env.OX_SCENE_SERVER = server;
    process.env.OX_RELAY = ox;
    return cleanup;
  } catch (error) {
    cleanup();
    throw error;
  }
}
