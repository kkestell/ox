import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { imageFile, png } from "./imageFiles.ts";
import { expect, test } from "./oxd.ts";
import { newSessionIn } from "./sidebar.ts";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const editor = (page: Page) => page.getByRole("textbox", { name: "Message" });
const phone = () => test.info().project.name !== "desktop";
const sidebar = (page: Page) => page.getByRole("navigation", { name: "Sessions" });
const goSidebar = async (page: Page) => {
  if (!phone()) return;
  await button(page, "Back").click();
  await expect(sidebar(page)).toBeVisible();
};
const openFromHeading = async (page: Page, name: string) => {
  await sidebar(page).getByRole("heading", { name }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "New Session", exact: true }).click();
};
const workspace = (page: Page) => button(page, "Workspace");
test.use({
  colorScheme: "dark",
  scene: {
    workspaces: [
      { name: "zinc", ago: 60 },
      {
        name: "atlas",
        ago: 120,
        sessions: [{ id: "pinned", label: "Pinned session", state: "parked", ago: 45, pinned: true }],
      },
    ],
    plain_folders: ["ws-zinc"],
  },
});

test("opens local slots, lists saved drafts newest first, restores and discards them independently", async ({
  page,
}) => {
  const requests: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST") requests.push(r.postDataJSON().method);
  });
  await page.goto("/");
  await newSessionIn(page, "atlas").click();
  await expect(workspace(page)).toHaveText("atlas");
  const blank = page.url();
  if (phone()) {
    await goSidebar(page);
    await page.goForward();
    await expect(sidebar(page)).toBeVisible();
  } else {
    await newSessionIn(page, "atlas").click();
    await expect(page).toHaveURL(blank);
  }
  if (phone()) await page.goto(blank);
  else await page.reload();
  await expect(page).not.toHaveURL(/#new\//);
  await openFromHeading(page, "atlas");
  await expect(page.getByRole("heading", { name: "New Session" })).toBeVisible();
  if (phone()) await expect(button(page, "Files")).toHaveCount(0);
  else await expect(button(page, "Files")).toBeDisabled();
  await editor(page).fill("\n  First draft \nbody");
  await goSidebar(page);
  await newSessionIn(page, "atlas").click();
  const long = "Review the sidebar labels for the next release of the web client";
  const shortened = `${long.slice(0, 47).trimEnd()}…`;
  await editor(page).fill(long);
  await goSidebar(page);
  const list = sidebar(page).getByRole("region", { name: "atlas" }).getByRole("list");
  await expect(list.getByRole("button")).toHaveText([shortened, "First draft", "Pinned session"]);
  await expect(button(page, "First draft")).toHaveAccessibleDescription("Draft");
  await button(page, "First draft").click();
  await expect(page).toHaveURL(/#new\//);
  await page.reload();
  await expect(editor(page)).toHaveValue("\n  First draft \nbody");
  if (phone()) {
    await goSidebar(page);
    await page.goForward();
    await expect(editor(page)).toHaveValue("\n  First draft \nbody");
    await goSidebar(page);
  }
  const other = await page.context().newPage();
  await other.goto("/");
  await button(other, shortened).click();
  await expect(editor(other)).toHaveValue(long);
  const discard = async (name: string) => {
    await button(page, name).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Discard Draft" }).click();
    await expect(button(page, name)).toHaveCount(0);
  };
  await discard("First draft");
  const edited = "Review the sidebar labels";
  await editor(other).fill(edited);
  await page.reload();
  await expect(list.getByRole("button")).toHaveText([edited, "Pinned session"]);
  await other.close();
  await discard(edited);
  await expect(sidebar(page)).toBeVisible();
  expect(requests.filter((m) => ["session/get", "session/create", "session/destroy"].includes(m))).toEqual([]);
});

