// The specs' fixtures and page helpers. Each test runs its own oxd and relay
// through the services fixture, with the configuration the config option
// names.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, request } from "node:http";
import type { AddressInfo } from "node:net";
import { devNull } from "node:os";
import { basename, join } from "node:path";
import { test as base, expect, type Locator, type Page, type Route } from "@playwright/test";
import { fakeConfig, type Services, startServices } from "./services";

export { expect };

// Serve the isolated relay at a non-secure browser origin, like remote HTTP
// on a tailnet. Neither the relay nor its test proxy listens off loopback.
async function remoteOrigin(url: string) {
  const target = new URL(url);
  const events = new Set<IncomingMessage>();
  const server = createServer((req, res) => {
    const headers = { ...req.headers, host: target.host };
    if (headers.origin === `http://${req.headers.host}`) headers.origin = target.origin;
    const url = new URL(req.url!, target);
    if (url.origin !== target.origin) {
      res.writeHead(400).end();
      return;
    }
    const upstream = request(url, { method: req.method, headers }, (reply) => {
      res.writeHead(reply.statusCode!, reply.headers);
      reply.on("error", () => res.destroy());
      reply.pipe(res);
      if (url.pathname === "/events") {
        events.add(reply);
        reply.on("close", () => events.delete(reply));
      }
    });
    upstream.on("error", () => res.destroy());
    res.on("close", () => upstream.destroy());
    req.pipe(upstream);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://ox.test:${(server.address() as AddressInfo).port}`,
    // Simulate a suspended browser's stream: no further data reaches an
    // existing EventSource, but its HTTP connection stays open.
    suspendEvents() {
      for (const reply of events) reply.pause();
    },
    async stop() {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

export const test = base.extend<{
  config: object;
  services: Services & { suspendEvents(): void };
  ox: Page;
}>({
  config: [fakeConfig, { option: true }],
  services: async ({ config, context }, use) => {
    const services = await startServices(config);
    const remote = await remoteOrigin(services.url);
    await use({
      ...services,
      url: remote.url,
      suspendEvents: remote.suspendEvents,
      // A page that reconnects while oxd is down stops reconnecting, so the
      // pages' reconnects wait until the new oxd serves them.
      async restartDaemon(config, signal) {
        let restarted!: () => void;
        const up = new Promise<void>((resolve) => {
          restarted = resolve;
        });
        const reconnect = async (route: Route) => {
          await up;
          await route.fallback();
        };
        await context.route("**/events", reconnect);
        try {
          await services.restartDaemon(config, signal);
        } finally {
          restarted();
          await context.unroute("**/events", reconnect);
        }
      },
    });
    await remote.stop();
    await services.stop();
  },
  // ox is the page loaded with the services' workspace added.
  ox: async ({ page, services }, use) => {
    await open(page, services);
    await use(page);
  },
});

// clocked runs the page under Playwright's clock, so runFor(1000) brings the
// next poll or retry at once. The clock runs on, since the page applies what
// oxd sends once per animation frame.
export const clocked = test.extend({
  page: async ({ page }, use) => {
    await page.clock.install({ time: new Date("2026-01-01T00:00:00Z") });
    await use(page);
  },
});

// open loads the page with the services' workspace added, for a test that
// prepares the page before it loads.
export async function open(page: Page, services: Services) {
  await page.goto(services.url);
  expect(await page.evaluate(() => window.isSecureContext)).toBe(false);
  await addWorkspace(page, services.workspace);
}

// addWorkspace adds the directory at path through the Add workspace dialog.
export async function addWorkspace(page: Page, path: string) {
  await page.getByRole("button", { name: "Add Workspace" }).click();
  const dialog = page.getByRole("alertdialog", { name: "Add Workspace" });
  await dialog.getByRole("textbox", { name: "Absolute path on Mac" }).fill(path);
  await dialog.getByRole("button", { name: "Add", exact: true }).click();
  await expect(workspaceSection(page, path)).toBeVisible();
}

export const prompt = (page: Page) => page.getByRole("textbox", { name: "Message" });
export const send = (page: Page) => page.getByRole("button", { name: "Send", exact: true });
export const stop = (page: Page) => page.getByRole("button", { name: "Stop", exact: true });
export const newSessionButton = (page: Page) => page.getByRole("button", { name: "New Session", exact: true }).first();
// The settings button shows the model and effort; each setting has a submenu.
export const model = (page: Page) => page.getByRole("main").getByRole("button", { name: "Settings" });
export async function openSetting(page: Page, name: string) {
  await model(page).click();
  await page.getByRole("menuitem", { name, exact: true }).click();
  return page.getByRole("menu", { name, exact: true });
}
export async function openModelPicker(page: Page) {
  await openSetting(page, "Model");
}
export async function chooseSetting(page: Page, field: string, label: string) {
  await (await openSetting(page, field)).getByRole("menuitemradio", { name: label, exact: true }).click();
}
export async function expectSetting(page: Page, field: string, label: string) {
  await expect(
    (await openSetting(page, field)).getByRole("menuitemradio", { name: label, exact: true }),
  ).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
}
// heading is the pane's title: the session's label, or the file it shows.
export const heading = (page: Page) => page.getByRole("heading", { level: 1 });

export const transcript = (page: Page) => page.getByRole("log", { name: "Transcript" });
// prompts holds the transcript's prompts, pending ones included.
export const prompts = (page: Page) => transcript(page).getByRole("article", { name: "Prompt" });
export const replies = (page: Page) => transcript(page).getByRole("article", { name: "Reply" });
export const errors = (page: Page) => transcript(page).getByRole("article", { name: "Error" });
export const pending = (page: Page) => transcript(page).getByRole("region", { name: "Pending" });
// toolCall is the last call of tool in the transcript.
export const toolCall = (page: Page, tool: string) =>
  transcript(page).getByRole("region", { name: tool, exact: true }).last();
export const waiting = (page: Page) => page.getByRole("region", { name: "Waiting on you" });

export const sessions = (page: Page) => page.getByRole("navigation", { name: "Sidebar" });
// workspaceSection is the session list's section for the workspace at path.
export const workspaceSection = (page: Page, path: string) =>
  sessions(page).getByRole("region", { name: basename(path) || path, exact: true });
export const sessionButton = (page: Page, title: string) =>
  sessions(page).getByRole("button", { name: title, exact: true });
export const sessionItem = (page: Page, title: string) =>
  sessions(page)
    .getByRole("listitem")
    .filter({ has: page.getByRole("button", { name: title, exact: true }) });

// pixel is a 1×1 PNG.
export const pixel = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

type Picked = { name: string; mimeType: string; buffer: Buffer };

// pickFiles attaches files through the Attach Image button's file picker.
export async function pickFiles(page: Page, files: Picked[]) {
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("main").getByRole("button", { name: "Attach Image" }).click();
  await (await chooser).setFiles(files);
}

// attachPixel attaches pixel as name through the file picker.
export const attachPixel = (page: Page, name = "pixel.png") =>
  pickFiles(page, [{ name, mimeType: "image/png", buffer: pixel }]);

// thumbnail is the composer's thumbnail of the image attached as name.
export const thumbnail = (page: Page, index = 1) =>
  page.getByRole("main").getByRole("img", { name: new RegExp(`^Image ${index} of `) });

// openMenu opens the context menu of a session, draft, or workspace heading.
export async function openMenu(scope: Locator) {
  const heading = scope.getByRole("heading");
  await ((await heading.count()) ? heading : scope).click({ button: "right" });
  const menu = scope.page().getByRole("menu");
  await expect(menu).toBeVisible();
  return menu;
}

// menuItem is a menu's item named label.
export const menuItem = (menu: Locator, label: string) => menu.getByRole("menuitem", { name: label, exact: true });

// location is the new-session draft's choice of where the session runs.
export const location = (page: Page) => page.getByRole("button", { name: "Worktree", exact: true });

// gitEnv keeps git from the user's own configuration.
export const gitEnv = {
  ...process.env,
  GIT_CONFIG_GLOBAL: devNull,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Ox",
  GIT_AUTHOR_EMAIL: "ox@example.com",
  GIT_COMMITTER_NAME: "Ox",
  GIT_COMMITTER_EMAIL: "ox@example.com",
};

// gitRepo makes dir a git repository whose one commit holds committed.txt,
// beside the untracked file untracked.txt.
export function gitRepo(dir: string) {
  writeFileSync(join(dir, "committed.txt"), "committed\n");
  for (const args of [
    ["init", "-q"],
    ["add", "."],
    ["commit", "-q", "-m", "init"],
  ]) {
    execFileSync("git", ["-C", dir, ...args], { env: gitEnv });
  }
  writeFileSync(join(dir, "untracked.txt"), "");
}

// newDraft opens a new-session draft that runs in the workspace directory.
export async function newDraft(page: Page, repository = false) {
  await newSessionButton(page).click();
  if (repository) {
    await location(page).click();
    await page.getByRole("menuitemradio", { name: "Work Locally" }).click();
  }
  await expect(prompt(page)).toBeVisible();
  await expect(page.getByRole("button", { name: "Workspace", exact: true })).not.toHaveAttribute("aria-busy", "true");
}

// newSession sends text as the first prompt of a new session in the
// workspace directory and waits for its reply.
export async function newSession(page: Page, text: string, repository = false) {
  await newDraft(page, repository);
  await prompt(page).fill(text);
  await send(page).click();
  await expect(replies(page).last()).toHaveText(`You said: ${text}`);
  await expect(stop(page)).toHaveCount(0);
}

// ask sends a prompt that has the fake harness ask to approve a call of tool
// with inputJSON, and returns the approval.
export async function ask(page: Page, tool: string, inputJSON: string) {
  await prompt(page).fill(`approve ${tool} ${inputJSON}`);
  await send(page).click();
  const approval = waiting(page).getByRole("article");
  await expect(approval).toHaveCount(1);
  return approval;
}

// allow answers an approval with Allow.
export async function allow(approval: Locator) {
  await approval.getByRole("button", { name: "Allow" }).click();
}

// showPage fires the event a browser sends when the page is shown again.
export const showPage = (page: Page) => page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));

// setSafeArea gives the page a phone's safe-area insets, in px.
export async function setSafeArea(page: Page, insets: { top: number; bottom: number }) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets });
}

