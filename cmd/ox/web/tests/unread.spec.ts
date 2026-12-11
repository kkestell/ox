import type { Page } from "@playwright/test";
import { expect, test } from "./oxd.ts";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const isPhone = () => test.info().project.name !== "desktop";

// recorded is the live list of params the page sends for method, from now on.
const recorded = (page: Page, method: string) => {
  const params: unknown[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.postDataJSON()?.method === method)
      params.push(request.postDataJSON().params);
  });
  return params;
};

type Shown = { title: string; body: string; closed: boolean };

// Stub is what stub's init script leaves on the page: the notifications the
// page showed, how many times it asked for permission, and a way to change
// the page's visibility and focus.
type Stub = {
  shown: (Shown & EventTarget)[];
  asks: number;
  attend(visible: boolean, focused: boolean): void;
};

// stub makes the page report its visibility and focus as given, and replaces
// the browser's notifications with ones it records. Asking for permission
// grants it.
async function stub(page: Page, init: { visible: boolean; focused: boolean; permission: NotificationPermission }) {
  await page.addInitScript((init) => {
    let { visible, focused, permission } = init;
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => (visible ? "visible" : "hidden"),
    });
    document.hasFocus = () => focused;
    const stub: Stub = {
      shown: [],
      asks: 0,
      attend(nextVisible, nextFocused) {
        if (nextVisible !== visible) {
          visible = nextVisible;
          document.dispatchEvent(new Event("visibilitychange"));
        }
        if (nextFocused !== focused) {
          focused = nextFocused;
          dispatchEvent(new Event(focused ? "focus" : "blur"));
        }
      },
    };
    class RecordedNotification extends EventTarget {
      static get permission() {
        return permission;
      }
      static requestPermission() {
        stub.asks++;
        permission = "granted";
        return Promise.resolve(permission);
      }
      title: string;
      body: string;
      closed = false;
      constructor(title: string, options?: NotificationOptions) {
        super();
        this.title = title;
        this.body = options?.body ?? "";
        stub.shown.push(this);
      }
      close() {
        this.closed = true;
      }
    }
    Object.defineProperty(window, "Notification", { configurable: true, writable: true, value: RecordedNotification });
    (globalThis as unknown as { stub: Stub }).stub = stub;
  }, init);
}

const shown = (page: Page) =>
  page.evaluate(() =>
    (globalThis as unknown as { stub: Stub }).stub.shown.map(({ title, body, closed }) => ({ title, body, closed })),
  );
const asks = (page: Page) => page.evaluate(() => (globalThis as unknown as { stub: Stub }).stub.asks);
const attend = (page: Page, visible: boolean, focused: boolean) =>
  page.evaluate(([v, f]) => (globalThis as unknown as { stub: Stub }).stub.attend(v, f), [visible, focused]);
// clickOpen clicks the open notification titled title.
const clickOpen = (page: Page, title: string) =>
  page.evaluate((title) => {
    const { shown } = (globalThis as unknown as { stub: Stub }).stub;
    shown.find((n) => n.title === title && !n.closed)!.dispatchEvent(new Event("click"));
  }, title);

test.describe("marking read", () => {
  const one = "Un1One00aaa";
  const two = "Un2Two00aaa";
  test.use({
    scene: {
      workspaces: [
        {
          name: "quartz",
          ago: 100,
          sessions: [
            { id: one, label: "Unread one", state: "idle", unread: 4, ago: 20 },
            { id: two, label: "Unread two", state: "idle", unread: 6, ago: 10 },
          ],
        },
      ],
    },
  });

  test("marks the selected session read while the page is visible and focused", async ({ page }) => {
    await stub(page, { visible: false, focused: false, permission: "default" });
    const marks = recorded(page, "session/mark_read");
    await page.goto(`/#${one}`);
    await expect(page.getByRole("heading", { name: "Unread one", exact: true })).toBeVisible();
    await attend(page, true, false);
    await expect(page.getByRole("heading", { name: "Unread one", exact: true })).toBeVisible();
    expect(marks).toEqual([]);

    await attend(page, true, true);
    await expect.poll(() => marks).toEqual([{ session_id: one, through: 4 }]);
    if (isPhone()) await button(page, "Back").click();
    await expect(button(page, "Unread one")).not.toHaveAccessibleDescription("Unread");
    await expect(button(page, "Unread two")).toHaveAccessibleDescription("Unread");

    await button(page, "Unread two").click();
    await expect
      .poll(() => marks)
      .toEqual([
        { session_id: one, through: 4 },
        { session_id: two, through: 6 },
      ]);
  });

  test("a refused session load on reconnect leaves the session unread", async ({ page, oxd }) => {
    await stub(page, { visible: true, focused: true, permission: "granted" });
    const marks = recorded(page, "session/mark_read");
    await page.goto(`/#${one}`);
    await expect.poll(() => marks).toEqual([{ session_id: one, through: 4 }]);

    // The session finishes another turn while the loaded page is hidden.
    await attend(page, false, false);
    await oxd.notify("session/unread", { session_id: one, unread: 5 });
    await expect.poll(() => shown(page)).toEqual([{ title: "Unread one", body: "Turn ended", closed: false }]);

    // The listing still holds the session, but its fresh load is refused.
    await page.route(
      (url) => url.pathname === "/rpc",
      async (route) => {
        const request = route.request().postDataJSON();
        if (request.method === "session/get") request.params.session_id = "missing";
        await route.continue({ postData: request });
      },
    );
    await attend(page, true, true);
    await expect(page.getByRole("heading", { name: "Can’t Load Session" })).toBeVisible();
    expect(marks).toEqual([{ session_id: one, through: 4 }]);
    if (isPhone()) await button(page, "Back").click();
    await expect(button(page, "Unread one")).toHaveAccessibleDescription("Unread");
  });
});