test("moves a draft between a repo, a plain folder and the exact added workspace", async ({ page, oxd }, info) => {
  const harbor = join(oxd.dir, "harbor");
  mkdirSync(harbor);
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", harbor, "-c", "user.name=Sam", "-c", "user.email=sam@example.invalid", ...args], {
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
    });
  git("init", "-q");
  git("commit", "-q", "--allow-empty", "-m", "Baseline");
  await page.goto("/");
  await openFromHeading(page, "zinc");
  await expect(workspace(page)).toHaveText("zinc");
  await expect(button(page, "Worktree")).toHaveCount(0);
  await editor(page).fill("Keep this draft");
  const pick = async (name: string) => {
    await workspace(page).click();
    await page.getByRole("menuitemradio", { name, exact: true }).click();
  };
  await pick("atlas");
  await expect(button(page, "Worktree")).toHaveText("New Worktree");
  await button(page, "Worktree").click();
  await page.getByRole("menuitemradio", { name: "Work Locally" }).click();
  await page.screenshot({ path: info.outputPath("work-locally.png") });
  const add = async () => {
    await workspace(page).click();
    await page.getByRole("menuitem", { name: "Add Workspace…" }).click();
  };
  await add();
  await button(page, "Cancel").click();
  await expect(workspace(page)).toHaveText("atlas");
  await add();
  await page.getByRole("textbox", { name: "Absolute path on Mac" }).fill(harbor);
  await button(page, "Add").click();
  await expect(workspace(page)).toHaveText("harbor");
  await expect(button(page, "Worktree")).toHaveText("Work Locally");
  await expect(editor(page)).toHaveValue("Keep this draft");
  const { workspaces } = await oxd.rpc("workspace/list", {});
  expect(workspaces.map((w) => w.path)).toContain(harbor);
});

