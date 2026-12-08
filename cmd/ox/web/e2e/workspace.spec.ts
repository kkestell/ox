import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { Locator, Page, Request, Route } from "@playwright/test";
import { fakeConfig } from "./services";
import {
  addWorkspace,
  clocked,
  entry,
  expect,
  files,
  fileTab,
  gitRepo,
  hold,
  isRequest,
  location,
  menuItem,
  model,
  newDraft,
  newSession,
  newSessionButton,
  openFile,
  openMenu,
  openModelPicker,
  permissionMode,
  prompt,
  replies,
  rpcCalls,
  send,
  sessionButton,
  sessionItem,
  sessions,
  showFiles,
  showPage,
  test,
  togglePanel,
  workspaceSection,
} from "./ui";

// folder is the file tree's item for the folder called name, holding its listing.
const folder = (page: Page, name: string) =>
  files(page)
    .getByRole("listitem")
    .filter({ has: page.getByRole("button", { name, exact: true }) });
const viewer = (page: Page) => page.getByRole("region", { name: "File" });
const pane = viewer;
// scroller is the file's text, which scrolls inside the pane.
const scroller = (page: Page) => viewer(page).getByRole("document");

// changesRow is the file tree's first row, with the branch and the totals.
const changesRow = (page: Page) => files(page).getByRole("region", { name: "Changes" });

// requests collects each request for method the page posts from now on.
function requests(page: Page, method: string) {
  const posted: Request[] = [];
  page.on("request", (request) => {
    if (isRequest(method)(request)) posted.push(request);
  });
  return posted;
}

// tick advances the page's clock one tick and returns the first request for
// method that follows.
async function tick(page: Page, method: string) {
  const next = page.waitForRequest(isRequest(method));
  await page.clock.runFor(1000);
  return next;
}

// answered runs the page's clock until it has sent a second request for
// method about path. The page repeats a request only once the last one is
// answered, so the first request's answer has then been applied. An answer
// itself arrives over the event stream, not as the request's response.
async function answered(page: Page, method: string, path: string) {
  const posted = requests(page, method);
  await expect
    .poll(async () => {
      await page.clock.runFor(1000);
      return posted.filter((request) => request.postDataJSON().params.path === path).length;
    })
    .toBeGreaterThanOrEqual(2);
}

