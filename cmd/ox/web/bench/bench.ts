// The web client's performance benchmark. It drives the page in headless
// Chromium against oxd with the fake harness, whose "play" input streams the
// scripts in scripts.ts, and measures each scenario RUNS times. It prints a
// table, writes the results as JSON, and fails when a median misses its
// budget. Arguments select scenarios by name prefix; BASE names a results file
// to compare against; PROFILE=1 records one CPU profile of each scenario.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { cpus, tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { type Browser, type BrowserContext, chromium } from "@playwright/test";
import { fakeConfig, type Services, startServices } from "../e2e/services.ts";
import { heap, instrument, measure, metrics, painted, type Shown, scroll } from "./page.ts";
import { summarize } from "./profile.ts";
import { type Budget, type Results, report, type Samples } from "./report.ts";
import { Client } from "./rpc.ts";
import { end, history, historyEnd, jsonl, type Kind, stream } from "./scripts.ts";
import { verifyStream } from "./verify.ts";

const web = resolve(import.meta.dirname, "..");
const root = resolve(web, "../../..");
const runs = Number(process.env.RUNS || 3);
if (!Number.isInteger(runs) || runs < 1) throw new Error("RUNS must be a positive integer");
const only = process.argv.slice(2);
const profiling = process.env.PROFILE === "1";

// The page is Ox.app's Mac layout at a laptop's size.
const viewport = { width: 1440, height: 900 };
// sessions is the sidebar fixture's count of sessions, across workspaces.
const sessions = 1000;
const workspaces = 10;
// streaming is how many of them stream at once in the background.
const streaming = 100;
// rows is the long transcript's count of rows.
const rows = 3000;

type Fixture = {
  services: Services;
  client: Client;
  workspaceId: string;
  // path writes a script and returns its path.
  path(name: string, updates: ReturnType<typeof stream>): string;
  [key: string]: unknown;
};

type Scenario = {
  name: string;
  fixture: string;
  budgets: Budget[];
  run(f: Fixture, page: Opened, profile?: string): Promise<Record<string, number>>;
};

const percentile = (values: number[], p: number) => {
  if (!values.length) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
};
const frameStats = (prefix: string, frames: number[]) => ({
  [`${prefix}P50`]: percentile(frames, 50),
  [`${prefix}P95`]: percentile(frames, 95),
  [`${prefix}Max`]: Math.max(...frames),
});
const longTaskStats = (prefix: string, tasks: number[]) => ({
  [prefix ? `${prefix}LongTasks` : "longTasks"]: tasks.length,
  [prefix ? `${prefix}Longest` : "longest"]: Math.max(0, ...tasks),
});
const until = (shown: Shown, from: number) => shown.shown - from;

type Opened = Awaited<ReturnType<typeof open>>;

let browser: Browser;
let profileBuild: string | undefined;
let recordingProfile = false;

// open loads the page at hash in a context of its own, with the
// instruments installed and watching for text, when given.
async function open(f: Fixture, hash = "", text?: string) {
  const context: BrowserContext = await browser.newContext({ viewport, colorScheme: "dark" });
  if (recordingProfile && profileBuild) await serveBuild(context, profileBuild, f.services.url);
  const page = await context.newPage();
  await instrument(page);
  if (text)
    await page.addInitScript((text) => {
      window.benchShown = window.bench.watch(text);
    }, text);
  const cdp = await context.newCDPSession(page);
  await cdp.send("Performance.enable");
  await page.goto(`${f.services.url}/${hash}`);
  const shown = async () => (await page.evaluate(() => window.benchShown)) as Shown;
  return { page, cdp, shown, close: () => context.close() };
}

declare global {
  interface Window {
    benchShown: Promise<Shown>;
  }
}

