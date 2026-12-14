import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./oxd.ts";

test.beforeEach(() => test.skip(test.info().project.name !== "desktop", "desktop tabs"));
test.use({
  scene: {
    workspaces: [
      {
        name: "atlas",
        ago: 60,
        sessions: [
          { id: "Aa1", label: "Alpha", state: "idle", ago: 10 },
          { id: "Bb2", label: "Beta", state: "idle", ago: 5 },
        ],
      },
    ],
    directories: {
      Aa1: {
        file_contents: {
          "guide.md": "# Guide",
          "one.txt": "First",
          "two.txt": "Second",
          "long.md": `${"Notes.\n\n".repeat(120)}# End of notes`,
        },
      },
    },
    histories: {
      Aa1: [
        { type: "prompt", text: "Show me." },
        { type: "text", text: "See [the guide](guide.md)." },
        { type: "done" },
      ],
    },
  },
});

const tab = (page: Page, name: string) => page.getByRole("tab", { name, exact: true });
const panel = (page: Page, name: string) => page.getByRole("tabpanel", { name, exact: true });
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

test("replaces previews, keeps files and selects open tabs through the tree, transcript and keyboard", async ({
  page,
}) => {
  await page.goto("/#Aa1");
  await expect(page.getByRole("tablist")).toHaveCount(0);
  await button(page, "one.txt").click();
  await expect(page).toHaveURL(/#Aa1\/files\/one\.txt$/);
  await expect(panel(page, "one.txt")).toHaveText("First");
  await expect(panel(page, "Chat")).toBeVisible();
  await expect(button(page, "Close Chat")).toHaveCount(0);
  await button(page, "guide.md").click();
  await expect(tab(page, "one.txt")).toHaveCount(0);
  await tab(page, "guide.md").dblclick();
  await button(page, "two.txt").click();
  await expect(panel(page, "two.txt")).toHaveText("Second");
  await expect(tab(page, "guide.md")).toHaveAttribute("aria-selected", "false");
  await button(page, "guide.md").click();
  await expect(panel(page, "guide.md")).toBeVisible();
  await tab(page, "guide.md").press("ArrowRight");
  await expect(tab(page, "two.txt")).toBeFocused();
  await expect(page).toHaveURL(/#Aa1\/files\/two\.txt$/);
  await button(page, "Files").click();
  await page.getByRole("link", { name: "the guide" }).click();
  await expect(page).toHaveURL(/#Aa1\/files\/guide\.md$/);
  await expect(tab(page, "guide.md")).toHaveAttribute("aria-selected", "true");
  await expect(button(page, "Files")).toHaveAttribute("aria-pressed", "false");
  await page.getByRole("textbox", { name: "Message" }).click();
  await expect(page).toHaveURL(/#Aa1$/);
  await panel(page, "guide.md").click();
  await expect(page).toHaveURL(/#Aa1\/files\/guide\.md$/);
  await button(page, "Close guide.md").click();
  await expect(page).toHaveURL(/#Aa1\/files\/two\.txt$/);
  await expect(panel(page, "two.txt")).toHaveText("Second");
  await button(page, "Close two.txt").click();
  await expect(page).toHaveURL(/#Aa1$/);
  await expect(page.getByRole("tablist")).toHaveCount(0);
});

test("keeps a file double-clicked in the tree", async ({ page }) => {
  await page.goto("/#Aa1");
  await button(page, "one.txt").dblclick();
  await expect(panel(page, "one.txt")).toHaveText("First");
  await button(page, "two.txt").click();
  await expect(panel(page, "two.txt")).toHaveText("Second");
  await expect(tab(page, "one.txt")).toHaveAttribute("aria-selected", "false");
});

test("keeps a file's place while hidden and shows both files after splitting", async ({ page }) => {
  await page.goto("/#Aa1/files/long.md");
  const notes = panel(page, "long.md");
  const end = notes.getByRole("heading", { name: "End of notes" });
  await expect(end).toBeVisible();
  await notes.getByRole("region", { name: "File preview" }).press("End");
  await expect(end).toBeInViewport();
  await tab(page, "long.md").dblclick();
  await button(page, "one.txt").click();
  await expect(panel(page, "one.txt")).toHaveText("First");
  await tab(page, "long.md").click();
  await expect(end).toBeInViewport();
  await split(tab(page, "one.txt"), notes, "right");
  await expect(panel(page, "one.txt")).toHaveText("First");
  await expect(end).toBeInViewport();
  await expect(panel(page, "Chat")).toBeVisible();
  await expect(page.getByRole("separator", { name: "Resize Split" })).toHaveCount(2);
});

async function split(tab: Locator, target: Locator, edge: "right" | "bottom") {
  const box = (await target.boundingBox())!;
  await tab.dragTo(target, {
    targetPosition: { x: box.width * (edge === "right" ? 0.9 : 0.5), y: box.height * (edge === "bottom" ? 0.9 : 0.5) },
  });
}

test("stacks chat and files, splits either way and restores the resized layout across sessions and reload", async ({
  page,
}) => {
  await page.goto("/#Aa1/files/one.txt");
  const lists = page.getByRole("tablist", { name: "Tabs" });
  const handle = page.getByRole("separator", { name: "Resize Split" });
  const chat = tab(page, "Chat");
  const one = tab(page, "one.txt");
  await expect(panel(page, "one.txt")).toHaveText("First");
  await chat.dragTo(panel(page, "one.txt"));
  await expect(lists).toHaveCount(1);
  await expect(handle).toHaveCount(0);
  await expect(page).toHaveURL(/#Aa1$/);
  await split(one, panel(page, "Chat"), "right");
  await expect(lists).toHaveCount(2);
  await expect(handle).toHaveAttribute("aria-orientation", "vertical");
  await handle.press("ArrowLeft");
  await expect.poll(async () => Number(await handle.getAttribute("aria-valuenow"))).toBeLessThan(50);
  await chat.dragTo(one);
  await expect(lists).toHaveCount(1);
  await chat.press("ArrowRight");
  await expect(one).toBeFocused();
  await expect(panel(page, "Chat")).toBeHidden();
  await split(chat, panel(page, "one.txt"), "bottom");
  await expect(handle).toHaveAttribute("aria-orientation", "horizontal");
  await handle.press("ArrowDown");
  const ratio = async () => Number(await handle.getAttribute("aria-valuenow"));
  await expect.poll(ratio).toBeGreaterThan(50);
  const before = await ratio();
  const box = (await handle.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + 50);
  await page.mouse.up();
  await expect.poll(ratio).toBeGreaterThan(before);
  const saved = String(await ratio());
  await button(page, "two.txt").click();
  await expect(one).toBeVisible();
  await expect(panel(page, "two.txt")).toHaveText("Second");
  await button(page, "Beta").click();
  await expect(page).toHaveURL(/#Bb2$/);
  await expect(lists).toHaveCount(0);
  await button(page, "Alpha").click();
  await expect(page).toHaveURL(/#Aa1\/files\/two\.txt$/);
  await expect(handle).toHaveAttribute("aria-valuenow", saved);
  await page.reload();
  await expect(lists).toHaveCount(2);
  await expect(handle).toHaveAttribute("aria-valuenow", saved);
  await expect(handle).toHaveAttribute("aria-orientation", "horizontal");
  await expect(one).toBeVisible();
  await expect(panel(page, "two.txt")).toHaveText("Second");
  await expect(page).toHaveURL(/#Aa1\/files\/two\.txt$/);
});
