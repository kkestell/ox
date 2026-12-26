// Serves the page and relays each of its WebSockets to an oxd connection of its
// own. The page speaks oxd's protocol there; this only moves lines. It also
// serves the images of messages, each over another oxd connection, so none
// holds up a page's.

import { connect, type Socket } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { type BunRequest, type HTMLBundle, type Server, serve } from "bun";
import { imagePath, sharingPath, socketPath } from "../shared/api";
import { mediaType } from "../shared/images";
import { type RequestBody, type Response as Reply } from "../shared/oxd";
import { Sharer } from "./sharing";

/** The directory of oxd's socket, as `Paths::from_env` in `crates/ox-protocol` finds it. */
export function stateDirectory(env: NodeJS.ProcessEnv) {
  return env["OX_STATE_DIR"] || join(homedir(), ".local/state/ox");
}

/** Whether `request` reached this server by its own name, not a rebound DNS name. */
function acceptsHost(request: Request, { host, port }: URL) {
  const asked = request.headers.get("host");
  return asked === host || asked === `localhost:${port}`;
}

/**
 * Whether the page this server serves sent `request`. Any site can reach a
 * local port, and oxd runs what it is told.
 */
function acceptsOrigin(request: Request, url: URL) {
  // A matching Origin and Host alone would also accept a rebound DNS name.
  const origin = `http://${request.headers.get("host")}`;
  return acceptsHost(request, url) && request.headers.get("origin") === origin;
}

/** The one reply of the oxd at `path` to `body`, or nothing if it closes first. */
async function ask(path: string, body: RequestBody) {
  const oxd = connect(path);
  // oxd closes a connection once it has answered all it was sent.
  oxd.end(`${JSON.stringify({ id: 1, ...body })}\n`);
  const reply = await text(oxd);
  return reply ? (JSON.parse(reply) as Reply) : undefined;
}

type Relay = { oxd: Socket | null };

/**
 * Serves `page` on this computer, and at the address the user shares it at.
 * `state` is the directory of oxd's socket.
 */
export function startServer({
  state,
  page,
  port,
}: {
  state: string;
  page: HTMLBundle;
  port?: number;
}) {
  const oxd = join(state, "oxd.sock");
  const local = serveAt("127.0.0.1", port, page, oxd, () => sharer);
  const sharer: Sharer = new Sharer(join(state, "shared-address"), (address) =>
    serveAt(address, local.port, page, oxd, () => sharer),
  );
  return {
    url: local.url,
    async stop() {
      sharer.stop();
      await local.stop(true);
    },
  };
}

/**
 * Serves `page` at `hostname`, an address of this computer, and answers only
 * requests made to it by that name. Whoever reaches it can do all that the
 * user can in Ox.
 */
function serveAt(
  hostname: string,
  port: number | undefined,
  page: HTMLBundle,
  path: string,
  sharer: () => Sharer,
) {
  return serve({
    hostname,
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
        if (server.upgrade(request, { data: { oxd: null } })) return;
        return new Response("WebSocket upgrade required", { status: 426 });
      },
      [sharingPath]: {
        GET: (request: Request, server: Server<Relay>) =>
          acceptsHost(request, server.url)
            ? Response.json(sharer().sharing)
            : new Response("Forbidden", { status: 403 }),
        POST: async (request: Request, server: Server<Relay>) => {
          if (!acceptsOrigin(request, server.url)) {
            return new Response("Forbidden", { status: 403 });
          }
          sharer().share((await request.text()) || null);
          return Response.json(sharer().sharing);
        },
      },
      // An image element's request has no Origin. Another site's page can guess
      // no image's ID, nor read what it shows.
      [`${imagePath}/:id`]: async (
        request: BunRequest<`${typeof imagePath}/:id`>,
        server: Server<Relay>,
      ) => {
        if (!acceptsHost(request, server.url)) {
          return new Response("Forbidden", { status: 403 });
        }
        const image = request.params.id;
        const reply = await ask(path, { type: "read_image", image });
        if (reply?.type !== "image") {
          return new Response("No such image", { status: 404 });
        }
        const bytes = Uint8Array.fromBase64(reply.data);
        return new Response(bytes, {
          headers: {
            "Content-Type": mediaType(bytes) ?? "application/octet-stream",
          },
        });
      },
    },
    websocket: {
      data: {} as Relay,
      open(ws) {
        const oxd = connect(path);
        ws.data.oxd = oxd;
        oxd.setEncoding("utf8");
        let partial = "";
        oxd.on("data", (chunk) => {
          // Only what is new: a line with an image takes many chunks.
          const lines = String(chunk).split("\n");
          lines[0] = partial + (lines[0] ?? "");
          partial = lines.pop() ?? "";
          for (const line of lines) {
            // Past its limit Bun drops messages, so stop reading until it drains.
            if (ws.send(line) === -1) oxd.pause();
          }
        });
        // `close` follows, and the page tries again.
        oxd.on("error", (error) => console.error(`oxd: ${error.message}`));
        oxd.on("close", () => ws.close());
      },
      drain(ws) {
        ws.data.oxd?.resume();
      },
      message(ws, frame) {
        ws.data.oxd?.write(`${String(frame)}\n`);
      },
      close(ws) {
        ws.data.oxd?.destroy();
      },
    },
  });
}
