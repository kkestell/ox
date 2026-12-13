// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { connect, Disconnected, type Rpc } from "./connection.ts";

const params = (n: number) => ({ session_id: "s", type: "text_delta", text: String(n) });
const notification = (n: number) => JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: params(n) });

it("closes a replaced stream that fires again and keeps the current one", () => {
  vi.useFakeTimers();
  const sources: Source[] = [];
  class Source extends EventTarget {
    onmessage?: (event: MessageEvent) => void;
    onerror?: () => void;
    close = vi.fn();
    constructor() {
      super();
      sources.push(this);
    }
  }
  vi.stubGlobal("EventSource", Source);
  vi.stubGlobal("fetch", async () => ({ ok: true }));
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  try {
    let connected = 0;
    const links: string[] = [];
    const delivered: unknown[] = [];
    connect({
      onConnect: () => connected++,
      onLink: (link) => links.push(link),
      onNotifications: (batch) => delivered.push(...batch.map((n) => n.params)),
    });
    const replaced = sources.at(-1)!;
    replaced.dispatchEvent(new MessageEvent("connection", { data: "first" }));
    document.dispatchEvent(new Event("visibilitychange"));
    const current = sources.at(-1)!;
    const made = sources.length;
    expect(replaced.close).toHaveBeenCalledTimes(1);

    replaced.onerror!();
    expect(replaced.close).toHaveBeenCalledTimes(2);
    expect(current.close).not.toHaveBeenCalled();
    vi.advanceTimersByTime(2000);
    expect(sources.length).toBe(made);
    expect(links).toEqual(["connected", "reconnecting"]);

    replaced.dispatchEvent(new MessageEvent("connection", { data: "stale" }));
    replaced.onmessage!(new MessageEvent("message", { data: notification(1) }));
    current.dispatchEvent(new MessageEvent("connection", { data: "second" }));
    current.onmessage!(new MessageEvent("message", { data: notification(2) }));
    vi.advanceTimersToNextFrame();
    expect(delivered).toEqual([params(2)]);
    expect(links).toEqual(["connected", "reconnecting", "connected"]);
    expect(connected).toBe(2);
  } finally {
    visibility.mockRestore();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

it("keeps reopening a dropped stream, waiting as long as the link has been down, up to 30 seconds", () => {
  vi.useFakeTimers();
  const opened: number[] = [];
  const sources: Source[] = [];
  class Source extends EventTarget {
    onmessage?: (event: MessageEvent) => void;
    onerror?: () => void;
    close = vi.fn();
    constructor() {
      super();
      opened.push(Date.now());
      sources.push(this);
    }
  }
  vi.stubGlobal("EventSource", Source);
  try {
    const links: string[] = [];
    connect({ onConnect() {}, onLink: (link) => links.push(link), onNotifications() {} });
    const start = Date.now();
    sources[0].dispatchEvent(new MessageEvent("connection", { data: "first" }));
    while (Date.now() - start < 120_000) {
      sources.at(-1)!.onerror!();
      vi.advanceTimersToNextTimer();
    }
    expect(opened.map((at) => at - start).slice(1)).toEqual([
      1000, 2000, 4000, 8000, 16000, 32000, 62000, 92000, 122000,
    ]);
    expect(new Set(links)).toEqual(new Set(["connected", "reconnecting"]));
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

// fakeStreams stubs EventSource and returns the sources the page opens.
function fakeStreams() {
  const sources: Source[] = [];
  class Source extends EventTarget {
    onmessage?: (event: MessageEvent) => void;
    onerror?: () => void;
    close = vi.fn();
    constructor() {
      super();
      sources.push(this);
    }
  }
  vi.stubGlobal("EventSource", Source);
  return sources;
}

it("reopens a stream that falls silent, and keeps one that sends heartbeats", () => {
  vi.useFakeTimers();
  vi.spyOn(console, "info").mockImplementation(() => {});
  const sources = fakeStreams();
  try {
    const links: string[] = [];
    connect({ onConnect() {}, onLink: (link) => links.push(link), onNotifications() {} });
    sources[0].dispatchEvent(new MessageEvent("connection", { data: "first" }));
    for (let i = 0; i < 6; i++) {
      vi.advanceTimersByTime(10_000);
      sources[0].dispatchEvent(new MessageEvent("heartbeat", { data: "" }));
    }
    expect(sources).toHaveLength(1);
    expect(links).toEqual(["connected"]);

    vi.advanceTimersByTime(25_000);
    expect(sources[0].close).toHaveBeenCalled();
    expect(links).toEqual(["connected", "reconnecting"]);
    vi.advanceTimersToNextTimer();
    expect(sources).toHaveLength(2);
  } finally {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  }
});

it("reopens the stream when the relay cannot deliver a request on its connection", async () => {
  vi.useFakeTimers();
  vi.spyOn(console, "info").mockImplementation(() => {});
  const sources = fakeStreams();
  vi.stubGlobal("fetch", async () => new Response("unknown connection", { status: 503 }));
  try {
    const links: string[] = [];
    let rpc: Rpc | undefined;
    connect({ onConnect: (next) => (rpc = next), onLink: (link) => links.push(link), onNotifications() {} });
    sources[0].dispatchEvent(new MessageEvent("connection", { data: "first" }));
    await expect(rpc!("session/get", { session_id: "s" })).rejects.toBeInstanceOf(Disconnected);
    expect(sources[0].close).toHaveBeenCalled();
    expect(links).toEqual(["connected", "reconnecting"]);
    vi.advanceTimersToNextTimer();
    expect(sources).toHaveLength(2);
  } finally {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  }
});
