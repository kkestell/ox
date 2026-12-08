import type { Methods, Notification } from "./protocol.ts";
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
  | Notification
  | { id: number; result: unknown }
  | { id: number; error: { code: number; message: string } };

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
    const message: Message = JSON.parse(lines.shift()!);
    if ("method" in message) {
      notifications.push(message);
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

// connect opens the event stream to oxd through the relay. On each connection
// it calls onConnect with an rpc that sends on that connection and fails with
// Disconnected once it ends. It applies oxd's lines in batches, once per
// animation frame while the page is visible, through onNotifications.
export function connect(handlers: { onConnect(rpc: Rpc): void; onNotifications(notifications: Notification[]): void }) {
  const pending = new Map<number, Call>();
  let nextId = 1;
  // lines holds what the stream sent that the page has not yet applied.
  const lines: string[] = [];
  // connection is the relay's ID for the open stream, absent while it is down.
  let connection: string | undefined;

  const scheduler = createScheduler(() => {
    const { notifications, settle } = takeBatch(lines, pending);
    if (notifications.length) handlers.onNotifications(notifications);
    settle?.();
    if (lines.length) scheduler.soon();
  });
  document.addEventListener("visibilitychange", () => scheduler.visibilityChanged());

  const source = new EventSource("/events");
  source.addEventListener("connection", (event) => {
    connection = event.data;
    handlers.onConnect(send(event.data));
  });
  source.onmessage = (event) => {
    lines.push(event.data);
    scheduler.schedule();
  };
  // The browser reopens the stream on its own; the relay then sends a new
  // connection event.
  source.onerror = () => {
    connection = undefined;
    const error = new Disconnected("lost the connection to oxd");
    for (const call of pending.values()) call.reject(error);
    pending.clear();
    lines.length = 0;
    scheduler.cancel();
  };

  function send(sentOn: string): Rpc {
    return (method, params) => {
      if (connection !== sentOn) return Promise.reject(new Disconnected("not connected to oxd"));
      const id = nextId++;
      return new Promise((resolve, reject) => {
        const call: Call = { resolve: resolve as (result: unknown) => void, reject };
        pending.set(id, call);
        const fail = (error: Error) => {
          if (pending.delete(id)) reject(error);
        };
        fetch(`/rpc?connection=${encodeURIComponent(sentOn)}`, {
          method: "POST",
          body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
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