// sessionId is the ID of the session the page shows.
export const sessionId = (page: Page) => decodeURIComponent(new URL(page.url()).hash.slice(1).split("/")[0]);

// rpcCalls collects the params of each request for method the page posts
// from now on.
export function rpcCalls(page: Page, method: string) {
  const calls: Record<string, unknown>[] = [];
  page.on("request", (request) => {
    if (request.method() !== "POST" || !request.url().includes("/rpc")) return;
    const body = request.postDataJSON();
    if (body?.method === method) calls.push(body.params);
  });
  return calls;
}

// isRequest tells whether a request posts method.
export const isRequest = (method: string) => (request: { url(): string; postDataJSON(): { method?: string } }) =>
  request.url().includes("/rpc") && request.postDataJSON()?.method === method;

// hold intercepts the page's next request for method until release passes it
// on (optionally with changed parameters), fail answers it as a relay error, or
// abort cuts it off as a network error. It holds only a request whose
// parameters have each of params's keys with an equal value.
export async function hold(page: Page, method: string, params?: Record<string, unknown>) {
  let release!: (changes?: Record<string, unknown>) => void;
  let fail!: (message: string) => void;
  let abort!: () => void;
  const answer = new Promise<(route: Route) => Promise<void>>((resolve) => {
    release = (changes) =>
      resolve((route) => {
        if (!changes) return route.continue();
        const request = route.request().postDataJSON();
        return route.continue({ postData: { ...request, params: { ...request.params, ...changes } } });
      });
    fail = (message) => resolve((route) => route.fulfill({ status: 502, body: message }));
    abort = () => resolve((route) => route.abort());
  });
  let held!: () => void;
  const arrived = new Promise<void>((resolve) => {
    held = resolve;
  });
  let taken = false;
  await page.route("**/rpc*", async (route) => {
    const request = route.request().postDataJSON();
    const matches = Object.entries(params ?? {}).every(([key, value]) => request?.params?.[key] === value);
    if (taken || request?.method !== method || !matches) return route.fallback();
    taken = true;
    held();
    await (await answer)(route);
  });
  return { arrived, release, fail, abort };
}

