// The page's instruments: a frame recorder, the long tasks Chromium reports,
// a count of the messages the event stream delivers, and a watch for the
// moment a text arrives and then shows. Main-thread time, heap, and DOM size
// come from the Chrome DevTools Protocol's Performance domain.
import { writeFileSync } from "node:fs";
import type { CDPSession, Page } from "@playwright/test";

// Shown is when a watched text arrived on the event stream, when oxd
// published the update that carried it, and when the page first showed it,
// each in milliseconds since the epoch.
export type Shown = { arrived?: number; published?: number; shown: number };

type Instruments = {
  messages: number;
  longTasks: { start: number; duration: number }[];
  startFrames(): void;
  stopFrames(): number[];
  watch(text: string): Promise<Shown>;
};

declare global {
  interface Window {
    bench: Instruments;
  }
}

function install() {
  const now = () => performance.timeOrigin + performance.now();
  let frames: number[] | undefined;
  let watched: { text: string; arrived?: number; published?: number; done(shown: Shown): void } | undefined;
  const bench: Instruments = {
    messages: 0,
    longTasks: [],
    startFrames() {
      const recorded: number[] = [];
      frames = recorded;
      let last: number | undefined;
      const loop = (t: number) => {
        if (frames !== recorded) return;
        if (last !== undefined) recorded.push(t - last);
        last = t;
        requestAnimationFrame(loop);
      };
      requestAnimationFrame(loop);
    },
    stopFrames() {
      const recorded = frames ?? [];
      frames = undefined;
      return recorded;
    },
    // watch resolves once the page adds a node holding text, at the start of
    // the frame that paints it.
    watch(text) {
      return new Promise((resolve, reject) => {
        const deadline = setTimeout(() => {
          observer.disconnect();
          watched = undefined;
          reject(new Error(`benchmark timed out waiting for ${text}`));
        }, 60_000);
        const observer = new MutationObserver((records) => {
          const found = records.some((r) =>
            r.type === "characterData"
              ? r.target.textContent?.includes(text)
              : [...r.addedNodes].some((n) => n.textContent?.includes(text)),
          );
          if (!found) return;
          observer.disconnect();
          clearTimeout(deadline);
          requestAnimationFrame(() =>
            watched?.done({ arrived: watched.arrived, published: watched.published, shown: now() }),
          );
        });
        observer.observe(document, { childList: true, characterData: true, subtree: true });
        watched = {
          text,
          done: (shown) => {
            watched = undefined;
            resolve(shown);
          },
        };
      });
    },
  };
  window.bench = bench;
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) bench.longTasks.push({ start: e.startTime, duration: e.duration });
  }).observe({ type: "longtask", buffered: true });
  const Original = window.EventSource;
  window.EventSource = class extends Original {
    constructor(url: string | URL, init?: EventSourceInit) {
      super(url, init);
      this.addEventListener("message", (event) => {
        bench.messages++;
        if (!watched || watched.arrived !== undefined || !event.data.includes(watched.text)) return;
        watched.arrived = now();
        // Only an update carries the time oxd published it. The length test
        // skips parsing a session's whole history a second time.
        if (event.data.length > 10_000) return;
        const time = JSON.parse(event.data).params?.time;
        if (time) watched.published = Date.parse(time);
      });
    }
  };
}

export const instrument = (page: Page) => page.addInitScript(install);

export type Metrics = Record<
  | "Timestamp"
  | "TaskDuration"
  | "ScriptDuration"
  | "LayoutDuration"
  | "RecalcStyleDuration"
  | "JSHeapUsedSize"
  | "Nodes",
  number
>;

export async function metrics(cdp: CDPSession): Promise<Metrics> {
  const { metrics } = await cdp.send("Performance.getMetrics");
  return Object.fromEntries(metrics.map((m) => [m.name, m.value])) as Metrics;
}

// heap is the page's JavaScript heap in use after a garbage collection.
export async function heap(cdp: CDPSession) {
  await cdp.send("HeapProfiler.collectGarbage");
  return (await metrics(cdp)).JSHeapUsedSize;
}

// Work is the main thread's work over a window, in milliseconds.
export type Work = { wall: number; task: number; script: number; layout: number; style: number };

export function work(before: Metrics, after: Metrics): Work {
  const ms = (key: keyof Metrics) => (after[key] - before[key]) * 1000;
  return {
    wall: ms("Timestamp"),
    task: ms("TaskDuration"),
    script: ms("ScriptDuration"),
    layout: ms("LayoutDuration"),
    style: ms("RecalcStyleDuration"),
  };
}

// measure measures the main thread, frames, long tasks, and delivered
// messages from now until stop. With profile, it also records a CPU profile
// of the window to that path.
export async function measure(page: Page, cdp: CDPSession, profile?: string) {
  if (profile) {
    await cdp.send("Profiler.enable");
    await cdp.send("Profiler.setSamplingInterval", { interval: 100 });
    await cdp.send("Profiler.start");
  }
  const before = await metrics(cdp);
  const { start, messages } = await page.evaluate(() => {
    window.bench.startFrames();
    return { start: performance.now(), messages: window.bench.messages };
  });
  return {
    async stop() {
      const after = await metrics(cdp);
      if (profile) writeFileSync(profile, JSON.stringify((await cdp.send("Profiler.stop")).profile));
      const recorded = await page.evaluate((start) => {
        return {
          frames: window.bench.stopFrames(),
          messages: window.bench.messages,
          longTasks: window.bench.longTasks.filter((t) => t.start >= start).map((t) => t.duration),
        };
      }, start);
      return { ...recorded, messages: recorded.messages - messages, work: work(before, after) };
    },
  };
}

// scroll scrolls the element under the middle of box by distance pixels,
// down for a positive distance, with the mouse wheel at speed pixels a
// second. It fails when nothing scrolls.
export async function scroll(
  page: Page,
  cdp: CDPSession,
  box: { x: number; y: number; width: number; height: number },
  distance: number,
  speed: number,
) {
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  const offset = () =>
    page.evaluate(
      ({ x, y }) => {
        const scrolls = (e: Element) =>
          /auto|scroll/.test(getComputedStyle(e).overflowY) && e.scrollHeight > e.clientHeight;
        let element = document.elementFromPoint(x, y);
        while (element && !scrolls(element)) element = element.parentElement;
        return (element ?? document.scrollingElement)?.scrollTop ?? 0;
      },
      { x, y },
    );
  const before = await offset();
  await cdp.send("Input.synthesizeScrollGesture", { x, y, yDistance: -distance, speed, gestureSourceType: "mouse" });
  if ((await offset()) === before) throw new Error(`nothing scrolled at ${x}, ${y}`);
}