// serveBuild serves the page's files from dir in place of the relay's.
async function serveBuild(context: BrowserContext, dir: string, url: string) {
  await context.route(`${url}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    const file = join(dir, path === "/" ? "index.html" : path);
    if (route.request().method() !== "GET" || !existsSync(file) || path.startsWith("/images/")) return route.fallback();
    return route.fulfill({ path: file });
  });
}

async function create(f: Fixture, workspaceId: string, text: string) {
  const { session_id } = await f.client.request<{ session_id: string }>("session/create", {
    workspace_id: workspaceId,
    harness: "fake",
    model: "echo",
    effort: "low",
    permission_mode: "manual",
    text,
  });
  return session_id;
}

const pace = (rate: number) => (rate === 0 ? 0 : Math.round(1000 / rate));

// The streaming scenarios stream a kind into a session with a 150-row
// history, at a rate of updates a second.
function streamScenario(kind: Kind, rate: number): Scenario {
  const perUpdate = kind === "prose" || kind === "list" ? 4 : 8;
  return {
    name: `stream-${kind}-${rate === 0 ? "burst" : rate}`,
    fixture: "streams",
    budgets: [
      { metric: "msPerUpdate", max: perUpdate },
      { metric: "longTasks", max: 0, of: "max" },
    ],
    async run(f, opened, profile) {
      const { page, cdp } = opened;
      const id = f.sessionId as string;
      await page.evaluate((text) => {
        window.benchShown = window.bench.watch(text);
      }, end);
      const events = stream(kind);
      const script = f.path(`${kind}.jsonl`, events);
      await page.evaluate((id) => window.bench.startStream(id), id);
      const updates = events.length;
      const measuring = await measure(page, cdp, profile);
      const turns = (f.turns as number) + 1;
      f.turns = turns;
      await f.client.request("session/send", { session_id: id, text: `play ${pace(rate)} ${script}` });
      const shown = await opened.shown();
      await f.client.turns(id, turns);
      await page.getByRole("button", { name: "Send", exact: true }).waitFor();
      await painted(page);
      const record = await page.evaluate(() => window.bench.endStream());
      const r = await measuring.stop();
      await verifyStream(page, events, record);
      const published = record.updates.map((u) => Date.parse(u.time));
      return {
        msPerUpdate: r.work.task / updates,
        updatesPerSecond: ((updates - 1) * 1000) / (published.at(-1)! - published[0]),
        busy: (100 * r.work.task) / r.work.wall,
        scriptPerUpdate: r.work.script / updates,
        layoutPerUpdate: r.work.layout / updates,
        stylePerUpdate: r.work.style / updates,
        ...longTaskStats("", r.longTasks),
        ...frameStats("frame", r.frames),
        catchUp: shown.published === undefined ? Number.NaN : shown.shown - shown.published,
        heapMB: (await heap(cdp)) / 2 ** 20,
      };
    },
  };
}

// A streaming scenario's page shows a fresh session holding the history.
async function streamPage(f: Fixture) {
  const id = await create(f, f.workspaceId, `play 0 ${f.history}`);
  await f.client.turns(id, 1);
  f.sessionId = id;
  f.turns = 1;
  const opened = await open(f, `#${id}`, historyEnd);
  await opened.shown();
  await opened.page.getByRole("button", { name: "Send", exact: true }).waitFor();
  await painted(opened.page);
  return opened;
}

const scenarios: Scenario[] = [
  ...(["prose", "list", "table", "code", "tools"] as Kind[]).flatMap((kind) => [
    streamScenario(kind, 17),
    streamScenario(kind, 40),
  ]),
  streamScenario("prose", 130),
  streamScenario("prose", 0),
  {
    // A long session opens from another, and its transcript scrolls up.
    name: `transcript-${rows}`,
    fixture: "transcript",
    budgets: [{ metric: "scrollP95", max: 20 }],
    async run(f, opened, profile) {
      const { page, cdp } = opened;
      const measuring = await measure(page, cdp, profile);
      const { start, shown } = await page.evaluate(
        async ({ text, id }) => {
          const shown = window.bench.watch(text);
          const start = performance.timeOrigin + performance.now();
          location.hash = id;
          return { start, shown: await shown };
        },
        { text: historyEnd, id: f.long as string },
      );
      const opening = await measuring.stop();
      await painted(page);
      const box = await page.getByRole("log", { name: "Transcript" }).boundingBox();
      if (!box) throw new Error("the transcript is not on the page");
      const scrolling = await measure(page, cdp);
      // The window initially lays out only ~1.5 viewports. Scroll to its
      // upper edge, wait for the earlier rows to lay out, then continue.
      const log = page.getByRole("log", { name: "Transcript" });
      const top = await log.evaluate((el) => el.scrollTop);
      if (top < 10000) {
        const count = await log.locator(".transcript-row").count();
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.wheel(0, -Math.ceil(top));
        await page.waitForFunction((count) => document.querySelectorAll(".transcript-row").length > count, count);
      }
      const first = () =>
        log.evaluate((el) => {
          const top = el.getBoundingClientRect().top;
          return [...el.querySelectorAll(".transcript-row")].find((row) => row.getBoundingClientRect().bottom > top)
            ?.textContent;
        });
      const before = await first();
      await cdp.send("Input.synthesizeScrollGesture", {
        x: box.x + box.width / 2,
        y: box.y + box.height / 2,
        yDistance: 20000,
        speed: 5000,
        gestureSourceType: "mouse",
      });
      if (before === (await first())) throw Error("scroll did not reveal earlier rows");
      const scrolled = await scrolling.stop();
      return {
        firstRender: until(shown, start),
        loaded: (shown.arrived ?? Number.NaN) - start,
        ...longTaskStats("open", opening.longTasks),
        ...frameStats("scroll", scrolled.frames),
        ...longTaskStats("scroll", scrolled.longTasks),
        heapMB: (await heap(cdp)) / 2 ** 20,
        nodes: (await metrics(cdp)).Nodes,
      };
    },
  },
  {
    // The page loads with a thousand sessions listed, and the sidebar
    // scrolls down.
    name: `sidebar-${sessions}`,
    fixture: "sidebar",
    budgets: [{ metric: "scrollP95", max: 20 }],
    async run(_f, opened, profile) {
      const { page, cdp } = opened;
      const shown = await opened.shown();
      const start = await page.evaluate(() => performance.timeOrigin);
      await page.waitForFunction(() => document.querySelectorAll("nav .title").length === 1000);
      await painted(page);
      const loaded = await metrics(cdp);
      const box = await page.getByRole("navigation", { name: "Sidebar" }).boundingBox();
      if (!box) throw new Error("the sidebar is not on the page");
      const scrolling = await measure(page, cdp, profile);
      await scroll(page, cdp, box, 20000, 5000);
      const scrolled = await scrolling.stop();
      return {
        firstRender: until(shown, start),
        loadTask: loaded.TaskDuration * 1000,
        ...frameStats("scroll", scrolled.frames),
        ...longTaskStats("scroll", scrolled.longTasks),
        heapMB: (await heap(cdp)) / 2 ** 20,
        nodes: (await metrics(cdp)).Nodes,
      };
    },
  },
  {
    // A hundred of the thousand sessions stream prose at 17 updates a second
    // while the page shows an idle one; the sidebar scrolls partway through.
    name: `sidebar-${sessions}-streaming`,
    fixture: "sidebar",
    budgets: [
      { metric: "longTasks", max: 0, of: "max" },
      { metric: "scrollP95", max: 20 },
    ],
    async run(f, opened, profile) {
      const { page, cdp } = opened;
      await opened.shown();
      await page.evaluate(
        (id) => {
          location.hash = id;
        },
        (f.ids as string[])[0],
      );
      await page.getByRole("log", { name: "Transcript" }).getByText("You said").waitFor();
      await painted(page);
      const ids = (f.ids as string[]).slice(1, streaming + 1);
      const script = f.path("background.jsonl", stream("prose", "background"));
      const turns = (f.turns as number) + 1;
      f.turns = turns;
      const streamingWindow = await measure(page, cdp, profile);
      await Promise.all(
        ids.map((id) => f.client.request("session/send", { session_id: id, text: `play 59 ${script}` })),
      );
      // Bound the observation window by actual traffic, not a sleep.
      const start = await page.evaluate(() => window.bench.messages);
      await page.waitForFunction((start) => window.bench.messages >= start + 7000, start, { timeout: 30_000 });
      const streamed = await streamingWindow.stop();
      const box = await page.getByRole("navigation", { name: "Sidebar" }).boundingBox();
      if (!box) throw new Error("the sidebar is not on the page");
      const scrolling = await measure(page, cdp);
      await scroll(page, cdp, box, 8000, 2000);
      const scrolled = await scrolling.stop();
      await Promise.all(ids.map((id) => f.client.turns(id, turns)));
      return {
        msPerUpdate: streamed.work.task / streamed.messages,
        updatesPerSecond: (1000 * streamed.messages) / streamed.work.wall,
        busy: (100 * streamed.work.task) / streamed.work.wall,
        ...longTaskStats("", [...streamed.longTasks, ...scrolled.longTasks]),
        ...frameStats("frame", streamed.frames),
        ...frameStats("scroll", scrolled.frames),
        heapMB: (await heap(cdp)) / 2 ** 20,
      };
    },
  },
];

// The fixtures each start oxd and seed it once for their scenarios.
const fixtures: Record<string, { setup(f: Fixture): Promise<void>; page(f: Fixture): Promise<Opened> }> = {
  streams: {
    async setup(f) {
      f.history = f.path("history.jsonl", history(150, "history"));
    },
    page: streamPage,
  },
  transcript: {
    async setup(f) {
      // Pace fixture setup outside the measured window so the history
      // cannot overwhelm oxd's bounded client queue.
      f.long = await create(f, f.workspaceId, `play 1 ${f.path("long.jsonl", history(rows, "long"))}`);
      f.short = await create(f, f.workspaceId, "A short session");
      await Promise.all([f.client.turns(f.long as string, 1), f.client.turns(f.short as string, 1)]);
    },
    async page(f) {
      const opened = await open(f, `#${f.short}`, "You said");
      await opened.shown();
      await painted(opened.page);
      return opened;
    },
  },
  sidebar: {
    async setup(f) {
      const ids: string[] = [];
      const spaces: string[] = [];
      for (let w = 0; w < workspaces; w++) {
        const dir = join(f.services.workspace, `project-${w}`);
        mkdirSync(dir);
        spaces.push((await f.client.request<{ workspace_id: string }>("workspace/create", { path: dir })).workspace_id);
      }
      // Finish each batch before creating the next, so setup never floods
      // oxd's bounded client output queue with a thousand overlapping turns.
      for (let i = 0; i < sessions; i += 10) {
        const batch = await Promise.all(
          Array.from({ length: Math.min(10, sessions - i) }, (_, j) =>
            create(f, spaces[(i + j) % workspaces], `Bench session ${i + j}: review the change`),
          ),
        );
        await Promise.all(batch.map((id) => f.client.turns(id, 1)));
        ids.push(...batch);
      }
      f.ids = ids;
      f.turns = 1;
    },
    page: (f) => open(f, "", "Bench session"),
  },
};

// build builds the web client and, without the race detector, ox and oxd.
function build(bin: string) {
  execFileSync("npm", ["run", "build"], { cwd: web, stdio: ["ignore", "ignore", "inherit"] });
  execFileSync("go", ["build", "-o", `${bin}/`, "./cmd/ox", "./cmd/ox-mcp", "./cmd/oxd", "./cmd/ur"], {
    cwd: root,
    stdio: "inherit",
  });
  if (profiling) {
    profileBuild = join(bin, "dist");
    execFileSync("npx", ["vite", "build", "--minify", "false", "--outDir", profileBuild], {
      cwd: web,
      stdio: ["ignore", "ignore", "inherit"],
    });
  }
}

// bundle is the size of the built page's JavaScript: the entry chunk and
// those it preloads load with the page, and the rest load on demand.
async function bundle(services: Services): Promise<Record<string, number>> {
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  const eager = new Set<string>();
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.origin === services.url && url.pathname.endsWith(".js")) eager.add(basename(url.pathname));
  });
  try {
    await page.goto(services.url);
    await page.getByRole("navigation", { name: "Sidebar" }).waitFor();
    // The SSE connection stays open; Playwright's network-idle excludes an
    // established event stream only after response headers arrive.
    await page.waitForLoadState("networkidle");
    await painted(page);
  } finally {
    await context.close();
  }
  const dist = join(web, "dist");
  const sizes = { mainKB: 0, mainGzipKB: 0, lazyChunks: 0, lazyGzipKB: 0, cssGzipKB: 0 };
  for (const file of readdirSync(join(dist, "assets"))) {
    const data = readFileSync(join(dist, "assets", file));
    const gzip = gzipSync(data).length / 1024;
    if (file.endsWith(".css")) sizes.cssGzipKB += gzip;
    else if (!file.endsWith(".js")) continue;
    else if (eager.has(file)) {
      sizes.mainKB += data.length / 1024;
      sizes.mainGzipKB += gzip;
    } else {
      sizes.lazyChunks++;
      sizes.lazyGzipKB += gzip;
    }
  }
  return sizes;
}