declare global {
  interface Window {
    cutNextReply(): void;
    replyWithheld(): void;
  }
}

// cutReply withholds, once armed, the next accepted reply whose result has
// field, at the page's EventSource, leaving its call pending. cut resolves
// once a reply is withheld. Call it before the page loads.
export async function cutReply(page: Page, field: "session_id" | "message_id") {
  let withheld!: () => void;
  const cut = new Promise<void>((resolve) => {
    withheld = resolve;
  });
  await page.exposeBinding("replyWithheld", () => withheld());
  await page.addInitScript((field) => {
    let armed = false;
    window.cutNextReply = () => {
      armed = true;
    };
    const Original = window.EventSource;
    window.EventSource = class extends Original {
      constructor(url: string | URL, init?: EventSourceInit) {
        super(url, init);
        this.addEventListener("message", (event) => {
          const result = JSON.parse(event.data).result;
          if (result === undefined) return;
          if (armed && result?.[field]) {
            armed = false;
            event.stopImmediatePropagation();
            void window.replyWithheld();
          }
        });
      }
    };
  }, field);
  return {
    arm: () => page.evaluate(() => window.cutNextReply()),
    cut,
  };
}

export const files = (page: Page) => page.getByRole("complementary", { name: "Files" });
// entry is the file tree's button for the file or folder called name.
export const entry = (page: Page, name: string) => files(page).getByRole("button", { name, exact: true });
export const togglePanel = (page: Page) => page.getByRole("button", { name: "Files", exact: true });
export const back = (page: Page) => page.getByRole("button", { name: "Back", exact: true });
// fileTab is the pane's title while it shows the file called name.
export const fileTab = (page: Page, name: string) =>
  heading(page).filter({ hasText: new RegExp(`(^|/)${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`) });

// showFiles opens the panel at the right, which a narrow page closes at load.
export async function showFiles(page: Page) {
  if (!(await files(page).isVisible())) await togglePanel(page).first().click();
  await expect(files(page)).toBeVisible();
}

// openFile opens the file at path from the tree, expanding the folders on the
// way.
export async function openFile(page: Page, path: string) {
  const names = path.split("/");
  for (const name of names.slice(0, -1)) await entry(page, name).click();
  await entry(page, names.at(-1) ?? path).click();
  await expect(heading(page)).toHaveText(names.at(-1) ?? path);
}
