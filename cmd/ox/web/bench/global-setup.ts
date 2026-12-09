import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import globalSetup from "../tests/global-setup.ts";
import { root } from "../tests/oxd.ts";

export default function setup() {
  const cleanup = globalSetup();
  try {
    const dist = join(dirname(process.env.OX_RELAY!), "profiling");
    execFileSync("npm", ["exec", "--", "vite", "build", "--config", "bench/vite.config.ts", "--outDir", dist], {
      cwd: join(root, "cmd/ox/web"),
      stdio: "inherit",
      timeout: 120_000,
    });
    process.env.OX_PROFILE_DIST = dist;
    return cleanup;
  } catch (error) {
    cleanup();
    throw error;
  }
}