test.describe("notifications", () => {
  const parser = "Nt1Par00aaa";
  const docs = "Nt2Doc00aaa";
  test.use({
    scene: {
      workspaces: [
        {
          name: "slate",
          ago: 100,
          sessions: [
            { id: parser, label: "Fix the parser", state: "idle", ago: 20 },
            { id: docs, label: "Tidy the docs", state: "idle", ago: 10 },
          ],
        },
      ],
    },
  });
  const turn = (closed: boolean, title = "Fix the parser") => ({ title, body: "Turn ended", closed });

  test("an unread turn while the page is hidden posts a notification, withdrawn once read, and a click opens its session", async ({
    page,
    oxd,
  }) => {
    await stub(page, { visible: true, focused: true, permission: "default" });
    const marks = recorded(page, "session/mark_read");
    await page.goto("/");
    await page.getByRole("radio", { name: "Archived", exact: true }).click();
    await expect.poll(() => asks(page)).toBe(1);
    await page.keyboard.press("Escape");
    await page.getByRole("radio", { name: "Workspaces", exact: true }).click();
    expect(await asks(page)).toBe(1);

    await attend(page, false, false);
    await oxd.notify("session/unread", { session_id: parser, unread: 3 });
    await expect.poll(() => shown(page)).toEqual([turn(false)]);
    await oxd.notify("session/unread", { session_id: parser, unread: 5 });
    await expect.poll(() => shown(page)).toEqual([turn(true), turn(false)]);
    await oxd.notify("session/unread", { session_id: docs, unread: 2 });
    await expect.poll(() => shown(page)).toEqual([turn(true), turn(false), turn(false, "Tidy the docs")]);

    await clickOpen(page, "Fix the parser");
    await expect.poll(() => shown(page)).toEqual([turn(true), turn(true), turn(false, "Tidy the docs")]);
    await expect(page).toHaveURL(new RegExp(`#${parser}$`));
    expect(marks).toEqual([]);

    await attend(page, true, true);
    await expect.poll(() => marks).toEqual([{ session_id: parser, through: 5 }]);
    await oxd.notify("session/read", { session_id: docs });
    await expect.poll(() => shown(page)).toEqual([turn(true), turn(true), turn(true, "Tidy the docs")]);

    await oxd.notify("session/unread", { session_id: parser, unread: 6 });
    await expect
      .poll(() => marks)
      .toEqual([
        { session_id: parser, through: 5 },
        { session_id: parser, through: 6 },
      ]);
    expect(await shown(page)).toHaveLength(3);
  });

  test("an approval while the page is hidden posts a notification, withdrawn once the session no longer waits", async ({
    page,
    oxd,
  }) => {
    await stub(page, { visible: false, focused: false, permission: "granted" });
    await page.goto("/");
    await expect(button(page, "Fix the parser")).toBeVisible();

    await oxd.notify("session/update", { session_id: parser, type: "state", state: "requires_action" });
    await oxd.notify("session/update", { session_id: parser, type: "approval", request_id: "r1", request: {} });
    const approval = (closed: boolean) => ({ title: "Fix the parser", body: "Waiting for approval", closed });
    await expect.poll(() => shown(page)).toEqual([approval(false)]);

    await oxd.notify("session/update", { session_id: parser, type: "approval_answered", request_id: "r1" });
    await oxd.notify("session/update", { session_id: parser, type: "state", state: "running" });
    await expect.poll(() => shown(page)).toEqual([approval(true)]);
  });
});
