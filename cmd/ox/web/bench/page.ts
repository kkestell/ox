import type { Page } from "@playwright/test";
import type { Counters, Interval, Mode, Observation, Unavailable } from "./sample.ts";
import { checkpoints, messageId, sessionId } from "./scripts.ts";

interface Instruments {
  start(): void;
  stop(): void;
  observations(): Observation;
}
declare global {
  interface Window {
    transcriptProfile: Instruments;
  }
}

export async function install(page: Page, mode: Mode) {
  await page.addInitScript(
    ({ mode, checkpoints, sessionId, messageId }) => {
      const now = () => performance.now();
      const errors: string[] = [];
      let history: Observation["history"];
      let connections = 0;
      let opened = 0;
      let start = 0;
      let end = 0;
      let measuring = false;
      let frame = 0;
      let lastFrame: number | undefined;
      let mountCommits = 0;
      let resultReceived = false;
      const frames: number[] = [];
      const arrivals: Observation["arrivals"] = [];
      const shown: Observation["checkpoints"] = [];
      const tasks: Interval[] = [];
      const commits: Interval[] = [];
      const longTaskSupport =
        typeof PerformanceObserver !== "undefined" && PerformanceObserver.supportedEntryTypes.includes("longtask");
      const recordTasks = (entries: PerformanceEntry[]) => {
        for (const entry of entries) tasks.push({ start: entry.startTime, end: entry.startTime + entry.duration });
      };
      const observer = longTaskSupport ? new PerformanceObserver((list) => recordTasks(list.getEntries())) : undefined;
      const timestamp = console.timeStamp;
      const commitSupport = mode === "profiling" && typeof timestamp === "function";
      if (commitSupport) {
        console.timeStamp = (...args: unknown[]) => {
          if (args[0] === "Commit") {
            const [, startTime, endTime, track, group, color] = args;
            if (
              typeof startTime !== "number" ||
              typeof endTime !== "number" ||
              !Number.isFinite(startTime) ||
              !Number.isFinite(endTime) ||
              endTime <= startTime ||
              typeof track !== "string" ||
              group !== "Scheduler ⚛" ||
              typeof color !== "string"
            ) {
              errors.push(`unexpected React commit timestamp: ${JSON.stringify(args)}`);
            } else if (measuring) commits.push({ start: startTime, end: endTime });
            else if (start === 0) mountCommits++;
          }
          Reflect.apply(timestamp, console, args);
        };
      }
      const NativeEventSource = window.EventSource;
      window.EventSource = class extends NativeEventSource {
        constructor(url: string | URL, init?: EventSourceInit) {
          super(url, init);
          if (++connections !== 1) errors.push("event source replaced");
          this.addEventListener("connection", () => {
            if (++opened !== 1) errors.push("connection reopened");
          });
          this.addEventListener("error", () => errors.push("event source error"));
          this.addEventListener("message", (event) => {
            const at = now();
            const message = JSON.parse(event.data);
            if (Array.isArray(message.result?.history)) {
              history = {};
              for (const update of message.result.history) history[update.type] = (history[update.type] ?? 0) + 1;
            }
            const params = message.params;
            if (
              message.method !== "session/update" ||
              params.session_id !== sessionId ||
              params.message_id !== messageId
            )
              return;
            if (params.type === "text_delta") {
              if (!measuring) errors.push("text fragment outside stream window");
              else {
                const { session_id, message_id, type, text } = params;
                arrivals.push({ fragment: { session_id, message_id, type, text }, at });
              }
            } else if (params.type === "result") {
              if (!end || resultReceived || params.result.is_error || params.result.interrupted)
                errors.push("unexpected closing result");
              resultReceived = true;
            }
          });
        }
      };
      if (document.visibilityState !== "visible") errors.push("page initially hidden");
      document.addEventListener("visibilitychange", () =>
        errors.push(`visibility changed to ${document.visibilityState}`),
      );
      window.addEventListener("error", (event) => errors.push(event.message));
      window.addEventListener("unhandledrejection", (event) => errors.push(String(event.reason)));
      const markers = new Map(checkpoints.map((point) => [point.text, point.fragment]));
      const seen = new Set<number>();
      const watchParagraph = (element: Element) => {
        const fragment = markers.get(element.textContent ?? "");
        if (fragment !== undefined && !seen.has(fragment)) {
          shown.push({ fragment, at: now() });
          seen.add(fragment);
        }
      };
      const watchNode = (node: Node) => {
        const element = node instanceof Element ? node : node.parentElement;
        if (!element) return;
        const paragraph = element.closest("p");
        if (paragraph) watchParagraph(paragraph);
        else for (const child of element.querySelectorAll("p")) watchParagraph(child);
      };
      const inspect = (records: MutationRecord[]) => {
        for (const record of records) {
          if (record.type === "characterData") watchNode(record.target);
          else for (const node of record.addedNodes) watchNode(node);
        }
      };
      const mutations = new MutationObserver(inspect);
      const tick = (time: number) => {
        if (lastFrame !== undefined) frames.push(time - lastFrame);
        lastFrame = time;
        frame = requestAnimationFrame(tick);
      };
      const within = (interval: Interval) => interval.start >= start && interval.end <= (end || now());
      window.transcriptProfile = {
        start() {
          if (start !== 0) throw Error("measurement already started");
          const transcript = document.querySelector('section[aria-label="Transcript"]');
          if (!transcript) throw Error("transcript missing");
          if (opened !== 1 || !history) throw Error("snapshot not observed");
          start = now();
          measuring = true;
          mutations.observe(transcript, { subtree: true, childList: true, characterData: true });
          observer?.observe({ type: "longtask" });
          frame = requestAnimationFrame(tick);
        },
        stop() {
          if (!measuring) return;
          end = now();
          measuring = false;
          inspect(mutations.takeRecords());
          mutations.disconnect();
          if (observer) recordTasks(observer.takeRecords());
          observer?.disconnect();
          cancelAnimationFrame(frame);
        },
        observations() {
          return {
            start,
            end: end || now(),
            frames,
            arrivals,
            checkpoints: shown,
            longTasks: longTaskSupport
              ? tasks.filter(within)
              : { unavailable: "PerformanceObserver longtask is not supported" },
            commits: commitSupport
              ? commits.filter(within)
              : {
                  unavailable:
                    mode === "production" ? "normal production renderer" : "console.timeStamp is not available",
                },
            mountCommits,
            history,
            errors,
            resultReceived,
          };
        },
      };
    },
    { mode, checkpoints, sessionId, messageId },
  );
}

