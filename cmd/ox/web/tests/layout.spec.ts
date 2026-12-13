import type { Page } from "@playwright/test";
import { fileDirectory } from "./fileDirectory.ts";
import { expect, test } from "./oxd.ts";

const sessions = (page: Page) => page.getByRole("navigation", { name: "Sessions" });
const noSession = (page: Page) => page.getByRole("heading", { name: "No Session Selected" });
const resizeSidebar = (page: Page) => page.getByRole("separator", { name: "Resize Sidebar" });

// drag drags the handle's center travel pixels rightward with the mouse.
async function drag(page: Page, handle: ReturnType<Page["getByRole"]>, travel: number) {
  const box = (await handle.boundingBox())!;
  const x = Math.round(box.x + box.width / 2);
  const y = Math.round(box.y + box.height / 2);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + travel, y);
  await page.mouse.up();
}

const value = async (handle: ReturnType<Page["getByRole"]>) => Number(await handle.getAttribute("aria-valuenow"));

test("picks the phone layout before the stylesheet loads", async ({ page }) => {
  test.skip(test.info().project.name === "desktop", "Chromium holds the script until the stylesheet applies");
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/*.css", async (route) => {
    await released;
    await route.continue();
  });
  await page.goto("/", { waitUntil: "commit" });
  await expect(page.getByRole("button", { name: "Add Workspace" })).toBeVisible();
  await expect(noSession(page)).toHaveCount(0);
  release();
});

test.describe("desktop", () => {
  test.beforeEach(() => test.skip(test.info().project.name !== "desktop", "covers the desktop layout"));

  test("resizes the sidebar by dragging and by arrow keys", async ({ page }) => {
    await page.goto("/");
    const handle = resizeSidebar(page);
    await expect(handle).toHaveAttribute("aria-valuenow", /\d/);
    const start = await value(handle);

    await drag(page, handle, 40);
    await expect(handle).toHaveAttribute("aria-valuenow", String(start + 40));

    await drag(page, handle, 1000);
    await expect(handle).toHaveAttribute("aria-valuenow", (await handle.getAttribute("aria-valuemax"))!);

    await drag(page, handle, -1000);
    await expect(handle).toHaveAttribute("aria-valuenow", (await handle.getAttribute("aria-valuemin"))!);

    const min = await value(handle);
    await handle.focus();
    await page.keyboard.press("ArrowRight");
    await expect(handle).toHaveAttribute("aria-valuenow", String(min + 10));
    await page.keyboard.press("ArrowLeft");
    await expect(handle).toHaveAttribute("aria-valuenow", String(min));
  });

  test("hides and shows the sidebar, keeping its width until reload", async ({ page }) => {
    await page.goto("/");
    const handle = resizeSidebar(page);
    await expect(handle).toHaveAttribute("aria-valuenow", /\d/);
    const start = await value(handle);
    await drag(page, handle, 40);
    const width = String(start + 40);
    await expect(handle).toHaveAttribute("aria-valuenow", width);

    const hide = page.getByRole("button", { name: "Hide Sidebar", expanded: true });
    await hide.click();
    await expect(sessions(page)).toBeHidden();
    await expect(handle).toHaveCount(0);
    const show = page.getByRole("button", { name: "Show Sidebar" });
    await expect(show).toHaveAttribute("aria-expanded", "false");

    await show.click();
    await expect(hide).toBeVisible();
    await expect(sessions(page)).toBeVisible();
    await expect(handle).toHaveAttribute("aria-valuenow", width);
    await expect(show).toHaveCount(0);

    await page.getByRole("button", { name: "Hide Sidebar" }).click();
    await expect(show).toBeVisible();
    await page.reload();
    await expect(sessions(page)).toBeVisible();
    await expect(handle).toHaveAttribute("aria-valuenow", String(start));
    await expect(show).toHaveCount(0);
  });

  test("switches layouts at the phone width and resets the sidebar", async ({ page }) => {
    await page.setViewportSize({ width: 700, height: 900 });
    await page.goto("/");
    await expect(sessions(page)).toBeVisible();
    await expect(noSession(page)).toHaveCount(0);

    await page.setViewportSize({ width: 701, height: 900 });
    await expect(noSession(page)).toBeVisible();
    const handle = resizeSidebar(page);
    await expect(handle).toHaveAttribute("aria-valuenow", /\d/);
    const start = await value(handle);
    await drag(page, handle, 40);
    await expect(handle).toHaveAttribute("aria-valuenow", String(start + 40));
    await page.getByRole("button", { name: "Hide Sidebar" }).click();
    const show = page.getByRole("button", { name: "Show Sidebar" });
    await expect(show).toBeVisible();

    await page.setViewportSize({ width: 700, height: 900 });
    await expect(sessions(page)).toBeVisible();
    await expect(noSession(page)).toHaveCount(0);
    await expect(show).toHaveCount(0);

    await page.setViewportSize({ width: 701, height: 900 });
    await expect(noSession(page)).toBeVisible();
    await expect(sessions(page)).toBeVisible();
    await expect(handle).toHaveAttribute("aria-valuenow", String(start));
  });

  test.describe("with a session selected", () => {
    test.use({
      scene: {
        directories: { Aa1: fileDirectory, Bb2: { file_contents: { "beta.txt": "Beta notes" } } },
        workspaces: [
          {
            name: "atlas",
            ago: 60,
            sessions: [{ id: "Aa1", label: "Alpha", state: "idle", ago: 10 }],
          },
          {
            name: "beacon",
            ago: 65,
            sessions: [{ id: "Bb2", label: "Beta", state: "idle", ago: 5 }],
          },
        ],
      },
    });

    const files = (page: Page) => page.getByRole("button", { name: "Files", exact: true });
    const inspector = (page: Page) => page.getByRole("complementary", { name: "Files" });
    const resizeInspector = (page: Page) => page.getByRole("separator", { name: "Resize Inspector" });

    test("opens the inspector at first and resizes it by dragging and by arrow keys", async ({ page }) => {
      await page.goto("/#Aa1");
      await expect(files(page)).toHaveAttribute("aria-pressed", "true");
      await expect(inspector(page)).toBeVisible();
      const handle = resizeInspector(page);
      await expect(handle).toHaveAttribute("aria-valuenow", "260");
      const start = await value(handle);

      await drag(page, handle, -40);
      await expect(handle).toHaveAttribute("aria-valuenow", String(start + 40));

      await drag(page, handle, -1000);
      await expect(handle).toHaveAttribute("aria-valuenow", (await handle.getAttribute("aria-valuemax"))!);

      await drag(page, handle, 1000);
      await expect(handle).toHaveAttribute("aria-valuenow", (await handle.getAttribute("aria-valuemin"))!);

      const min = await value(handle);
      await handle.focus();
      await page.keyboard.press("ArrowLeft");
      await expect(handle).toHaveAttribute("aria-valuenow", String(min + 10));
      await page.keyboard.press("ArrowRight");
      await expect(handle).toHaveAttribute("aria-valuenow", String(min));
      await inspector(page).getByRole("button", { name: "src" }).click();
      await expect(inspector(page).getByRole("button", { name: "rate #1.ts" })).toBeVisible();
    });

    test("resizes the file split by dragging and keeps its width when reopened", async ({ page }) => {
      await page.goto("/#Aa1/files/README.md");
      await expect(page.getByRole("region", { name: "File preview" })).toBeVisible();
      await expect(page.getByRole("textbox", { name: "Message" })).toBeVisible();
      const handle = page.getByRole("separator", { name: "Resize File" });
      await expect(handle).toHaveAttribute("aria-valuenow", /\d/);
      const width = String((await value(handle)) + 40);
      await drag(page, handle, -40);
      await expect(handle).toHaveAttribute("aria-valuenow", width);

      await page.getByRole("button", { name: "Close File" }).click();
      await expect(handle).toHaveCount(0);
      await inspector(page).getByRole("button", { name: "README.md" }).click();
      await expect(handle).toHaveAttribute("aria-valuenow", width);
    });

    test("closes the inspector with Files and restores its width", async ({ page }) => {
      await page.goto("/#Aa1");
      await expect(files(page)).toHaveAttribute("aria-pressed", "true");
      const handle = resizeInspector(page);
      await expect(handle).toHaveAttribute("aria-valuenow", /\d/);
      const width = String((await value(handle)) + 40);
      await drag(page, handle, -40);
      await expect(handle).toHaveAttribute("aria-valuenow", width);

      await files(page).click();
      await expect(files(page)).toHaveAttribute("aria-pressed", "false");
      await expect(handle).toHaveCount(0);
      await expect(inspector(page)).toHaveCount(0);

      await files(page).click();
      await expect(inspector(page)).toBeVisible();
      await expect(handle).toHaveAttribute("aria-valuenow", width);
      await expect(inspector(page).getByRole("button", { name: "README.md" })).toBeVisible();
    });

    test("each session keeps its open file, its Files pane, and their widths", async ({ page }) => {
      const select = (name: string) => sessions(page).getByRole("button", { name, exact: true }).click();
      const preview = page.getByRole("region", { name: "File preview" });
      const resizeFile = page.getByRole("separator", { name: "Resize File" });
      await page.goto("/#Aa1");
      await inspector(page).getByRole("button", { name: "README.md" }).click();
      await expect(preview).toHaveText("Root notes");
      await expect(resizeFile).toHaveAttribute("aria-valuenow", /\d/);
      const fileWidth = String((await value(resizeFile)) + 40);
      await drag(page, resizeFile, -40);
      await expect(resizeFile).toHaveAttribute("aria-valuenow", fileWidth);
      const inspectorWidth = String((await value(resizeInspector(page))) + 30);
      await drag(page, resizeInspector(page), -30);
      await expect(resizeInspector(page)).toHaveAttribute("aria-valuenow", inspectorWidth);

      await select("Beta");
      await expect(page).toHaveURL(/#Bb2$/);
      await expect(page.getByRole("heading", { name: "Beta" })).toBeVisible();
      await expect(preview).toHaveCount(0);
      await expect(files(page)).toHaveAttribute("aria-pressed", "true");
      await expect(inspector(page).getByRole("button", { name: "beta.txt" })).toBeVisible();
      await expect(resizeInspector(page)).toHaveAttribute("aria-valuenow", "260");
      await inspector(page).getByRole("button", { name: "beta.txt" }).click();
      await expect(resizeFile).not.toHaveAttribute("aria-valuenow", fileWidth);

      await select("Alpha");
      await expect(page).toHaveURL(/#Aa1\/files\/README\.md$/);
      await expect(preview).toHaveText("Root notes");
      await expect(inspector(page).getByRole("button", { name: "README.md" })).toHaveAttribute("aria-current", "page");
      await expect(resizeFile).toHaveAttribute("aria-valuenow", fileWidth);
      await expect(resizeInspector(page)).toHaveAttribute("aria-valuenow", inspectorWidth);
      await files(page).click();
      await page.getByRole("button", { name: "Close File" }).click();
      await expect(preview).toHaveCount(0);

      await select("Beta");
      await expect(page).toHaveURL(/#Bb2\/files\/beta\.txt$/);
      await expect(inspector(page)).toBeVisible();
      await select("Alpha");
      await expect(page).toHaveURL(/#Aa1$/);
      await expect(preview).toHaveCount(0);
      await expect(inspector(page)).toHaveCount(0);
      await select("Alpha");
      await expect(page).toHaveURL(/#Aa1$/);
    });

    test("a desktop-selected file above a phone-pushed session returns to Files on phone", async ({ page }) => {
      await page.setViewportSize({ width: 700, height: 900 });
      await page.goto("/");
      await sessions(page).getByRole("button", { name: "Alpha", exact: true }).click();
      await expect(page.getByRole("heading", { name: "Alpha", exact: true })).toBeVisible();
      await page.setViewportSize({ width: 1024, height: 900 });
      await expect(files(page)).toHaveAttribute("aria-pressed", "true");
      await inspector(page).getByRole("button", { name: "README.md" }).click();
      await page.setViewportSize({ width: 700, height: 900 });
      await expect(page.getByRole("heading", { name: "README.md" })).toBeVisible();
      await page.getByRole("button", { name: "Back" }).click();
      await expect(page.getByRole("heading", { name: "Files" })).toBeVisible();
    });

    test("keeps the linked file across the breakpoint and reveals its listed ancestors", async ({ page }) => {
      await page.goto("/#Aa1/files/src/second.ts");
      const file = page.getByRole("heading", { name: "second.ts" });
      await expect(file).toBeVisible();
      const preview = page.getByRole("region", { name: "File preview" });
      await expect(preview).toContainText("const secondRate = 2;");
      await expect(inspector(page).getByRole("button", { name: "second.ts" })).toHaveAttribute("aria-current", "page");
      await page.setViewportSize({ width: 700, height: 900 });
      await expect(file).toBeVisible();
      await expect(preview).toContainText("const secondRate = 2;");
      await expect(inspector(page)).toHaveCount(0);
      await page.getByRole("button", { name: "Back" }).click();
      await expect(page.getByRole("heading", { name: "Files" })).toBeVisible();
      await expect(page.getByRole("button", { name: "second.ts" })).toBeVisible();
    });
  });
});