test("locks a pending create, retains a refusal, then creates exactly once with the first image-only prompt", async ({
  page,
  oxd,
}, info) => {
  await page.goto("/");
  const requests: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && new URL(r.url()).pathname === "/rpc") requests.push(r.postDataJSON().method);
  });
  await newSessionIn(page, "atlas").click();
  const settings = page.getByRole("button", { name: /^Model:/ });
  const openModels = async () => {
    await settings.click();
    return page.getByRole("dialog", { name: "Model" });
  };
  const picker = await openModels();
  const search = picker.getByRole("combobox", { name: "Search models" });
  if (info.project.name === "phone") {
    await expect(picker.getByRole("button", { name: "Close" })).toBeFocused();
    await expect(search).not.toBeFocused();
  } else {
    await expect(search).toBeFocused();
  }
  for (const name of ["Antigravity CLI", "Claude Code", "Pi"]) {
    await expect(picker.getByRole("heading", { name, exact: true })).toBeAttached();
    await expect(picker.getByRole("group", { name }).getByRole("option").first()).toHaveAccessibleName(
      new RegExp(`, ${name}$`),
    );
  }
  const option = (name: string) => picker.getByRole("option", { name, exact: true });
  await expect(option("Opus 5.5, Claude Code")).toHaveAttribute("aria-selected", "true");
  await expect(option("Gemini 4 Hydrogen, Antigravity CLI")).toHaveAttribute("aria-selected", "false");
  await expect(option("GPT-6.2 Sol, Pi")).toHaveAttribute("aria-selected", "false");
  const glm = option("GLM 5.3 Flash, Pi");
  await expect(glm).toHaveAttribute("aria-selected", "false");
  await page.screenshot({ path: info.outputPath("model-picker.png") });
  await search.fill("flash");
  const deepseek = option("DeepSeek V4.1 Flash, Pi");
  await expect(picker.getByRole("option")).toHaveText(["GLM 5.3 Flash", "DeepSeek V4.1 Flash"]);
  await expect(search).toHaveAttribute("aria-activedescendant", (await glm.getAttribute("id"))!);
  await search.press("ArrowDown");
  await expect(search).toHaveAttribute("aria-activedescendant", (await deepseek.getAttribute("id"))!);
  await search.press("ArrowUp");
  await expect(search).toHaveAttribute("aria-activedescendant", (await glm.getAttribute("id"))!);
  await search.press("Enter");
  await expect(glm).toHaveAttribute("aria-selected", "true");
  await expect(picker).toBeVisible();
  await search.fill("absent");
  await expect(picker.getByRole("option")).toHaveCount(0);
  await expect(search).toHaveAttribute("aria-expanded", "false");
  await expect(picker.getByRole("status")).toHaveText("No models match.");
  await page.keyboard.press("Escape");
  await expect(picker).toHaveCount(0);
  await expect(settings).toHaveAccessibleName("Model: GLM 5.3 Flash, High");
  await expect(settings).toHaveText("GLM 5.3 Flash High", { useInnerText: true });
  await expect(page.getByRole("img", { name: "Settings pending" })).toHaveCount(0);
  await editor(page).fill("/");
  await expect(page.getByRole("option")).toHaveCount(2);
  await expect(page.getByRole("option", { name: /^\/clear/ })).toBeVisible();
  await expect(page.getByRole("option", { name: /^\/compact/ })).toBeVisible();
  await editor(page).fill("");
  await page.getByLabel("Image files").setInputFiles(imageFile("png"));
  await expect(page.getByRole("img", { name: "Image 1 of 1" })).toBeVisible();
  const draftURL = page.url();
  await page.evaluate(() => {
    const key = Object.keys(localStorage).find((key) => key.startsWith("ox.prompt.draft."))!;
    const draft = JSON.parse(localStorage.getItem(key)!);
    draft.form.effort = "retired";
    localStorage.setItem(key, JSON.stringify(draft));
  });
  await page.reload();
  await expect(page.getByRole("img", { name: "Image 1 of 1" })).toBeVisible();
  await expect(settings).toHaveAccessibleName("Model: GLM 5.3 Flash, Low");
  await goSidebar(page);
  const row = sidebar(page).getByRole("button", { name: "New Session", exact: true });
  await expect(row).toHaveAccessibleDescription("Draft");
  if (phone()) await row.click();
  await openModels();
  await expect(glm).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Escape");
  await page.screenshot({ path: info.outputPath("ready-image-only.png") });
  const gate = Promise.withResolvers<void>();
  const creates: unknown[] = [];
  await page.route("**/rpc?*", async (route) => {
    const req = route.request().postDataJSON();
    if (req.method === "session/create") {
      creates.push(req.params);
      if (creates.length === 1) {
        await gate.promise;
        await route.fulfill({ status: 400, body: "workspace unavailable" });
        return;
      }
    }
    await route.continue();
  });
  await editor(page).focus();
  await button(page, "Send").click();
  await expect(editor(page)).not.toBeEditable();
  if (phone()) await expect(editor(page)).not.toBeFocused();
  await expect(page.getByRole("status", { name: "Starting session" })).toBeVisible();
  await page.screenshot({ path: info.outputPath("starting.png") });
  await expect(button(page, "Send")).toHaveCount(0);
  await expect(workspace(page)).toBeDisabled();
  await expect(settings).toBeDisabled();
  await expect(button(page, "Attach Images")).toBeDisabled();
  await expect(button(page, "Remove Image 1")).toBeDisabled();
  await editor(page).press("Enter");
  gate.resolve();
  await expect(page.getByRole("alert")).toHaveText("workspace unavailable");
  await expect(page).toHaveURL(draftURL);
  await expect(editor(page)).toBeEditable();
  await button(page, "Send").click();
  const transcript = page.getByRole("region", { name: "Transcript" });
  await expect(transcript.getByText("You said: [images: 1]", { exact: true })).toBeVisible();
  const image = transcript.getByRole("img", { name: "Attached image 1" });
  await expect(image).toBeVisible();
  const { workspaces } = await oxd.rpc("workspace/list", {});
  const created = workspaces.flatMap((w) => w.sessions).filter((s) => s.session_id !== "pinned");
  expect(created).toHaveLength(1);
  await expect(page).toHaveURL(`${oxd.url}/#${created[0].session_id}`);
  const expected = {
    workspace_id: "ws-atlas",
    harness: "pi",
    model: "openrouter/z-ai/glm-5.3-flash",
    effort: "low",
    permission_mode: "auto",
    worktree: true,
    text: "",
    images: [png],
  };
  expect(creates).toEqual([expected, expected]);
  expect(requests).not.toContain("session/configure");
  expect(requests).toContain("skill/list");
  if (phone()) {
    await goSidebar(page);
    await expect(sidebar(page)).toBeVisible();
  }
  await expect(sidebar(page).getByRole("img", { name: "Draft" })).toHaveCount(0);
  await expect(row).toBeVisible();
});