async function paints(page: Page) {
  await page.evaluate(
    () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
  );
}
export async function settle(page: Page) {
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await paints(page);
}
export async function start(page: Page) {
  await page.evaluate(() => window.transcriptProfile.start());
}
export async function observations(page: Page) {
  return page.evaluate(() => window.transcriptProfile.observations());
}
export async function stop(page: Page) {
  await paints(page);
  await page.evaluate(() => window.transcriptProfile.stop());
}

const counterNames = ["TaskDuration", "ScriptDuration", "LayoutDuration", "RecalcStyleDuration"] as const;
export async function counters(page: Page): Promise<{
  start(): Promise<void>;
  stop(): Promise<Counters | Unavailable>;
  close(): Promise<void>;
}> {
  if (page.context().browser()?.browserType().name() === "webkit") {
    return {
      async start() {},
      async stop() {
        return { unavailable: "CDP Performance domain is Chromium-only" };
      },
      async close() {},
    };
  }
  return chromiumCounters(page, "timeTicks");
}

export async function chromiumCounters(page: Page, timeDomain: "timeTicks" | "threadTicks") {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable", { timeDomain });
  const read = async () => {
    const { metrics } = await cdp.send("Performance.getMetrics");
    return Object.fromEntries(
      counterNames.map((name) => {
        const value = metrics.find((metric) => metric.name === name)?.value;
        if (value === undefined) throw Error(`missing CDP metric ${name}`);
        return [name, value * 1000];
      }),
    ) as Counters;
  };
  let before: Counters;
  return {
    async start() {
      before = await read();
    },
    async stop() {
      const after = await read();
      return Object.fromEntries(counterNames.map((name) => [name, after[name] - before[name]])) as Counters;
    },
    async close() {
      await cdp.detach();
    },
  };
}
