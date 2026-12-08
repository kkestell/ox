import { parse, rawJSON, stringify } from "@ungap/raw-json";
import type { Methods, Notification } from "./protocol";
import { createScheduler } from "./scheduler.ts";

export class RpcError extends Error {
  code: number;
  constructor(message: string, code: number) {
    super(message);
    this.code = code;
  }
}

export class HttpError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

// Disconnected is a request's failure when the page's connection to oxd,
// through the relay and its event stream, is gone. closed means the relay
// refused the stream, so the page has stopped reconnecting and only a reload
// restores it.
export class Disconnected extends Error {
  readonly closed: boolean;
  constructor(message: string, closed = false) {
    super(message);
    this.closed = closed;
  }
}

export type Rpc = <M extends keyof Methods>(method: M, params: Methods[M][0]) => Promise<Methods[M][1]>;

export type Connection = {
  rpc: Rpc;
  close(): void;
};

export function connect(handlers: {
  // onConnect's rpc sends on the stream that connected, and fails once that
  // stream ends.
  onConnect(rpc: Rpc): void;
  // onNotifications applies a batch of notifications, in order.
  onNotifications(notifications: Notification[]): void;
  onError(error: Error): void;
}): Connection {
  const pending = new Map<number, { resolve(result: unknown): void; reject(error: Error): void }>();
  let nextId = 1;
  // lines holds what the stream sent that the page has not yet applied.
  const lines: string[] = [];
  const scheduler = createScheduler(() => applyLines());

  // The stream's whole lifecycle: waiting holds the timer that reopens a
  // dropped stream, and closed is a refused or closed stream, never reopened.
  type Stream =
    | { kind: "connecting"; source: EventSource }
    | { kind: "connected"; source: EventSource; connection: string }
    | { kind: "waiting"; timer: ReturnType<typeof setTimeout> }
    | { kind: "closed" };
  let stream: Stream = { kind: "closed" };

  // failPending fails the stream's calls and drops the lines it sent that
  // are not yet applied.
  const failPending = (error: Error) => {
    for (const call of pending.values()) call.reject(error);
    pending.clear();
    lines.length = 0;
    scheduler.cancel();
  };

  // end closes the stream or cancels its reconnect and fails its calls.
  const end = (error: Disconnected) => {
    if (stream.kind === "connecting" || stream.kind === "connected") stream.source.close();
    else if (stream.kind === "waiting") clearTimeout(stream.timer);
    stream = { kind: "closed" };
    failPending(error);
  };

  // drop ends the current stream and fails its calls. The page reopens the
  // stream a second later unless the relay refused it.
  const drop = (error: Disconnected) => {
    end(error);
    if (!error.closed) stream = { kind: "waiting", timer: setTimeout(open, 1000) };
    handlers.onError(error);
  };

  function open() {
    const source = new EventSource("/events");
    stream = { kind: "connecting", source };
    source.addEventListener("connection", (event) => {
      stream = { kind: "connected", source, connection: event.data };
      handlers.onConnect(send(event.data));
    });
    source.onerror = () => {
      const closed = source.readyState === EventSource.CLOSED;
      drop(
        new Disconnected(closed ? "Lost the connection to Ox." : "Lost the connection to Ox. Reconnecting.", closed),
      );
    };
    source.onmessage = (event) => receive(event.data);
  }

  // Lines from oxd are applied in batches, once per animation frame, in one
  // update of the store. A batch ends at a response, and the lines after it
  // wait for a task of their own, so the response's callbacks run with every
  // update oxd sent before it applied and none sent after.
  function receive(line: string) {
    lines.push(line);
    scheduler.schedule();
  }
  function applyLines() {
    const notifications: Notification[] = [];
    let settle: (() => void) | undefined;
    while (lines.length && !settle) {
      // Keep the original token when a Number would change a tool argument on Allow.
      const message = parse(lines.shift() ?? "", (_key, value, context?: { source?: string }) => {
        if (typeof value === "number" && context?.source && String(value) !== context.source) {
          return rawJSON(context.source);
        }
        return value;
      });
      if (message.method) {
        notifications.push(message);
        continue;
      }
      const call = pending.get(message.id);
      if (!call) continue;
      pending.delete(message.id);
      settle = message.error
        ? () => call.reject(new RpcError(message.error.message, message.error.code))
        : () => call.resolve(message.result);
    }
    if (notifications.length) handlers.onNotifications(notifications);
    settle?.();
    if (lines.length) scheduler.soon();
  }

  // iOS can suspend a hidden page's requests, including an EventSource
  // that still looks connected. On coming to the front, get a new stream
  // and reload the store rather than trust a possibly stale one.
  const resume = () => {
    if (stream.kind === "closed") return;
    const connected = stream.kind === "connected";
    const error = new Disconnected("Lost the connection to Ox. Reconnecting.");
    end(error);
    if (connected) handlers.onError(error);
    open();
  };
  // A page cache restoration also makes the page visible, before pageshow.
  // Let pageshow handle that boundary once, rather than opening two streams.
  let cached = false;
  const onPageHide = (event: PageTransitionEvent) => {
    cached = event.persisted;
  };
  const onPageShow = (event: PageTransitionEvent) => {
    if (!event.persisted) return;
    cached = false;
    if (document.visibilityState === "visible") resume();
  };
  const onVisible = () => {
    scheduler.visibilityChanged();
    if (document.visibilityState === "visible" && !cached) resume();
  };
  document.addEventListener("visibilitychange", onVisible);
  addEventListener("pagehide", onPageHide);
  addEventListener("pageshow", onPageShow);
  open();

  // send returns an Rpc bound to one stream, which fails without a request
  // once that stream is no longer the connected one.
  function send(sentOn: string): Rpc {
    const current = () => stream.kind === "connected" && stream.connection === sentOn;
    return (method, params) => {
      if (!current()) return Promise.reject(new Disconnected("Not connected to Ox"));
      const id = nextId++;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        const fail = (error: Error) => {
          if (pending.delete(id)) reject(error);
        };
        // A 503 from the relay and a POST that cannot reach it both mean the
        // stream cannot be used. End the stream, which the browser may still
        // hold open, unless it already ended or the page has reconnected; then
        // only this call fails.
        const lost = () => {
          const error = new Disconnected("Lost the connection to Ox. Reconnecting.");
          if (current()) drop(error);
          else fail(error);
        };
        fetch(`/rpc?connection=${sentOn}`, {
          method: "POST",
          body: stringify({ jsonrpc: "2.0", id, method, params }),
        })
          .then(async (response) => {
            if (response.ok) return;
            if (response.status === 503) return lost();
            const message = (await response.text()).trim() || `${response.status} ${response.statusText}`.trim();
            fail(new HttpError(message, response.status));
          })
          .catch(lost);
      });
    };
  }

  return {
    rpc(method, params) {
      if (stream.kind !== "connected") return Promise.reject(new Disconnected("Not connected to Ox"));
      return send(stream.connection)(method, params);
    },
    close() {
      document.removeEventListener("visibilitychange", onVisible);
      removeEventListener("pagehide", onPageHide);
      removeEventListener("pageshow", onPageShow);
      end(new Disconnected("Closed"));
    },
  };
}
