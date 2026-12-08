import { type ChildProcess, spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { test as base } from "@playwright/test";

export { expect } from "@playwright/test";

export const root = resolve(import.meta.dirname, "../../../..");

// Scene is a scene as docs/dev/documentation.md describes, written onto
// docs/screenshots/_base.json.
export type Scene = Record<string, unknown>;

// test is Playwright's test with a stand-in oxd serving the test's scene and
// baseURL set to the ox relay in front of it.
export const test = base.extend<{ scene: Scene; oxd: string }>({
  scene: [{}, { option: true }],
  oxd: async ({ scene }, use, testInfo) => {
    const path = testInfo.outputPath("scene.json");
    writeFileSync(path, JSON.stringify({ ...scene, base: join(root, "docs/screenshots/_base.json") }));
    const stand = spawn(join(root, "scripts/screenshots.py"), ["serve", path], {
      stdio: ["ignore", "pipe", "inherit"],
    });
    try {
      const socket = (await line(stand, "oxd: ")).slice("oxd: ".length);
      const relay = spawn(
        process.env.OX_RELAY!,
        ["-socket", socket, "-config", join(dirname(socket), "config.json"), "-web-address", "127.0.0.1:0"],
        { stdio: ["ignore", "pipe", "inherit"] },
      );
      try {
        await use(await line(relay, "http://"));
      } finally {
        await stop(relay);
      }
    } finally {
      await stop(stand);
    }
  },
  baseURL: async ({ oxd }, use) => use(oxd),
});

// line returns the first line child prints that starts with prefix, and
// fails if it exits first.
async function line(child: ChildProcess, prefix: string): Promise<string> {
  for await (const text of createInterface({ input: child.stdout! })) {
    if (text.startsWith(prefix)) return text;
  }
  throw new Error(`${child.spawnfile} exited without printing ${prefix}`);
}

async function stop(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((resolve) => child.once("exit", resolve));
  child.kill();
  await exited;
}