async function main() {
  const selected = scenarios.filter((s) => !only.length || only.some((name) => s.name.startsWith(name)));
  if (!selected.length) throw new Error(`no scenario starts with ${only.join(" or ")}`);
  const out = join(web, "bench-results");
  mkdirSync(out, { recursive: true });
  const stamp = new Date().toISOString().replaceAll(":", "-").replace(/\..*/, "");
  const bin = mkdtempSync(join(tmpdir(), "ox-bench-"));
  process.env.OX_E2E_BIN = bin;
  try {
    build(bin);
    browser = await chromium.launch({ headless: true });
    const startup = await startServices(fakeConfig);
    let sizes: Record<string, number>;
    try {
      sizes = await bundle(startup);
    } finally {
      await startup.stop();
    }
    const samples: Record<string, Samples> = {
      bundle: Object.fromEntries(Object.entries(sizes).map(([k, v]) => [k, [v]])),
    };
    const results: Results = {
      date: new Date().toISOString(),
      commit: execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: root, encoding: "utf8" }).trim(),
      machine: `${cpus()[0].model}, ${cpus().length} cores`,
      runs,
      samples,
    };
    const file = join(out, `${stamp}.json`);
    const save = () => writeFileSync(file, `${JSON.stringify(results, null, 2)}\n`);
    for (const fixture of [...new Set(selected.map((s) => s.fixture))]) {
      const services = await startServices(fakeConfig);
      const client = new Client(services.socket);
      try {
        const { workspace_id } = await client.request<{ workspace_id: string }>("workspace/create", {
          path: services.workspace,
        });
        const f: Fixture = {
          services,
          client,
          workspaceId: workspace_id,
          path(name, updates) {
            const path = join(bin, name);
            writeFileSync(path, jsonl(updates));
            return path;
          },
        };
        await fixtures[fixture].setup(f);
        for (const scenario of selected.filter((s) => s.fixture === fixture)) {
          const measured: Samples = {};
          for (let run = 0; run <= runs; run++) {
            // The last run, beyond RUNS, records the profile.
            if (run === runs && !profiling) break;
            const profile = run === runs ? join(out, `${stamp}-${scenario.name}.cpuprofile`) : undefined;
            recordingProfile = profile !== undefined;
            const opened = await fixtures[fixture].page(f);
            try {
              const result = await scenario.run(f, opened, profile);
              if (profile) {
                console.log(`\n${scenario.name}: ${profile}\n${summarize(profile)}`);
                continue;
              }
              for (const [key, value] of Object.entries(result)) {
                measured[key] ??= [];
                measured[key].push(value);
              }
              process.stderr.write(`${scenario.name} run ${run + 1}/${runs}\n`);
            } finally {
              await opened.close();
              if (fixture === "streams") await f.client.request("session/destroy", { session_id: f.sessionId });
            }
          }
          if (Object.keys(measured).length) {
            samples[scenario.name] = measured;
            save();
          }
        }
      } finally {
        client.close();
        await services.stop();
      }
    }
    save();
    const base = process.env.BASE ? (JSON.parse(readFileSync(process.env.BASE, "utf8")) as Results) : undefined;
    const budgets = Object.fromEntries([
      ["bundle", [{ metric: "mainGzipKB", max: 150 }]],
      ...scenarios.map((s) => [s.name, s.budgets]),
    ]);
    const failed = report(results, budgets, base);
    console.log(`\n${basename(file)} in ${out}`);
    if (failed) process.exitCode = 1;
  } finally {
    await browser?.close();
    rmSync(bin, { recursive: true, force: true });
  }
}

await main();