const setVisibility = (page: Page, state: "hidden" | "visible") =>
  page.evaluate((state) => {
    Object.defineProperty(document, "visibilityState", { value: state, configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
  }, state);

const width = async (locator: Locator) => (await locator.boundingBox())?.width ?? 0;

// near polls locator's width until it is within a pixel of expected.
const near = (locator: Locator, expected: number) =>
  expect.poll(async () => Math.abs((await width(locator)) - expected)).toBeLessThanOrEqual(1);

// drag moves the separator named label dx pixels along the x axis with the
// given mouse button.
async function drag(page: Page, label: string, dx: number, button: "left" | "right" = "left") {
  const box = await page.getByRole("separator", { name: label }).boundingBox();
  if (!box) throw new Error(`no ${label} separator`);
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x, y);
  await page.mouse.down({ button });
  await page.mouse.move(box.x + dx, y, { steps: 5 });
  await page.mouse.up({ button });
}

test("a malformed session link still lists workspaces", async ({ page, services }) => {
  await page.goto(`${services.url}/#%`);
  await addWorkspace(page, services.workspace);
  await expect(
    workspaceSection(page, services.workspace).getByRole("heading", { name: basename(services.workspace) }),
  ).toBeVisible();
});

test("a workspace added with a trailing slash is named for its directory", async ({ page, services }) => {
  await page.goto(services.url);
  await addWorkspace(page, `${services.workspace}/`);
});

test("a draft holds Send until the session list loads", async ({ page, services }) => {
  const list = await hold(page, "workspace/list");
  await page.goto(services.url);
  await list.arrived;
  await addWorkspace(page, services.workspace);
  await newSessionButton(page).click();
  await prompt(page).fill("draft before catalog");
  await expect(send(page)).toBeDisabled();
  list.release();
  await expect(send(page)).toBeEnabled();
});

test("a draft keeps its permission mode through a relay restart", async ({ ox: page, services }) => {
  const creates = rpcCalls(page, "session/create");
  await newDraft(page);
  await prompt(page).fill("draft through a restart");
  await expect(permissionMode(page)).toHaveValue("manual");
  await permissionMode(page).selectOption("auto");
  const reconnect = await hold(page, "workspace/list");
  await services.restartRelay();
  await reconnect.arrived;
  await expect(send(page)).toBeDisabled();
  await expect(permissionMode(page)).toBeDisabled();
  await expect(model(page)).toBeDisabled();
  await prompt(page).press("Enter");
  reconnect.release();
  await expect(send(page)).toBeEnabled();
  await expect(permissionMode(page)).toHaveValue("auto");
  await expect(prompt(page)).toHaveValue("draft through a restart");
  expect(creates).toEqual([]);
});

test.describe("with two harnesses", () => {
  test.use({
    config: {
      ...fakeConfig,
      harnesses: {
        ...fakeConfig.harnesses,
        ur: {
          models: [
            { id: "deepseek/deepseek-v4.1-flash-1017", name: "DeepSeek", efforts: [{ id: "low", name: "Low" }] },
          ],
        },
      },
    },
  });

  test("a draft keeps its permission mode when the harness changes", async ({ ox: page }) => {
    await newDraft(page);
    await permissionMode(page).selectOption("auto");
    await openModelPicker(page);
    await page.getByRole("option", { name: "DeepSeek" }).click();
    await expect(model(page)).toContainText("DeepSeek");
    await expect(permissionMode(page)).toHaveValue("auto");
  });
});

test.describe(() => {
  const fake = fakeConfig.harnesses.fake;
  test.use({
    config: {
      ...fakeConfig,
      harnesses: { fake: { ...fake, models: fake.models.map((model) => ({ ...model, efforts: [] })) } },
      defaults: { ...fakeConfig.defaults, effort: "" },
      titling: { ...fakeConfig.titling, effort: "" },
    },
  });

  test("a model without efforts creates a session without effort", async ({ ox: page }) => {
    await newDraft(page);
    await prompt(page).fill("no effort");
    const create = page.waitForRequest(isRequest("session/create"));
    await send(page).click();
    expect((await create).postDataJSON().params).not.toHaveProperty("effort");
    await expect(replies(page)).toHaveText(["You said: no effort"]);
  });
});

test("a cancelled add cannot settle the next add dialog", async ({ page, services }) => {
  await page.goto(services.url);
  const dialog = page.getByRole("dialog", { name: "Add workspace" });
  const directory = dialog.getByRole("textbox", { name: "Directory" });
  const first = await hold(page, "workspace/create");
  await page.getByRole("button", { name: "Add workspace" }).click();
  await directory.fill("/");
  await dialog.getByRole("button", { name: "Add", exact: true }).click();
  await first.arrived;
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("button", { name: "Add workspace" }).click();
  await directory.fill(services.workspace);
  first.release();
  await expect(workspaceSection(page, "/")).toBeVisible();
  await expect(directory).toHaveValue(services.workspace);
  await dialog.getByRole("button", { name: "Add", exact: true }).click();
  await expect(workspaceSection(page, services.workspace)).toBeVisible();
});

test("Remove workspace gives its reason while sessions remain, archived ones included", async ({
  ox: page,
  services,
}) => {
  const workspace = workspaceSection(page, services.workspace);
  const removeItem = async () => menuItem(await openMenu(workspace), "Remove workspace");
  await newSession(page, "hello");
  const remove = await removeItem();
  await expect(remove).toBeDisabled();
  await expect(remove).toHaveAccessibleDescription("Delete its sessions first");
  await page.keyboard.press("Escape");

  // An archived session, hidden or shown, still keeps the workspace.
  await menuItem(await openMenu(sessionItem(page, "hello")), "Archive").click();
  await expect(sessionButton(page, "hello")).toHaveCount(0);
  const archived = await removeItem();
  await expect(archived).toBeDisabled();
  await expect(archived).toHaveAccessibleDescription("Delete its sessions first, including archived ones");
  await page.keyboard.press("Escape");
  await menuItem(await openMenu(workspace), "Show archived").click();
  await menuItem(await openMenu(sessionItem(page, "hello")), "Delete").click();
  await page.getByRole("alertdialog", { name: "Delete session?" }).getByRole("button", { name: "Delete" }).click();
  await expect(sessionButton(page, "hello")).toHaveCount(0);
  await expect(await removeItem()).toBeEnabled();
});

test("Remove workspace waits for its last session's delete to be answered", async ({ ox: page, services }) => {
  const workspace = workspaceSection(page, services.workspace);
  const removeItem = async () => menuItem(await openMenu(workspace), "Remove workspace");
  await newSession(page, "hello");
  const destroy = await hold(page, "session/destroy");
  await menuItem(await openMenu(sessionItem(page, "hello")), "Delete").click();
  await page.getByRole("alertdialog", { name: "Delete session?" }).getByRole("button", { name: "Delete" }).click();
  await destroy.arrived;
  const item = await removeItem();
  await expect(item).toBeDisabled();
  await expect(item).toHaveAccessibleDescription("Wait until Ox answers");
  await page.keyboard.press("Escape");
  destroy.release();
  await expect(await removeItem()).toBeEnabled();
});

test("removing a workspace asks first, removes its section before oxd answers, and shows a failure in the session list", async ({
  ox: page,
  services,
}) => {
  const workspace = workspaceSection(page, services.workspace);
  await menuItem(await openMenu(workspace), "Remove workspace").click();
  const dialog = page.getByRole("alertdialog", { name: "Remove workspace?" });
  await expect(dialog).toHaveAccessibleDescription(
    `This removes "${services.workspace}" from Ox. The directory stays on disk.`,
  );
  const removal = await hold(page, "workspace/remove");
  await dialog.getByRole("button", { name: "Remove", exact: true }).click();
  await removal.arrived;
  await expect(dialog).toBeHidden();
  await expect(workspace).toHaveCount(0);
  removal.fail("relay unavailable");
  await expect(sessions(page).getByRole("alert")).toHaveText("relay unavailable");
  await expect(workspace).toBeVisible();
});

test("removing a workspace discards its draft", async ({ ox: page, services }) => {
  const workspace = workspaceSection(page, services.workspace);
  await newDraft(page);
  await prompt(page).fill("unsent");
  await menuItem(await openMenu(workspace), "Remove workspace").click();
  const dialog = page.getByRole("alertdialog", { name: "Remove workspace?" });
  await dialog.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(workspace).toHaveCount(0);
  await expect(prompt(page)).toHaveCount(0);
});

test("the file tree lists folders first and hides `.git`", async ({ ox: page, services }) => {
  mkdirSync(join(services.workspace, "src"));
  mkdirSync(join(services.workspace, "lib"));
  mkdirSync(join(services.workspace, ".git"));
  writeFileSync(join(services.workspace, ".git", "HEAD"), "");
  writeFileSync(join(services.workspace, ".gitignore"), "");
  writeFileSync(join(services.workspace, "a.txt"), "");
  writeFileSync(join(services.workspace, "Makefile"), "");
  await newSession(page, "first");
  await showFiles(page);
  await expect(files(page)).toMatchAriaSnapshot(`
    - list:
      - /children: deep-equal
      - listitem:
        - button "lib"
      - listitem:
        - button "src"
      - listitem:
        - button ".gitignore"
      - listitem:
        - button "a.txt"
      - listitem:
        - button "Makefile"
  `);
  await expect(entry(page, ".git")).toHaveCount(0);
});

test("a worktree session's file tree holds only committed files", async ({ ox: page, services }) => {
  gitRepo(services.workspace);
  await newSessionButton(page).click();
  await expect(location(page)).toHaveValue("worktree");
  await prompt(page).fill("committed only");
  await send(page).click();
  await expect(replies(page)).toHaveText(["You said: committed only"]);
  await showFiles(page);
  await expect(entry(page, "committed.txt")).toBeVisible();
  await expect(entry(page, "untracked.txt")).toHaveCount(0);
});

clocked("each session keeps its own expanded folders", async ({ ox: page, services }) => {
  mkdirSync(join(services.workspace, "src"));
  writeFileSync(join(services.workspace, "src", "a.txt"), "");
  await newSession(page, "first");
  await showFiles(page);
  await newSession(page, "second");
  await sessionButton(page, "first").click();
  await entry(page, "src").click();
  await expect(files(page)).toMatchAriaSnapshot(`
    - list:
      - /children: deep-equal
      - listitem:
        - button "src" [expanded]
        - list:
          - listitem:
            - button "a.txt"
  `);

  await sessionButton(page, "second").click();
  await expect(entry(page, "src")).toHaveAttribute("aria-expanded", "false");
  await expect(entry(page, "a.txt")).toHaveCount(0);
  await sessionButton(page, "first").click();
  await expect(entry(page, "src")).toHaveAttribute("aria-expanded", "true");
  await expect(entry(page, "a.txt")).toBeVisible();

  // A tree shown for the first session lists through the second once the
  // second is selected, so deleting the first leaves it listing.
  await togglePanel(page).click();
  await expect(files(page)).toHaveCount(0);
  await showFiles(page);
  await expect(entry(page, "a.txt")).toBeVisible();
  await sessionButton(page, "second").click();
  await expect(entry(page, "src")).toHaveAttribute("aria-expanded", "false");
  await menuItem(await openMenu(sessionItem(page, "first")), "Delete").click();
  await page.getByRole("alertdialog", { name: "Delete session?" }).getByRole("button", { name: "Delete" }).click();
  await expect(sessionButton(page, "first")).toHaveCount(0);
  await answered(page, "session/list_folder", "");
  await expect(entry(page, "src")).toBeVisible();
  await expect(files(page).getByText("session not found")).toHaveCount(0);
});

clocked("the tree shows changes on disk", async ({ ox: page, services }) => {
  mkdirSync(join(services.workspace, "src"));
  writeFileSync(join(services.workspace, "src", "a.txt"), "");
  await newSession(page, "first");
  await showFiles(page);
  await entry(page, "src").click();
  await expect(entry(page, "a.txt")).toBeVisible();
  writeFileSync(join(services.workspace, "src", "b.txt"), "");
  writeFileSync(join(services.workspace, "c.txt"), "");
  await page.clock.runFor(1000);
  await expect(files(page)).toMatchAriaSnapshot(`
    - list:
      - /children: deep-equal
      - listitem:
        - button "src" [expanded]
        - list:
          - listitem:
            - button "a.txt"
          - listitem:
            - button "b.txt"
      - listitem:
        - button "c.txt"
  `);
});

clocked("the tree lists nothing while the page is hidden", async ({ ox: page, services }) => {
  writeFileSync(join(services.workspace, "a.txt"), "");
  await newSession(page, "first");
  await showFiles(page);
  await expect(entry(page, "a.txt")).toBeVisible();
  await setVisibility(page, "hidden");
  const listed = requests(page, "session/list_folder");
  await page.clock.runFor(3000);
  await setVisibility(page, "visible");
  const next = await tick(page, "session/list_folder");
  expect(listed[0]).toBe(next);
});

clocked("a relay error shows in place of a folder's listing until the next listing", async ({ ox: page, services }) => {
  mkdirSync(join(services.workspace, "src"));
  writeFileSync(join(services.workspace, "src", "a.txt"), "");
  await newSession(page, "first");
  await showFiles(page);
  const answers: [(route: Route) => Promise<void>, string | RegExp][] = [
    [(route) => route.fulfill({ status: 502, body: "relay unavailable" }), "relay unavailable"],
    [(route) => route.fulfill({ status: 502, body: "" }), /502/],
  ];
  await entry(page, "src").click();
  await expect(entry(page, "a.txt")).toBeVisible();
  for (const [answer, text] of answers) {
    const failing = (route: Route) => {
      const body = route.request().postDataJSON();
      if (body?.method !== "session/list_folder" || body.params.path !== "src") return route.fallback();
      return answer(route);
    };
    await page.route("**/rpc*", failing);
    await page.clock.runFor(1000);
    await expect(folder(page, "src").getByText(text)).toBeVisible();
    await expect(entry(page, "a.txt")).toHaveCount(0);
    await page.unroute("**/rpc*", failing);
    await page.clock.runFor(1000);
    await expect(entry(page, "a.txt")).toBeVisible();
  }
});

for (const [failure, fail] of [
  ["a 503", (route: Route) => route.fulfill({ status: 503, body: "unknown connection" })],
  ["a POST that cannot reach the relay", (route: Route) => route.abort()],
] as const) {
  clocked(`a lost connection keeps the last listing after ${failure}`, async ({ ox: page, services }) => {
    mkdirSync(join(services.workspace, "src"));
    writeFileSync(join(services.workspace, "src", "a.txt"), "");
    await newSession(page, "first");
    await showFiles(page);
    await prompt(page).fill("draft");
    await entry(page, "src").click();
    await expect(entry(page, "a.txt")).toBeVisible();
    const listing = (route: Route) => {
      const body = route.request().postDataJSON();
      if (body?.method !== "session/list_folder" || body.params.path !== "src") return route.fallback();
      return fail(route);
    };
    // The replacement stream stays down, so the status stays up to be read.
    const down = (route: Route) => route.abort();
    await page.route("**/events", down);
    await page.route("**/rpc*", listing);
    await page.clock.runFor(1000);
    const reconnecting = page.getByRole("status").filter({ hasText: "Reconnecting…" });
    await expect(reconnecting).toBeVisible();
    // A page that is still reconnecting offers no Reload button.
    await expect(page.getByRole("button", { name: "Reload" })).toHaveCount(0);
    await expect(entry(page, "a.txt")).toBeVisible();
    await expect(page.getByText("Could not reach ox")).toHaveCount(0);
    await page.unroute("**/rpc*", listing);
    await page.unroute("**/events", down);
    await page.clock.runFor(1000);
    await expect(page.getByRole("status").filter({ hasText: "Reconnecting…" })).toHaveCount(0);
    await expect(send(page)).toBeEnabled();
  });
}

clocked(
  "a request cut off after its connection was replaced leaves the new connection alone",
  async ({ ox: page, services }) => {
    mkdirSync(join(services.workspace, "src"));
    writeFileSync(join(services.workspace, "src", "a.txt"), "");
    await newSession(page, "first");
    await showFiles(page);
    await prompt(page).fill("draft");
    await entry(page, "src").click();
    await expect(entry(page, "a.txt")).toBeVisible();
    const stale = await hold(page, "session/list_folder", { path: "src" });
    await page.clock.runFor(1000);
    await stale.arrived;
    // The replacement stream stays down until the status has been read.
    const down = (route: Route) => route.abort();
    await page.route("**/events", down);
    await services.restartRelay();
    await expect(page.getByRole("status").filter({ hasText: "Reconnecting…" })).toBeVisible();
    await page.unroute("**/events", down);
    await page.clock.runFor(1000);
    await expect(send(page)).toBeEnabled({ timeout: 10_000 });
    const lists = rpcCalls(page, "workspace/list");
    stale.abort();
    await page.clock.runFor(3000);
    await expect(page.getByRole("status").filter({ hasText: "Reconnecting…" })).toHaveCount(0);
    await expect(send(page)).toBeEnabled();
    expect(lists).toEqual([]);
  },
);

clocked("a page shown while connected keeps a request in flight", async ({ ox: page, services }) => {
  mkdirSync(join(services.workspace, "src"));
  writeFileSync(join(services.workspace, "src", "a.txt"), "");
  await newSession(page, "first");
  await showFiles(page);
  const listing = await hold(page, "session/list_folder", { path: "src" });
  await entry(page, "src").click();
  await listing.arrived;
  await showPage(page);
  listing.release();
  await expect(entry(page, "a.txt")).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
});

clocked(
  "a lost connection keeps the tree and lists nothing until the page has reloaded",
  async ({ ox: page, services }) => {
    mkdirSync(join(services.workspace, "src"));
    mkdirSync(join(services.workspace, "lib"));
    writeFileSync(join(services.workspace, "src", "a.txt"), "");
    await newSession(page, "first");
    await showFiles(page);
    await prompt(page).fill("draft");
    await entry(page, "src").click();
    await expect(entry(page, "a.txt")).toBeVisible();
    // A listing in flight when the connection is lost.
    const inFlight = await hold(page, "session/list_folder", { path: "src" });
    await page.clock.runFor(1000);
    await inFlight.arrived;
    await page.route("**/events", (route) => route.abort());
    await services.restartRelay();
    await expect(page.getByRole("status").filter({ hasText: "Reconnecting…" })).toBeVisible();
    const listed = requests(page, "session/list_folder");

    await entry(page, "lib").click();
    await page.clock.runFor(3000);
    await expect(files(page)).toMatchAriaSnapshot(`
    - list:
      - /children: deep-equal
      - listitem:
        - button "lib" [expanded]
      - listitem:
        - button "src" [expanded]
        - list:
          - listitem:
            - button "a.txt"
  `);
    inFlight.release();

    const reload = await hold(page, "workspace/list");
    await page.unroute("**/events");
    // The last attempt may still be failing, so fire the reconnect timer until one gets through.
    let reloading = false;
    void reload.arrived.then(() => {
      reloading = true;
    });
    await expect
      .poll(async () => {
        await page.clock.runFor(1000);
        return reloading;
      })
      .toBe(true);
    await page.clock.runFor(3000);
    reload.release();
    await expect(send(page)).toBeEnabled();
    const next = await tick(page, "session/list_folder");
    expect(listed[0]).toBe(next);
  },
);

test("an unreadable folder says why, and an empty folder says Empty", async ({ ox: page, services }) => {
  const locked = join(services.workspace, "locked");
  mkdirSync(locked, { mode: 0o000 });
  mkdirSync(join(services.workspace, "empty"));
  try {
    await newSession(page, "first");
    await showFiles(page);
    await entry(page, "locked").click();
    await expect(folder(page, "locked").getByText("permission denied")).toBeVisible();
    await entry(page, "empty").click();
    await expect(folder(page, "empty").getByText("Empty", { exact: true })).toBeVisible();
  } finally {
    chmodSync(locked, 0o755);
  }
});

test("the file tree shows the branch and totals above the files", async ({ ox: page, services }) => {
  mkdirSync(join(services.workspace, "src"));
  gitRepo(services.workspace);
  writeFileSync(join(services.workspace, "committed.txt"), "edited\nmore\n");
  writeFileSync(join(services.workspace, "src", "new.txt"), "new\n");
  await newSession(page, "first");
  await showFiles(page);
  await expect(files(page)).toMatchAriaSnapshot(`
    - complementary "Files":
      - /children: deep-equal
      - heading "Files"
      - button "Toggle panel"
      - region "Changes": master +3 −1
      - list:
        - listitem:
          - button "src"
        - listitem:
          - button "committed.txt"
        - listitem:
          - button "untracked.txt"
  `);
});

test("the branch and totals stay in view as the file tree scrolls", async ({ ox: page, services }) => {
  gitRepo(services.workspace);
  for (let i = 0; i < 100; i++) writeFileSync(join(services.workspace, `file${String(i).padStart(3, "0")}.txt`), "");
  await newSession(page, "first");
  await showFiles(page);
  await entry(page, "file099.txt").scrollIntoViewIfNeeded();
  await expect(entry(page, "file099.txt")).toBeInViewport();
  await expect(changesRow(page)).toBeInViewport();
});

clocked("outside a Git repository the file tree shows no branch or counts", async ({ ox: page, services }) => {
  writeFileSync(join(services.workspace, "a.txt"), "a\n");
  const listed = rpcCalls(page, "session/list_changes");
  await newSession(page, "first");
  await showFiles(page);
  // The page lists the changes again only once the last listing is answered.
  await expect
    .poll(async () => {
      await page.clock.runFor(1000);
      return listed.length;
    })
    .toBeGreaterThanOrEqual(2);
  await expect(files(page)).toMatchAriaSnapshot(`
    - complementary "Files":
      - /children: deep-equal
      - heading "Files"
      - button "Toggle panel"
      - list:
        - listitem:
          - button "a.txt"
  `);
});

test.describe("on a wide screen", () => {
  test.use({ viewport: { width: 1600, height: 900 } });

  test.beforeEach(({ services }) => {
    mkdirSync(join(services.workspace, "src"));
    writeFileSync(join(services.workspace, "src", "a.txt"), "a\n");
    writeFileSync(join(services.workspace, "src", "b.txt"), "b\n");
  });

  test("dragging a sash resizes its panel within bounds, and only while the button is down", async ({ ox: page }) => {
    const nav = sessions(page);
    await newSession(page, "first");
    await showFiles(page);
    const before = await width(nav);
    await drag(page, "Resize sessions", 100, "right");
    await near(nav, before);
    await drag(page, "Resize sessions", 100);
    await near(nav, before + 100);
    // The drag ends with the button: a move over the sash leaves it in place.
    const sash = await page.getByRole("separator", { name: "Resize sessions" }).boundingBox();
    await page.mouse.move((sash?.x ?? 0) + 50, (sash?.y ?? 0) + 100);
    await near(nav, before + 100);
    await drag(page, "Resize sessions", 1000);
    await near(nav, 640);
    await drag(page, "Resize sessions", -1000);
    await near(nav, 160);

    const tree = files(page);
    const treeStart = await width(tree);
    await drag(page, "Resize panel", -100);
    await near(tree, treeStart + 100);

    // At a narrow window both side panels together leave the transcript its
    // minimum.
    await page.setViewportSize({ width: 960, height: 900 });
    await drag(page, "Resize sessions", 1000);
    await drag(page, "Resize panel", -1000);
    expect(await width(page.getByRole("main"))).toBeGreaterThanOrEqual(240);
  });

  test("at a 960 px window the session list's sash leaves the tab area 240 px beside the panel", async ({
    ox: page,
  }) => {
    await page.setViewportSize({ width: 960, height: 900 });
    await newSession(page, "first");
    await showFiles(page);
    await drag(page, "Resize sessions", 2000);
    await near(page.getByRole("main"), 240);
    await expect(files(page)).toBeInViewport({ ratio: 1 });
  });

  test("panel widths are page-wide, and whether the panel shows is too", async ({ ox: page }) => {
    const nav = sessions(page);
    await newSession(page, "first");
    await showFiles(page);
    await newSession(page, "second");
    await sessionButton(page, "first").click();
    await drag(page, "Resize sessions", 100);
    await drag(page, "Resize panel", -100);
    const [navWidth, treeWidth] = [await width(nav), await width(files(page))];

    await sessionButton(page, "second").click();
    await near(nav, navWidth);
    await near(files(page), treeWidth);
    await sessionButton(page, "first").click();
    await near(nav, navWidth);
    await near(files(page), treeWidth);

    await togglePanel(page).click();
    await sessionButton(page, "second").click();
    await expect(files(page)).toHaveCount(0);
  });
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test.beforeEach(({ services }) => {
    mkdirSync(join(services.workspace, "src"));
    writeFileSync(join(services.workspace, "src", "a.txt"), "a\n");
  });

  const openSessions = (page: Page) => page.getByRole("button", { name: "Open sessions" });
  const bar = (page: Page) => page.getByRole("toolbar", { name: "Session" });
  // tapBeside taps the page just past the drawer's edge on the side given.
  async function tapBeside(page: Page, drawer: Locator, side: "left" | "right") {
    // A trial tap waits for the drawer to finish sliding in.
    await drawer.tap({ trial: true });
    const box = await drawer.boundingBox();
    if (!box) throw new Error("the drawer is not open");
    const x = side === "right" ? box.x + box.width + 10 : box.x - 10;
    await page.touchscreen.tap(x, box.y + box.height / 2);
  }
  // showFile opens src/a.txt from the panel's drawer, which closes.
  async function showFile(page: Page) {
    await bar(page).getByRole("button", { name: "Toggle panel" }).tap();
    await entry(page, "src").tap();
    await entry(page, "a.txt").tap();
    await expect(viewer(page)).toBeVisible();
  }

  test("a lost connection shows above an open file", async ({ ox: page, services }) => {
    await newSession(page, "hello");
    await showFile(page);
    await page.route("**/events", (route) => route.abort());
    await services.restartRelay();
    await expect(viewer(page)).toBeVisible();
    await expect(page.getByRole("status").filter({ hasText: "Reconnecting…" })).toBeVisible();
  });

  test("the session list opens at load only when the URL names no session", async ({ ox: page }) => {
    await expect(sessions(page)).toBeVisible();
    await newSession(page, "first");
    await page.reload();
    await expect(replies(page)).toHaveText(["You said: first"]);
    await expect(sessions(page)).toBeHidden();
    await openSessions(page).tap();
  });

  test("the panel drawer closes on tapping outside, from its toggle by keyboard, or on opening a file", async ({
    ox: page,
  }) => {
    await newSession(page, "first");
    await bar(page).getByRole("button", { name: "Toggle panel" }).tap();
    await expect(files(page)).toBeVisible();
    await tapBeside(page, files(page), "left");
    await expect(files(page)).toHaveCount(0);
    await bar(page).getByRole("button", { name: "Toggle panel" }).tap();
    await expect(files(page)).toBeVisible();
    await files(page).getByRole("button", { name: "Toggle panel" }).press("Enter");
    await expect(files(page)).toHaveCount(0);
    await bar(page).getByRole("button", { name: "Toggle panel" }).tap();
    await entry(page, "src").tap();
    await entry(page, "a.txt").tap();
    await expect(files(page)).toHaveCount(0);
    await expect(viewer(page)).toBeVisible();
    await expect(page.getByRole("main")).toBeHidden();
  });

  test("the blank page leaves no scrim over the page after the panel was open in a session", async ({ ox: page }) => {
    await newSession(page, "first");
    await bar(page).getByRole("button", { name: "Toggle panel" }).tap();
    await expect(files(page)).toBeVisible();
    await page.evaluate(() => {
      window.location.hash = "";
    });
    await expect(togglePanel(page)).toHaveCount(0);
    await openSessions(page).tap();
    await expect(sessions(page)).toBeVisible();
  });

  test("crossing the breakpoint closes the drawer, and a wide drag leaves the drawer's width", async ({ ox: page }) => {
    const nav = sessions(page);
    await newSession(page, "first");
    await openSessions(page).tap();
    await expect(nav).toBeVisible();
    const drawer = await width(nav);

    await page.setViewportSize({ width: 1000, height: 844 });
    await expect(nav).toBeVisible();
    await expect(files(page)).toBeVisible();
    const wide = await width(nav);
    await drag(page, "Resize sessions", 100);
    await near(nav, wide + 100);

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(nav).toBeHidden();
    await openSessions(page).tap();
    await expect(nav).toBeVisible();
    await near(nav, drawer);
  });
});

test("clicking a file opens its tab and marks its row, and another file opens beside it", async ({
  ox: page,
  services,
}) => {
  mkdirSync(join(services.workspace, "src"));
  writeFileSync(join(services.workspace, "src", "a.txt"), "first\n");
  writeFileSync(join(services.workspace, "src", "b.txt"), "second\n");
  await newSession(page, "first");
  await showFiles(page);
  await entry(page, "src").click();
  const read = await hold(page, "session/read_file", { path: "src/a.txt" });
  await entry(page, "a.txt").click();
  await expect(fileTab(page, "a.txt")).toBeVisible();
  await expect(fileTab(page, "a.txt")).toHaveAccessibleDescription("src/a.txt");
  await read.arrived;
  await expect(pane(page)).toHaveText("");
  read.release();
  await expect(pane(page)).toHaveText("first");
  await expect(entry(page, "a.txt")).toHaveAttribute("aria-current", "true");

  await entry(page, "b.txt").click();
  await expect(fileTab(page, "b.txt")).toBeVisible();
  await expect(fileTab(page, "a.txt")).toHaveCount(0);
  await expect(pane(page)).toHaveText("second");
  await expect(entry(page, "b.txt")).toHaveAttribute("aria-current", "true");
  await expect(entry(page, "a.txt")).not.toHaveAttribute("aria-current");
});

clocked(
  "the pane keeps its scroll position across a re-read and a click on the open file",
  async ({ ox: page, services }) => {
    mkdirSync(join(services.workspace, "src"));
    writeFileSync(join(services.workspace, "src", "a.txt"), `first\n${`${"long line ".repeat(200)}\n`.repeat(400)}`);
    await newSession(page, "first");
    await showFiles(page);
    await openFile(page, "src/a.txt");
    await expect(pane(page)).toContainText("first");
    await pane(page).hover();
    await page.mouse.wheel(300, 2000);
    await expect(scroller(page)).toHaveJSProperty("scrollTop", 2000);
    await expect(scroller(page)).toHaveJSProperty("scrollLeft", 300);

    await answered(page, "session/read_file", "src/a.txt");
    await expect(scroller(page)).toHaveJSProperty("scrollTop", 2000);
    await expect(scroller(page)).toHaveJSProperty("scrollLeft", 300);

    await entry(page, "a.txt").click();
    await answered(page, "session/read_file", "src/a.txt");
    await expect(scroller(page)).toHaveJSProperty("scrollTop", 2000);
    await expect(scroller(page)).toHaveJSProperty("scrollLeft", 300);
  },
);

clocked("a re-read of an unchanged file keeps the text selected in the pane", async ({ ox: page, services }) => {
  mkdirSync(join(services.workspace, "src"));
  writeFileSync(join(services.workspace, "src", "main.go"), "package main\n\n// note\nfunc main() {}\n");
  await newSession(page, "first");
  await showFiles(page);
  await openFile(page, "src/main.go");
  await expect(pane(page)).toContainText("func main() {}");
  await pane(page).selectText();
  // Playwright has no web-first assertion for a selection.
  const selection = () => page.evaluate(() => getSelection()?.toString());
  await expect.poll(selection).toContain("func main() {}");
  const selected = await selection();
  await answered(page, "session/read_file", "src/main.go");
  await expect.poll(selection).toBe(selected);
});

clocked("the pane shows changes on disk and why a deleted file cannot be read", async ({ ox: page, services }) => {
  const a = join(services.workspace, "src", "a.txt");
  mkdirSync(join(services.workspace, "src"));
  writeFileSync(a, "first\n");
  await newSession(page, "first");
  await showFiles(page);
  await openFile(page, "src/a.txt");
  await expect(pane(page)).toHaveText("first");
  writeFileSync(a, "changed\n");
  await page.clock.runFor(1000);
  await expect(pane(page)).toHaveText("changed");
  rmSync(a);
  await page.clock.runFor(1000);
  await expect(pane(page)).toContainText("no such file or directory");
  await expect(fileTab(page, "a.txt")).toBeVisible();
  writeFileSync(a, "back\n");
  await page.clock.runFor(1000);
  await expect(pane(page)).toHaveText("back");
});

test("the pane keeps a file's carriage returns", async ({ ox: page, services }) => {
  const template = "let a = 1;\r\nlet b = 2;\rlet c = 3;\n\tindented\n";
  mkdirSync(join(services.workspace, "src"));
  writeFileSync(join(services.workspace, "src", "template.ts"), template);
  await newSession(page, "first");
  await showFiles(page);
  await openFile(page, "src/template.ts");
  await expect(fileTab(page, "template.ts")).toBeVisible();
  await expect(pane(page)).toHaveJSProperty("textContent", template);
});

clocked(
  "a read error shows in the pane until the next read, and a binary file says so",
  async ({ ox: page, services }) => {
    writeFileSync(join(services.workspace, "bin.dat"), "a\0b");
    await newSession(page, "first");
    await showFiles(page);
    const read = await hold(page, "session/read_file", { path: "bin.dat" });
    await entry(page, "bin.dat").click();
    await expect(fileTab(page, "bin.dat")).toBeVisible();
    await read.arrived;
    read.fail("relay unavailable");
    await expect(pane(page)).toHaveText("relay unavailable");
    await page.clock.runFor(1000);
    await expect(pane(page)).toHaveText("file is binary");
  },
);

test("a reload closes the open file", async ({ ox: page, services }) => {
  mkdirSync(join(services.workspace, "src"));
  writeFileSync(join(services.workspace, "src", "a.txt"), "a\n");
  await newSession(page, "first");
  await showFiles(page);
  await openFile(page, "src/a.txt");
  await page.reload();
  await expect(replies(page)).toHaveText(["You said: first"]);
  await showFiles(page);
  await expect(entry(page, "src")).toBeVisible();
  await expect(fileTab(page, "a.txt")).toHaveCount(0);
  await expect(viewer(page)).toHaveCount(0);
});
