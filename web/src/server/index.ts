// Serves the page and relays each of its WebSockets to a urd connection of its
// own. The page speaks urd's protocol; this only moves lines, and looks up the
// folders a browser cannot see.

import { realpath, stat } from "node:fs/promises";
import { connect, type Socket } from "node:net";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { type HTMLBundle, type Server, serve } from "bun";
import { folderPath, socketPath } from "../shared/api";

/** The socket urd serves, as `Paths::from_env` in `crates/ur-protocol` finds it. */
export function urdSocket(env: NodeJS.ProcessEnv) {
  return join(
    env["UR_STATE_DIR"] || join(homedir(), ".local/state/ur"),
    "urd.sock",
  );
}

/**
 * Whether the page this server serves sent `request`. Any site can reach a
 * local port, and urd runs what it is told.
 */
function acceptsOrigin(request: Request, { host, port }: URL) {
  const asked = request.headers.get("host");
  // A matching Origin and Host alone would also accept a rebound DNS name.
  return (
    (asked === host || asked === `localhost:${port}`) &&
    request.headers.get("origin") === `http://${asked}`
  );
}

type Relay = { urd: Socket | null };

export function startServer({
  urd: path,
  page,
  port,
}: {
  urd: string;
  page: HTMLBundle;
  port?: number;
}) {
  return serve({
    hostname: "127.0.0.1",
    ...(port === undefined ? {} : { port }),
    // Browser hot reloading stays off: with it, Bun's dev server drops CSS
    // module imports (https://github.com/oven-sh/bun/issues/18258).
    development: { hmr: false, console: true },
    routes: {
      "/*": page,
      [socketPath]: (request: Request, server: Server<Relay>) => {
        if (!acceptsOrigin(request, server.url)) {
          return new Response("Forbidden", { status: 403 });
        }
        if (server.upgrade(request, { data: { urd: null } })) return;
        return new Response("WebSocket upgrade required", { status: 426 });
      },
      [folderPath]: {
        POST: async (request: Request, server: Server<Relay>) => {
          if (!acceptsOrigin(request, server.url)) {
            return new Response("Forbidden", { status: 403 });
          }
          const path = resolve(await request.text());
          const info = await stat(path).catch(() => undefined);
          return info?.isDirectory()
            ? new Response(await realpath(path))
            : new Response(`${path} is not a directory`, { status: 404 });
        },
      },
    },
    websocket: {
      data: {} as Relay,
      open(ws) {
        const urd = connect(path);
        ws.data.urd = urd;
        urd.setEncoding("utf8");
        let partial = "";
        urd.on("data", (chunk) => {
          // Only what is new: a line with an image takes many chunks.
          const lines = String(chunk).split("\n");
          lines[0] = partial + (lines[0] ?? "");
          partial = lines.pop() ?? "";
          for (const line of lines) {
            // Past its limit Bun drops messages, so stop reading until it drains.
            if (ws.send(line) === -1) urd.pause();
          }
        });
        // `close` follows, and the page tries again.
        urd.on("error", (error) => console.error(`urd: ${error.message}`));
        urd.on("close", () => ws.close());
      },
      drain(ws) {
        ws.data.urd?.resume();
      },
      message(ws, frame) {
        ws.data.urd?.write(`${String(frame)}\n`);
      },
      close(ws) {
        ws.data.urd?.destroy();
      },
    },
  });
}
