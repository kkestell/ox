import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { test as base, type Page } from "@playwright/test";
import type { Methods } from "../src/protocol.ts";

export { expect } from "@playwright/test";

export const root = resolve(import.meta.dirname, "../../../..");
export type Scene = Record<string, unknown>;
export type Ox = {
  url: string;
  dir: string;
  rpc<M extends keyof Methods>(method: M, params: Methods[M][0]): Promise<Methods[M][1]>;
};

const { catalog } = JSON.parse(readFileSync(join(root, "docs/screenshots/_base.json"), "utf8"));

export const test = base.extend<{ scene: Scene; claude: string; oxd: Ox }>({
  scene: [{}, { option: true }],
  claude: ["", { option: true }],
  oxd: async ({ scene, claude }, use, testInfo) => {
    const path = testInfo.outputPath("scene.json");
    writeFileSync(path, JSON.stringify({ catalog, workspaces: [], ...scene }));
    const relay = process.env.OX_RELAY!;
    const launcher = spawn(
      "python3",
      [
        join(root, "scripts/scene.py"),
        "serve",
        path,
        "--server",
        process.env.OX_SCENE_SERVER!,
        "--relay",
        relay,
        ...(claude ? ["--claude", claude] : []),
      ],
      { stdio: ["pipe", "pipe", "inherit"] },
    );
    const closed = once(launcher, "close");
    try {
      const socket = (await line(launcher, "oxd: ")).slice("oxd: ".length);
      const dir = dirname(socket);
      const ox = spawn(relay, ["-socket", socket, "-config", join(dir, "config.json"), "-web-address", "127.0.0.1:0"], {
        stdio: ["ignore", "pipe", "inherit"],
      });
      const stopped = once(ox, "close");
      try {
        await use({ url: await line(ox, "http://"), dir, rpc: (m, p) => rpc(socket, m, p) });
      } finally {
        ox.kill();
        await stopped;
      }
    } finally {
      launcher.stdin.end();
      await closed;
    }
    if (launcher.exitCode !== 0) throw new Error(`scene launcher exited ${launcher.exitCode}`);
  },
  baseURL: async ({ oxd }, use) => use(oxd.url),
});

async function line(child: ChildProcess, prefix: string): Promise<string> {
  for await (const text of createInterface({ input: child.stdout! })) {
    if (text.startsWith(prefix)) return text;
  }
  throw new Error(`${child.spawnfile} exited without printing ${prefix}`);
}

async function rpc<M extends keyof Methods>(socket: string, method: M, params: Methods[M][0]): Promise<Methods[M][1]> {
  const connection = createConnection(socket);
  try {
    connection.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })}\n`);
    for await (const text of createInterface({ input: connection })) {
      const message = JSON.parse(text);
      if (message.id !== 1) continue;
      if (message.error) throw new Error(`${method}: ${message.error.message}`);
      return message.result;
    }
    throw new Error(`${method}: daemon disconnected`);
  } finally {
    connection.destroy();
  }
}

export async function disconnect(page: Page) {
  await page.route("**/events", (route) => route.abort());
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
}

export async function reconnect(page: Page) {
  await page.unroute("**/events");
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
}
