import { type ChildProcess, spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { test as base } from "@playwright/test";

export { expect } from "@playwright/test";

export const root = resolve(import.meta.dirname, "../../../..");

// Scene is a scene as docs/dev/documentation.md describes, written onto
// docs/screenshots/_base.json.
export type Scene = Record<string, unknown>;

// Ox is the stand-in oxd serving the test's scene and the relay in front of
// it at url. stop stops the stand-in, leaving the relay to serve the page and
// refuse its streams; start starts it again and restarts the relay at the
// same address in front of it. notify sends every connection the
// notification, as oxd would.
export type Ox = {
  url: string;
  stop(): Promise<void>;
  start(): Promise<void>;
  notify(method: string, params: unknown): Promise<void>;
};

// test is Playwright's test with a stand-in oxd serving the test's scene and
// baseURL set to the ox relay in front of it.
export const test = base.extend<{ scene: Scene; oxd: Ox }>({
  scene: [{}, { option: true }],
  oxd: async ({ scene }, use, testInfo) => {
    const path = testInfo.outputPath("scene.json");
    writeFileSync(path, JSON.stringify({ ...scene, base: join(root, "docs/screenshots/_base.json") }));
    let stand: ChildProcess | undefined;
    let relay: ChildProcess | undefined;
    // address is the relay's, chosen by the system on its first start.
    let address = "127.0.0.1:0";
    let socket = "";
    const start = async () => {
      stand = spawn(join(root, "scripts/screenshots.py"), ["legacy", path], { stdio: ["ignore", "pipe", "inherit"] });
      socket = (await line(stand, "oxd: ")).slice("oxd: ".length);
      if (relay) await stop(relay);
      relay = spawn(
        process.env.OX_RELAY!,
        ["-socket", socket, "-config", join(dirname(socket), "config.json"), "-web-address", address],
        { stdio: ["ignore", "pipe", "inherit"] },
      );
      address = (await line(relay, "http://")).slice("http://".length);
    };
    try {
      await start();
      await use({
        url: `http://${address}`,
        stop: async () => {
          if (stand) await stop(stand);
        },
        start,
        notify: (method, params) => standInNotify(socket, method, params),
      });
    } finally {
      if (relay) await stop(relay);
      if (stand) await stop(stand);
    }
  },
  baseURL: async ({ oxd }, use) => use(oxd.url),
});

// line returns the first line child prints that starts with prefix, and
// fails if it exits first.
async function line(child: ChildProcess, prefix: string): Promise<string> {
  for await (const text of createInterface({ input: child.stdout! })) {
    if (text.startsWith(prefix)) return text;
  }
  throw new Error(`${child.spawnfile} exited without printing ${prefix}`);
}

// standInNotify asks the stand-in at socket to send every connection the
// notification, resolving on its reply.
function standInNotify(socket: string, method: string, params: unknown): Promise<void> {
  return new Promise((resolve, reject) => {
    const connection = createConnection(socket);
    const timer = setTimeout(
      () => connection.destroy(new Error("stand-in notification acknowledgment timed out")),
      10_000,
    );
    connection.on("error", reject);
    connection.on("close", () => {
      clearTimeout(timer);
      reject(new Error("stand-in closed before acknowledging notification"));
    });
    connection.write(
      `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "stand-in/notify", params: { method, params } })}\n`,
    );
    // The stand-in's notifications reach this connection too; the reply is
    // the line with the request's ID.
    createInterface({ input: connection }).on("line", (text) => {
      const message = JSON.parse(text);
      if (message.id !== 1) return;
      clearTimeout(timer);
      connection.end();
      if (message.error) reject(new Error(message.error.message));
      else resolve();
    });
  });
}

async function stop(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((resolve) => child.once("exit", resolve));
  child.kill();
  await exited;
}
