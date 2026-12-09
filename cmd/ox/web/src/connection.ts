import { parse, rawJSON, stringify } from "@ungap/raw-json";
import { isKnownNotification, type Methods, type Notification, type WireNotification } from "./protocol.ts";
import { createScheduler } from "./scheduler.ts";

export class RpcError extends Error {
  readonly code: number;
  constructor(message: string, code: number) {
    super(message);
    this.code = code;
  }
}

// Disconnected is a call's failure when the page's connection to oxd, through
// the relay and its event stream, is gone.
export class Disconnected extends Error {}

export type Rpc = <M extends keyof Methods>(method: M, params: Methods[M][0]) => Promise<Methods[M][1]>;

export type Call = { resolve(result: unknown): void; reject(error: Error): void };

type Message =
  | WireNotification
  | { id: number; result: unknown }
  | { id: number; error: { code: number; message: string } };

// Only approval payloads need lossless numeric tokens. Recorded tool inputs
// and ordinary protocol fields keep their usual Number representation.
function parseMessage(line: string): Message {
  const message: Message = JSON.parse(line);
  const approval =
    "method" in message &&
    isKnownNotification(message) &&
    message.method === "session/update" &&
    message.params.type === "approval";
  const snapshot =
    "result" in message &&
    message.result &&
    typeof message.result === "object" &&
    "approvals" in message.result &&
    Array.isArray(message.result.approvals) &&
    message.result.approvals.length;
  if (approval || snapshot) {
    const exact = parse(line, (_key, value, context?: { source?: string }) =>
      typeof value === "number" && context?.source && String(value) !== context.source
        ? rawJSON(context.source)
        : value,
    );
    if (approval && message.params.type === "approval") message.params.request = exact.params.request;
    else if (snapshot && "result" in message)
      Object.assign(message.result as object, { approvals: exact.result.approvals });
  }
  return message;
}

// takeBatch takes from lines the next batch to apply: the notifications up to
// and including the first response to a pending call, which it removes from
// pending and returns as settle. The lines after that response stay queued, so
// the response's callbacks run with every update oxd sent before it applied
// and none sent after.
export function takeBatch(
  lines: string[],
  pending: Map<number, Call>,
): { notifications: Notification[]; settle?: () => void } {
  const notifications: Notification[] = [];
  while (lines.length) {
    const message = parseMessage(lines.shift()!);
    if ("method" in message) {
      if (isKnownNotification(message)) notifications.push(message);
      continue;
    }
    const call = pending.get(message.id);
    if (!call) continue;
    pending.delete(message.id);
    const settle =
      "error" in message
        ? () => call.reject(new RpcError(message.error.message, message.error.code))
        : () => call.resolve(message.result);
    return { notifications, settle };
  }
  return { notifications };
}

// Link is the page's link to oxd: the first connection in flight, open, down
// and retrying, given up after being down too long, or never made.
export type Link = "connecting" | "connected" | "reconnecting" | "lost" | "unreachable";

// giveUpAfter is how long a link may stay down before the page stops
// reopening the stream.
const giveUpAfter = 30_000;

// reopenAfter is how long the page waits to reopen a dropped stream.
const reopenAfter = 1000;

// down is when the link went down, absent until the first connection.
type Stream =
  | { kind: "opening"; source: EventSource; down?: number }
  | { kind: "open"; source: EventSource; connection: string }
  | { kind: "waiting"; timer: ReturnType<typeof setTimeout>; down: number }
  | { kind: "stopped" };

// connect opens the event stream to oxd through the relay and owns its
// lifecycle. On each connection it calls onConnect with an rpc that sends on
// that connection and fails with Disconnected once it ends. A dropped stream
// reopens a second later, until the link has been down for giveUpAfter; a
// first connection that fails is not retried. Returning to a hidden page
// replaces its stream. It reports the link through onLink, and applies oxd's
// lines in batches, once per animation frame while the page is visible,
// through onNotifications.
export function connect(handlers: {
  onConnect(rpc: Rpc): void;
  onNotifications(notifications: Notification[]): void;
  onLink(link: Link): void;
}) {
  const pending = new Map<number, Call>();
  let nextId = 1;
  // lines holds what the stream sent that the page has not yet applied.
  const lines: string[] = [];
  let stream: Stream = { kind: "stopped" };

  const scheduler = createScheduler(() => {
    const { notifications, settle } = takeBatch(lines, pending);
    if (notifications.length) handlers.onNotifications(notifications);
    settle?.();
    if (lines.length) scheduler.schedule();
  });

  // end closes the stream or cancels its reopening, fails its calls, drops
  // the lines it sent that are not yet applied, and returns when the link
  // went down, absent before the first connection.
  const end = (): number | undefined => {
    const down = stream.kind === "open" ? Date.now() : stream.kind === "stopped" ? undefined : stream.down;
    if (stream.kind === "opening" || stream.kind === "open") stream.source.close();
    else if (stream.kind === "waiting") clearTimeout(stream.timer);
    stream = { kind: "stopped" };
    const error = new Disconnected("lost the connection to oxd");
    for (const call of pending.values()) call.reject(error);
    pending.clear();
    lines.length = 0;
    scheduler.cancel();
    return down;
  };

  function open(down?: number) {
    const source = new EventSource("/events");
    stream = { kind: "opening", source, down };
    // A source the page has replaced can still fire: WebKit reconnects one
    // when it restores the page from the back forward cache. Such a source
    // closes itself and leaves the current stream alone.
    const current = () => {
      if ((stream.kind === "opening" || stream.kind === "open") && stream.source === source) return true;
      source.close();
      return false;
    };
    source.addEventListener("connection", (event) => {
      if (!current()) return;
      stream = { kind: "open", source, connection: event.data };
      handlers.onLink("connected");
      handlers.onConnect(send(event.data));
    });
    source.onmessage = (event) => {
      if (!current()) return;
      lines.push(event.data);
      scheduler.schedule();
    };
    source.onerror = () => {
      if (!current()) return;
      const down = end();
      if (down === undefined) return handlers.onLink("unreachable");
      if (Date.now() - down >= giveUpAfter) return handlers.onLink("lost");
      stream = { kind: "waiting", timer: setTimeout(() => open(down), reopenAfter), down };
      handlers.onLink("reconnecting");
    };
  }

  // A page iOS suspended can hold a stream that looks open but is dead, so a
  // page coming to the front opens a fresh one, whose connection reloads what
  // shows. A page restored from the back forward cache also becomes visible.
  document.addEventListener("visibilitychange", () => {
    scheduler.visibilityChanged();
    if (document.visibilityState !== "visible" || stream.kind === "stopped") return;
    open(end());
  });

  open();

  function send(sentOn: string): Rpc {
    return (method, params) => {
      if (stream.kind !== "open" || stream.connection !== sentOn)
        return Promise.reject(new Disconnected("not connected to oxd"));
      const id = nextId++;
      return new Promise((resolve, reject) => {
        const call: Call = { resolve: resolve as (result: unknown) => void, reject };
        pending.set(id, call);
        const fail = (error: Error) => {
          if (pending.delete(id)) reject(error);
        };
        fetch(`/rpc?connection=${encodeURIComponent(sentOn)}`, {
          method: "POST",
          body: stringify({ jsonrpc: "2.0", id, method, params }),
        }).then(
          async (response) => {
            if (response.ok) return;
            if (response.status === 503) return fail(new Disconnected("lost the connection to oxd"));
            fail(new Error((await response.text()).trim() || `${response.status} ${response.statusText}`));
          },
          () => fail(new Disconnected("lost the connection to oxd")),
        );
      });
    };
  }
}
