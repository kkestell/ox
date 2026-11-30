// The web client against the real relay and oxd, with the fake harness in
// internal/fake, whose Send describes the prompts it answers.
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { Locator, Page, Route } from "@playwright/test";
import type { Services } from "./services";
import { fakeConfig } from "./services";
import {
  allow,
  ask,
  attachPixel,
  clipboard,
  clocked,
  cutReply,
  errors,
  expect,
  files,
  gitEnv,
  gitRepo,
  heading,
  hold,
  isRequest,
  location,
  menuItem,
  model,
  newDraft,
  newSession,
  newSessionButton,
  open,
  openMenu,
  openModelPicker,
  pending,
  permissionMode,
  pickFiles,
  pixel,
  prompt,
  prompts,
  replies,
  rpcCalls,
  send,
  sessionButton,
  sessionId,
  sessionItem,
  sessions,
  setSafeArea,
  showFiles,
  showPage,
  stop,
  test,
  thumbnail,
  toolCall,
  transcript,
  viewIcon,
  waiting,
  workspaceSection,
} from "./ui";

const main = (page: Page) => page.getByRole("main");

test("edits typed while a new session is created and sent stay in the composer", async ({ ox: page }) => {
  await newDraft(page);
  const create = await hold(page, "session/create");
  const firstSend = await hold(page, "session/send");
  await prompt(page).fill("first prompt");
  await prompt(page).press("Enter");
  await create.arrived;
  await expect(prompt(page)).toHaveValue("");
  await expect(pending(page).getByRole("article", { name: "Prompt" })).toHaveText(["first prompt"]);
  await prompt(page).pressSequentially("more");
  create.release();
  await firstSend.arrived;
  await expect(heading(page)).not.toHaveText("New session");
  await prompt(page).pressSequentially(" again");
  firstSend.release();
  await expect(replies(page)).toHaveText(["You said: first prompt"]);
  await expect(prompts(page)).toHaveText(["first prompt"]);
  await expect(prompt(page)).toHaveValue("more again");
});

test("text retyped equal to the sent prompt stays after the send", async ({ ox: page }) => {
  await newSession(page, "first prompt");
  const retyped = await hold(page, "session/send");
  await prompt(page).fill("same text");
  await prompt(page).press("Enter");
  await retyped.arrived;
  await prompt(page).fill("");
  await prompt(page).fill("same text");
  retyped.release();
  await expect(replies(page).last()).toHaveText("You said: same text");
  await expect(prompt(page)).toHaveValue("same text");
});

test("text retyped equal to the prompt stays after the creation", async ({ ox: page }) => {
  await newDraft(page);
  const create = await hold(page, "session/create");
  const firstSend = await hold(page, "session/send");
  await prompt(page).fill("draft text");
  await prompt(page).press("Enter");
  await create.arrived;
  await prompt(page).fill("");
  await prompt(page).fill("draft text");
  create.release();
  firstSend.release();
  await expect(replies(page)).toHaveText(["You said: draft text"]);
  await expect(prompt(page)).toHaveValue("draft text");
});

// reply sends text as a new session's first prompt and returns its reply
// once it has ended.
async function reply(page: Page, text: string) {
  await newDraft(page);
  await prompt(page).fill(text);
  await send(page).click();
  await expect(stop(page)).toHaveCount(0);
  await expect(replies(page)).toHaveCount(1);
  return replies(page);
}

test("a reply renders Markdown", async ({ ox: page }) => {
  const markdown = await reply(page, ["**bold** `code`", "", "- one", "- two", "", "1. first", "2. second"].join("\n"));
  await expect(markdown.getByRole("strong")).toHaveText("bold");
  await expect(markdown.getByRole("code")).toHaveText("code");
  const lists = markdown.getByRole("list");
  await expect(lists).toHaveCount(2);
  await expect(lists.first().getByRole("listitem")).toHaveText(["one", "two"]);
  await expect(lists.last().getByRole("listitem")).toHaveText(["first", "second"]);
});

test("a single line break shows in prompts and replies", async ({ ox: page }) => {
  await reply(page, "one\ntwo");
  await expect(prompts(page)).toHaveText(/^one\ntwo$/, { useInnerText: true });
  await expect(replies(page)).toHaveText(/^You said: one\ntwo$/, { useInnerText: true });
});

test("your own prompt renders Markdown", async ({ ox: page }) => {
  await reply(page, "**bold**\n\n- one");
  const sent = transcript(page).getByRole("article", { name: "Prompt" });
  await expect(sent.getByRole("strong")).toHaveText("bold");
  await expect(sent.getByRole("list").getByRole("listitem")).toHaveText(["one"]);
  await expect(sent).not.toContainText("**");
});

test("a reply shows raw HTML as text, loads no images, and opens safe links in a new tab", async ({ ox: page }) => {
  const markdown = await reply(
    page,
    "<b>raw</b> [site](https://example.com) [bad](javascript:alert(1)) ![pic](https://example.com/p.png) https://example.org",
  );
  await expect(markdown).toContainText("<b>raw</b>");
  await expect(markdown.getByRole("img")).toHaveCount(0);
  await expect(markdown.getByRole("link", { name: "pic", exact: true })).toHaveAttribute(
    "href",
    "https://example.com/p.png",
  );
  const site = markdown.getByRole("link", { name: "site", exact: true });
  await expect(site).toHaveAttribute("href", "https://example.com");
  await expect(site).toHaveAttribute("target", "_blank");
  await expect(site).toHaveAttribute("rel", "noopener noreferrer");
  await expect(markdown).toContainText("[bad](javascript:alert(1))");
  await expect(markdown.getByRole("link", { name: "bad" })).toHaveCount(0);
  await expect(markdown.getByRole("link", { name: "https://example.org" })).toHaveAttribute(
    "href",
    /^https:\/\/example\.org\/?$/,
  );
});

test("a failed first send is retried in the session with its settings", async ({ ox: page }) => {
  await newDraft(page);
  await permissionMode(page).selectOption("auto");
  const firstSend = await hold(page, "session/send");
  await prompt(page).fill("retry me");
  await prompt(page).press("Enter");
  await firstSend.arrived;
  firstSend.fail("relay unavailable");
  await expect(main(page).getByRole("alert")).toHaveText("relay unavailable");
  await expect(prompt(page)).toHaveValue("retry me");
  await expect(permissionMode(page)).toHaveValue("auto");
  await send(page).click();
  await expect(replies(page)).toHaveText(["You said: retry me"]);
  await expect(prompts(page)).toHaveText(["retry me"]);
  await expect(main(page).getByRole("alert")).toHaveCount(0);
  await expect(prompt(page)).toHaveValue("");
});

test("a session created after the user moves on leaves the selection alone", async ({ ox: page }) => {
  await newSession(page, "elsewhere");
  await newDraft(page);
  const create = await hold(page, "session/create");
  await prompt(page).fill("background start");
  await prompt(page).press("Enter");
  await create.arrived;
  await sessionButton(page, "elsewhere").click();
  create.release();
  await expect(sessionButton(page, "background start")).toBeVisible();
  await expect(prompts(page)).toHaveText(["elsewhere"]);
  await sessionButton(page, "background start").click();
  await expect(replies(page)).toHaveText(["You said: background start"]);
});

test("Enter in the new-session settings sends nothing", async ({ ox: page }) => {
  await newDraft(page);
  const creates = rpcCalls(page, "session/create");
  await prompt(page).fill("keep this draft");
  await openModelPicker(page);
  await page.getByRole("slider", { name: "Effort" }).press("Enter");
  await page.keyboard.press("Escape");
  await expect(heading(page)).toHaveText("New session");
  await expect(prompt(page)).toHaveValue("keep this draft");
  await send(page).click();
  await expect(replies(page)).toHaveText(["You said: keep this draft"]);
  expect(creates).toHaveLength(1);
});

test("a rejected creation keeps the draft and its settings after switching views", async ({ ox: page }) => {
  await newSession(page, "existing conversation");
  await newDraft(page);
  await permissionMode(page).selectOption("auto");
  const create = await hold(page, "session/create");
  await attachPixel(page);
  await prompt(page).fill("keep this draft");
  await prompt(page).press("Enter");
  await create.arrived;
  await sessionButton(page, "existing conversation").click();
  create.release({ model: "not-offered" });
  const error = page.getByRole("alert").filter({ hasText: "not-offered" });
  await expect(error).toBeVisible();
  await expect(prompts(page)).toHaveText(["existing conversation"]);
  await error.getByRole("button", { name: "Reopen draft" }).click();
  await expect(main(page).getByRole("alert")).toContainText("not-offered");
  await expect(prompt(page)).toHaveValue("keep this draft");
  await expect(thumbnail(page)).toBeVisible();
  await expect(permissionMode(page)).toHaveValue("auto");
  await send(page).click();
  await expect(prompts(page)).toHaveText(["keep this draft"]);
  await expect(permissionMode(page)).toHaveValue("auto");
});

test("a pending setting is marked pending and holds Send until confirmed", async ({ ox: page }) => {
  await newSession(page, "configure me");
  const sends = rpcCalls(page, "session/send");
  const configure = await hold(page, "session/configure");
  await permissionMode(page).selectOption("auto");
  await configure.arrived;
  await expect(permissionMode(page)).toHaveAttribute("aria-busy", "true");
  await prompt(page).fill("after configuring");
  await expect(send(page)).toBeDisabled();
  await prompt(page).press("Enter");
  configure.release();
  await expect(permissionMode(page)).not.toHaveAttribute("aria-busy");
  await expect(permissionMode(page)).toHaveValue("auto");
  await expect(send(page)).toBeEnabled();
  await expect(prompts(page)).toHaveText(["configure me"]);
  expect(sends).toEqual([]);
});

test.describe("with two models", () => {
  const fake = fakeConfig.harnesses.fake;
  test.use({
    config: {
      ...fakeConfig,
      harnesses: {
        fake: {
          ...fake,
          models: [
            ...fake.models,
            {
              id: "other",
              name: "Other",
              efforts: [
                { id: "medium", name: "Medium" },
                { id: "high", name: "High" },
              ],
            },
          ],
        },
      },
    },
  });

  test("picking a model sends the model alone, and the session ends with the effort oxd chose", async ({
    ox: page,
  }) => {
    await newSession(page, "configure me");
    const configures = rpcCalls(page, "session/configure");
    await openModelPicker(page);
    await page.getByRole("option", { name: "Other" }).click();
    await expect(model(page)).toContainText("Medium");
    await expect(model(page)).not.toHaveAttribute("aria-busy");
    expect(configures).toEqual([{ session_id: sessionId(page), model: "other" }]);
  });

  test("the model picker opens with the current model highlighted", async ({ ox: page }) => {
    await newDraft(page);
    await openModelPicker(page);
    await page.getByRole("option", { name: "Other" }).click();
    await expect(model(page)).toContainText("Other");
    await page.keyboard.press("Escape");
    await openModelPicker(page);
    await expect(page.getByRole("option", { name: "Other" })).toHaveAttribute("aria-selected", "true");
  });

  test.describe("on a touch screen", () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

    test("tapping a model highlights it", async ({ ox: page }) => {
      await newDraft(page);
      await model(page).tap();
      await page.getByRole("option", { name: "Other" }).tap();
      await expect(model(page)).toContainText("Other");
      await expect(page.getByRole("option", { name: "Other" })).toHaveAttribute("aria-selected", "true");
    });
  });

  test("Enter while composing in the model search does not choose the match", async ({ ox: page }) => {
    await newDraft(page);
    await openModelPicker(page);
    const search = page.getByRole("combobox", { name: "Search models" });
    await search.fill("other");
    await search.dispatchEvent("keydown", { key: "Enter", isComposing: true });
    await page.keyboard.press("Escape");
    await expect(model(page)).toContainText("Echo");
  });
});

test("a failed setting change shows the error and the settings Claude has", async ({ ox: page }) => {
  await newSession(page, "configure me");
  const failed = await hold(page, "session/configure");
  await permissionMode(page).selectOption("auto");
  await failed.arrived;
  await expect(permissionMode(page)).toHaveAttribute("aria-busy", "true");
  failed.fail("configuration refused");
  await expect(main(page).getByRole("alert")).toHaveText("configuration refused");
  await expect(permissionMode(page)).toHaveValue("manual");
  await expect(permissionMode(page)).not.toHaveAttribute("aria-busy");
});

test("another page's change during a pending one shows without being marked pending", async ({ ox: page, context }) => {
  await newSession(page, "configure me");
  const other = await context.newPage();
  await other.goto(page.url());
  const configure = await hold(page, "session/configure");
  await permissionMode(page).selectOption("auto");
  await configure.arrived;
  await expect(permissionMode(page)).toHaveAttribute("aria-busy", "true");
  await expect(model(page)).not.toHaveAttribute("aria-busy");
  await openModelPicker(other);
  await other.getByRole("slider", { name: "Effort" }).press("End");
  await expect(model(page)).toContainText("High");
  await expect(model(page)).not.toHaveAttribute("aria-busy");
  await expect(permissionMode(page)).toHaveValue("auto");
  await expect(permissionMode(page)).toHaveAttribute("aria-busy", "true");
  configure.release();
  await expect(permissionMode(page)).toHaveValue("auto");
  await expect(permissionMode(page)).not.toHaveAttribute("aria-busy");
});

test("a reconnect keeps typed text and sends nothing again", async ({ ox: page, services }) => {
  await newSession(page, "sent once");
  await prompt(page).fill("unsent draft");
  await services.restartRelay();
  await expect(main(page).getByRole("alert")).toHaveCount(0, { timeout: 10_000 });
  await expect(send(page)).toBeEnabled({ timeout: 10_000 });
  await expect(prompt(page)).toHaveValue("unsent draft");
  await expect(prompts(page)).toHaveText(["sent once"]);
  await page.reload();
  await expect(prompts(page)).toHaveText(["sent once"]);
});

test("a send cut off after acceptance shows an error without resending", async ({ page, services }) => {
  const cutoff = await cutReply(page, "message_id");
  await open(page, services);
  await newSession(page, "before disconnection");
  const sends = rpcCalls(page, "session/send");
  await cutoff.arm();
  await prompt(page).fill("accepted once");
  await prompt(page).press("Enter");
  await cutoff.cut;
  await services.restartRelay();
  // Once reconnected, the send's error is the one left.
  await prompt(page).fill("next");
  await expect(send(page)).toBeEnabled();
  await expect(main(page).getByRole("alert")).toHaveText(["Lost the connection to ox. Reconnecting."]);
  await expect(prompts(page)).toHaveText(["before disconnection", "accepted once"]);
  expect(sends.map((params) => params.text)).toEqual(["accepted once"]);
});

test("a 503 on a catch-up request reconnects the page", async ({ ox: page, services }) => {
  await newSession(page, "still here");
  // The event stream stays open while the relay refuses the replacement stream's first catch-up request.
  let refused = false;
  await page.route("**/rpc*", (route) => {
    if (refused || route.request().postDataJSON()?.method !== "harness/list") return route.fallback();
    refused = true;
    return route.fulfill({ status: 503, body: "unknown connection" });
  });
  await services.restartRelay();
  await expect.poll(() => refused).toBe(true);
  await prompt(page).fill("next");
  await expect(send(page)).toBeEnabled({ timeout: 10_000 });
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("a 503 on a send reconnects the page without resending", async ({ ox: page }) => {
  await newSession(page, "before");
  const sends = rpcCalls(page, "session/send");
  let refused = false;
  await page.route("**/rpc*", (route) => {
    if (refused || route.request().postDataJSON()?.method !== "session/send") return route.fallback();
    refused = true;
    return route.fulfill({ status: 503, body: "unknown connection" });
  });
  await prompt(page).fill("refused once");
  await prompt(page).press("Enter");
  await expect(main(page).getByRole("alert")).toHaveText(["Lost the connection to ox. Reconnecting."]);
  await expect(send(page)).toBeEnabled({ timeout: 10_000 });
  expect(sends.map((params) => params.text)).toEqual(["refused once"]);
});

test("the page links a manifest that opens Ox standalone with its icon", async ({ page, services }) => {
  await page.goto(services.url);
  const href = await page.locator("link[rel=manifest]").getAttribute("href");
  const manifestResponse = await page.request.get(new URL(href ?? "", services.url).href);
  expect(manifestResponse.ok()).toBe(true);
  const manifest = await manifestResponse.json();
  expect(manifest).toMatchObject({ name: "Ox", display: "standalone", start_url: "/" });
  const icon = await page.request.get(new URL(manifest.icons[0].src, services.url).href);
  expect(icon.status()).toBe(200);
  expect(icon.headers()["content-type"]).toBe("image/png");
});

test("the viewport lets the reader zoom the page", async ({ page, services }) => {
  await page.goto(services.url);
  const viewport = page.locator("meta[name=viewport]");
  await expect(viewport).toHaveAttribute("content", /width=device-width/);
  await expect(viewport).not.toHaveAttribute("content", /maximum-scale|user-scalable=no/);
});

test("reasoning shows collapsed in the transcript, before and after a reload", async ({ ox: page }) => {
  await newDraft(page);
  await prompt(page).fill("think Count to **three**.");
  await prompt(page).press("Enter");
  await expect(replies(page).last()).toHaveText("You said: think Count to three.");
  const thinking = transcript(page).getByRole("group", { name: "Thinking" });
  const summary = thinking.getByText("Thinking", { exact: true });
  await expect(thinking).toBeVisible();
  await expect(thinking.getByText("Count to three.")).toHaveCount(0);
  const middle = async (box: Locator) => {
    const { y, height } = (await box.boundingBox()) ?? { y: 0, height: 0 };
    return y + height / 2;
  };
  const chevron = thinking.locator(".chevron-right");
  expect(Math.abs((await middle(chevron)) - (await middle(summary)))).toBeLessThanOrEqual(1);
  const top = async () => (await summary.boundingBox())?.y;
  const before = await top();
  await summary.click();
  await expect(thinking.getByText("Count to three.")).toBeVisible();
  await expect(thinking.getByRole("strong")).toHaveText("three");
  await expect.poll(top).toBe(before);

  await page.reload();
  await expect(replies(page).last()).toHaveText("You said: think Count to three.");
  await expect(thinking).toBeVisible();
  await expect(thinking.getByText("Count to three.")).toBeHidden();
});

const working = (page: Page) => transcript(page).getByRole("status");

// ignoreUpdates makes the page drop the session updates named in types, by
// type, as "state:<state>" for a state update, or as "prompt:<text>" for the
// agent taking a prompt.
const ignoreUpdates = async (page: Page, types: string[]) => {
  await page.addInitScript((types) => {
    const Original = window.EventSource;
    window.EventSource = class extends Original {
      constructor(url: string | URL, init?: EventSourceInit) {
        super(url, init);
        this.addEventListener("message", (event) => {
          const params = JSON.parse(event.data).params;
          const name = params?.type === "state" ? `state:${params.state}` : params?.type;
          const prompt = params?.type === "prompt" ? `prompt:${params.text}` : "";
          if (types.includes(name) || types.includes(prompt)) event.stopImmediatePropagation();
        });
      }
    };
  }, types);
  await page.goto(page.url());
};

test("Working shows while the agent works before any output", async ({ ox: page }) => {
  await newDraft(page);
  await prompt(page).fill("wait 60000");
  await prompt(page).press("Enter");
  await expect(working(page)).toContainText("Working…");
});

test("Working shows below a prompt the agent has yet to take", async ({ ox: page }) => {
  // The page never hears the agent take the second prompt, so it stays pending.
  await ignoreUpdates(page, ["prompt:wait 60000"]);
  await newDraft(page);
  await prompt(page).fill("hello");
  await prompt(page).press("Enter");
  await expect(replies(page)).toHaveText(["You said: hello"]);
  await expect(stop(page)).toHaveCount(0);
  await prompt(page).fill("wait 60000");
  await prompt(page).press("Enter");
  const pending = transcript(page).getByRole("region", { name: "Pending" });
  await expect(pending.getByRole("article", { name: "Prompt" })).toBeVisible();
  await expect(working(page)).toContainText("Working…");
  const top = async (locator: Locator) => (await locator.boundingBox())?.y ?? 0;
  expect(await top(working(page))).toBeGreaterThan(await top(pending));
});

test("Working goes once output arrives", async ({ ox: page }) => {
  // The page keeps the session running after its reply.
  await ignoreUpdates(page, ["result", "state:idle"]);
  await newDraft(page);
  await prompt(page).fill("hello");
  await prompt(page).press("Enter");
  await expect(replies(page).last()).toHaveText("You said: hello");
  await expect(stop(page)).toBeVisible();
  await expect(working(page)).toHaveCount(0);
});

test("Working shows again once a tool call finishes", async ({ ox: page }) => {
  // The page hears the tool call and its result, and nothing after them.
  await ignoreUpdates(page, ["text_delta", "result", "state:idle"]);
  await newDraft(page);
  await prompt(page).fill("read image");
  await prompt(page).press("Enter");
  await expect(toolCall(page, "Read").getByRole("img", { name: "done" })).toBeVisible();
  await expect(working(page)).toContainText("Working…");
  // Working takes the height of the tool row that will replace it.
  const height = async (locator: Locator) => (await locator.boundingBox())?.height;
  expect(await height(working(page))).toBe(await height(toolCall(page, "Read").locator("summary")));
});

test("opening and closing a Thinking row keeps its summary in place", async ({ ox: page }) => {
  // A prompt and reasoning that overflow the transcript, so it follows its bottom.
  const lines = Array.from({ length: 12 }, (_, i) => `Sheep${i}.`).join("\n\n");
  await newDraft(page);
  await prompt(page).fill(`think ${lines}`);
  await prompt(page).press("Enter");
  await expect(replies(page).last()).toContainText("You said: think");
  const thinking = transcript(page).getByRole("group", { name: "Thinking" });
  const summary = thinking.getByText("Thinking", { exact: true });
  await expect(summary).toBeInViewport();
  await page.addStyleTag({ content: "* { overflow-anchor: none; }" });
  const top = async () => (await summary.boundingBox())?.y;
  const before = await top();
  await summary.click();
  await expect(thinking.getByText("Sheep11.")).toBeVisible();
  await expect.poll(top).toBe(before);
  await expect(jumpToBottom(page)).toBeVisible();
  await summary.click();
  await expect(thinking.getByText("Sheep11.")).toHaveCount(0);
  await expect.poll(top).toBe(before);
  await expect(jumpToBottom(page)).toHaveCount(0);
});

const usage = (page: Page) => main(page).getByRole("group", { name: "Subscription usage" });

test("subscription usage shows under the composer once the harness reports it", async ({ ox: page }) => {
  await newSession(page, "hello");
  await expect(usage(page)).toHaveCount(0);
  await prompt(page).fill("usage");
  await prompt(page).press("Enter");
  await expect(replies(page).last()).toHaveText("You said: usage");
  await expect(usage(page)).toContainText("5h");
  await expect(usage(page)).toContainText("80%");
  await expect(usage(page)).toContainText(/1h 59m|2h 0m/);
  await expect(usage(page).getByRole("meter", { name: "5h usage" })).toHaveAttribute("aria-valuenow", "80");
});

test("subscription usage shows every window, shortest first", async ({ ox: page }) => {
  await newSession(page, "usage");
  const meters = usage(page).getByRole("meter");
  await expect(meters).toHaveCount(2);
  await expect(meters.nth(0)).toHaveAccessibleName("5h usage");
  await expect(meters.nth(1)).toHaveAccessibleName("7d usage");
});

test.describe("on a narrower page", () => {
  test.use({ viewport: { width: 520, height: 844 } });

  test("subscription usage shows each window's time left without its percent", async ({ ox: page }) => {
    await newSession(page, "usage");
    await expect(usage(page)).toContainText(/1h 59m|2h 0m/, { useInnerText: true });
    await expect(usage(page)).not.toContainText("%", { useInnerText: true });
  });
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("subscription usage shows each window's length and ring alone", async ({ ox: page }) => {
    await newSession(page, "usage");
    await expect(usage(page).getByRole("meter")).toHaveCount(2);
    await expect(usage(page)).toHaveText(/^5h\s*7d$/, { useInnerText: true });
  });
});

test.describe("with a long model name on a phone", () => {
  const fake = fakeConfig.harnesses.fake;
  const [echo] = fake.models;
  test.use({
    viewport: { width: 390, height: 844 },
    config: {
      ...fakeConfig,
      harnesses: {
        fake: {
          ...fake,
          models: [{ ...echo, name: "A model whose name is far too long to fit beside the other settings" }],
        },
      },
    },
  });

  test("the composer's settings stay on one line beside Send", async ({ ox: page }) => {
    await newSession(page, "usage");
    const middles = await Promise.all(
      [model(page), permissionMode(page), send(page)].map(async (control) => {
        const box = await control.boundingBox();
        return box && box.y + box.height / 2;
      }),
    );
    expect(new Set(middles).size).toBe(1);
    await expect(send(page)).toBeInViewport({ ratio: 1 });
  });
});

test("a usage window that has reset shows it is waiting for a new reading", async ({ ox: page }) => {
  await newSession(page, "usage reset");
  await expect(usage(page)).toContainText("Waiting");
  await expect(usage(page).getByRole("meter", { name: "5h usage" })).toHaveAttribute(
    "aria-valuetext",
    /Waiting for a new reading/,
  );
});

test("a usage reading reported while the page is disconnected shows once it reconnects", async ({
  ox: page,
  context,
  services,
}) => {
  await newSession(page, "hello");
  const drop = (route: Route) => route.abort();
  await page.route("**/events", drop);
  await services.restartRelay();
  await expect(page.getByRole("status").filter({ hasText: "Reconnecting…" })).toBeVisible();
  const other = await context.newPage();
  await other.goto(page.url());
  await prompt(other).fill("usage");
  await prompt(other).press("Enter");
  await expect(replies(other).last()).toHaveText("You said: usage");
  await expect(usage(page)).toHaveCount(0);
  await page.unroute("**/events", drop);
  await expect(usage(page)).toContainText("5h", { timeout: 10_000 });
});

// The fake harness reports resets_at from the daemon's real time, so the page
// runs on Playwright's clock set to the real time.
const realClock = test.extend({
  page: async ({ page }, use) => {
    await page.clock.install();
    await use(page);
  },
});

realClock("a usage reading keeps counting down while the page is disconnected", async ({ ox: page, services }) => {
  await newSession(page, "usage");
  await expect(usage(page)).toContainText(/1h 59m|2h 0m/);
  await page.route("**/events", (route: Route) => route.abort());
  await services.restartRelay();
  await expect(page.getByRole("status").filter({ hasText: "Reconnecting…" })).toBeVisible();
  await page.clock.fastForward("03:00:00");
  await expect(usage(page)).toContainText("Waiting");
  await expect(usage(page).getByRole("meter", { name: "5h usage" })).toHaveAttribute(
    "aria-valuetext",
    /Waiting for a new reading/,
  );
});

test("subscription usage survives a reload", async ({ ox: page }) => {
  await newSession(page, "usage");
  await expect(usage(page)).toContainText("5h");
  await page.reload();
  await expect(usage(page)).toContainText("5h");
});

test("opening and closing a tool call keeps its summary in place", async ({ ox: page }) => {
  // A prompt and reply that overflow the transcript, so it follows its bottom.
  await newSession(page, Array.from({ length: 12 }, (_, i) => `Sheep${i}.`).join("\n\n"));
  await allow(await ask(page, "Bash", '{"a":1,"b":2,"c":3,"d":4,"e":5,"f":6}'));
  await expect(stop(page)).toHaveCount(0);
  const tool = toolCall(page, "Bash");
  const input = tool.getByText('"f": 6');
  const summary = tool.getByText("Bash", { exact: true });
  await expect(summary).toBeInViewport();
  const top = async () => (await summary.boundingBox())?.y;
  const before = await top();
  // Below the summary, the card would unfold upward and push the summary out of view.
  await summary.click();
  await expect(input).toBeVisible();
  await expect.poll(top).toBe(before);
  await summary.click();
  await expect(input).toBeHidden();
  await expect.poll(top).toBe(before);
});

test("a reconnecting stream shows as a status, not an error", async ({ ox: page, services }) => {
  await newSession(page, "still here");
  const drop = (route: Route) => route.abort();
  await page.route("**/events", drop);
  await services.restartRelay();
  await expect(page.getByRole("status").filter({ hasText: "Reconnecting…" })).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await page.unroute("**/events", drop);
  await expect(page.getByRole("status").filter({ hasText: "Reconnecting…" })).toHaveCount(0, { timeout: 10_000 });
  await prompt(page).fill("next");
  await expect(send(page)).toBeEnabled();
});

test("a closed stream offers a Reload button that reconnects", async ({ ox: page, services }) => {
  await newSession(page, "reload me");
  const refuse = (route: Route) => route.fulfill({ status: 502 });
  await page.route("**/events", refuse);
  await services.restartRelay();
  const alert = page.getByRole("alert");
  await expect(alert).toContainText("Lost the connection to ox.");
  await expect(alert).not.toContainText("Reconnecting");
  await page.unroute("**/events", refuse);
  await alert.getByRole("button", { name: "Reload" }).click();
  await expect(alert).toHaveCount(0);
  await prompt(page).fill("next");
  await expect(send(page)).toBeEnabled();
});

test("a lost connection's alert leaves the tab strip in place", async ({ ox: page, services }) => {
  await newSession(page, "stay put");
  const tabs = page.getByRole("tablist", { name: "Tabs" });
  const before = await tabs.boundingBox();
  const refuse = (route: Route) => route.fulfill({ status: 502 });
  await page.route("**/events", refuse);
  await services.restartRelay();
  await expect(page.getByRole("alert")).toContainText("Lost the connection to ox.");
  expect(await tabs.boundingBox()).toEqual(before);
});

test("a stalled reconnect resumes when the page is shown", async ({ ox: page, services }) => {
  await newSession(page, "stalled");
  // A request that is never answered, as when iOS suspends the page mid-reconnect.
  // The handler stays installed because removing the route releases the requests it holds.
  let stalled = true;
  const held: Route[] = [];
  await page.route("**/events", (route) => {
    if (stalled) held.push(route);
    else route.fallback();
  });
  await services.restartRelay();
  await expect(page.getByRole("status").filter({ hasText: "Reconnecting…" })).toBeVisible();
  await expect.poll(() => held.length).toBeGreaterThan(0);
  stalled = false;
  await showPage(page);
  await expect(page.getByRole("status").filter({ hasText: "Reconnecting…" })).toHaveCount(0);
  await prompt(page).fill("next");
  await expect(send(page)).toBeEnabled();
});

test("Shift+Enter starts a new line", async ({ ox: page }) => {
  await newSession(page, "keyboard test");
  await prompt(page).fill("first line");
  await prompt(page).press("Shift+Enter");
  await prompt(page).pressSequentially("second line");
  await expect(prompt(page)).toHaveValue("first line\nsecond line");
  await expect(prompts(page)).toHaveText(["keyboard test"]);
});

test("Enter during input-method composition does not send", async ({ ox: page }) => {
  await newSession(page, "keyboard test");
  const cdp = await page.context().newCDPSession(page);
  await prompt(page).focus();
  await cdp.send("Input.imeSetComposition", { text: "にほん", selectionStart: 3, selectionEnd: 3 });
  await page.keyboard.press("Enter");
  await cdp.send("Input.insertText", { text: "日本" });
  await prompt(page).press("Enter");
  await expect(prompts(page)).toHaveText(["keyboard test", "日本"]);
});

// overflowing starts a session whose first prompt overflows the transcript.
async function overflowing(page: Page) {
  await newSession(page, Array.from({ length: 90 }, (_, i) => `line${i}`).join("\n"));
  await expect(replies(page).last()).toBeInViewport();
  await expect(prompts(page).first()).not.toBeInViewport({ ratio: 1 });
}

// sendAndWait sends text in the current session and waits for its reply.
async function sendAndWait(page: Page, text: string) {
  await prompt(page).fill(text);
  await prompt(page).press("Enter");
  await expect(replies(page).last()).toHaveText(`You said: ${text}`);
  await expect(stop(page)).toHaveCount(0);
}

test("output follows at the bottom", async ({ ox: page }) => {
  await overflowing(page);
  await sendAndWait(page, "follow this output");
  await expect(replies(page).last()).toBeInViewport();
});

test("a fast-streaming reply keeps its end in view", async ({ ox: page }) => {
  await overflowing(page);
  await prompt(page).fill("stream 5");
  await prompt(page).press("Enter");
  await expect(replies(page).last()).toContainText("line 100");
  await expect(stop(page)).toHaveCount(0);
  await expect(replies(page).last().getByText("line 100")).toBeInViewport();
  await expect(main(page).getByRole("button", { name: "Jump to bottom" })).toHaveCount(0);
});

test("resizing the composer keeps following", async ({ ox: page }) => {
  await overflowing(page);
  await prompt(page).fill("draft line\n".repeat(8));
  await expect(replies(page).last()).toBeInViewport();
  await prompt(page).clear();
  await expect(replies(page).last()).toBeInViewport();
});

// scrollUp scrolls the transcript up from its bottom.
async function scrollUp(page: Page) {
  await transcript(page).hover();
  await page.mouse.wheel(0, -5000);
  await expect(replies(page).last()).not.toBeInViewport();
}

// noAnchoring stands in for a browser without scroll anchoring, which would
// otherwise hide drift of the content above new output.
const noAnchoring = (page: Page) => page.addStyleTag({ content: "* { overflow-anchor: none; }" });

const jumpToBottom = (page: Page) => main(page).getByRole("button", { name: "Jump to bottom" });

test("output does not follow while scrolled up", async ({ ox: page }) => {
  await overflowing(page);
  await noAnchoring(page);
  await prompt(page).fill("wait 3000");
  await prompt(page).press("Enter");
  await scrollUp(page);
  const top = async () => (await prompts(page).first().boundingBox())?.y;
  const before = await top();
  await expect(replies(page).last()).toHaveText("You said: wait 3000");
  await expect(replies(page).last()).not.toBeInViewport();
  await expect.poll(top).toBe(before);
});

test("scrolling up during a fast-streaming reply stops following", async ({ ox: page }) => {
  await overflowing(page);
  await prompt(page).fill("stream 20");
  await prompt(page).press("Enter");
  await expect(replies(page).last()).toContainText("line 10");
  // A trackpad-sized scroll, less than the output that arrives in a frame.
  await transcript(page).hover();
  await page.mouse.wheel(0, -10);
  await expect(replies(page).last()).toContainText("line 100");
  await expect(stop(page)).toHaveCount(0);
  await expect(jumpToBottom(page)).toBeVisible();
});

test("resizing the composer while scrolled up does not move the transcript", async ({ ox: page }) => {
  await overflowing(page);
  await noAnchoring(page);
  await scrollUp(page);
  const top = async () => (await prompts(page).first().boundingBox())?.y;
  const before = await top();
  await prompt(page).fill("draft line\n".repeat(8));
  await expect(prompt(page)).toHaveValue(/draft line/);
  await expect.poll(top).toBe(before);
});

test("scrolling back to the bottom resumes following", async ({ ox: page }) => {
  await overflowing(page);
  await noAnchoring(page);
  await prompt(page).fill("wait 3000");
  await prompt(page).press("Enter");
  await scrollUp(page);
  await page.mouse.wheel(0, 5000);
  await expect(replies(page).last()).toHaveText("You said: wait 3000");
  await expect(replies(page).last()).toBeInViewport();
});

test("Jump to bottom shows only while scrolled up", async ({ ox: page }) => {
  await overflowing(page);
  await expect(jumpToBottom(page)).toHaveCount(0);
  await scrollUp(page);
  await expect(jumpToBottom(page)).toBeVisible();
  await page.mouse.wheel(0, 5000);
  await expect(jumpToBottom(page)).toHaveCount(0);
});

test("Jump to bottom returns to the bottom and output follows again", async ({ ox: page }) => {
  await overflowing(page);
  await noAnchoring(page);
  await prompt(page).fill("wait 3000");
  await prompt(page).press("Enter");
  await scrollUp(page);
  await jumpToBottom(page).click();
  await expect(prompts(page).last()).toBeInViewport();
  await expect(jumpToBottom(page)).toHaveCount(0);
  await expect(replies(page).last()).toHaveText("You said: wait 3000");
  await expect(replies(page).last()).toBeInViewport();
});

test("sending while scrolled up returns to the bottom", async ({ ox: page }) => {
  await overflowing(page);
  await scrollUp(page);
  await sendAndWait(page, "back to the bottom");
  await expect(replies(page).last()).toBeInViewport();
});

test("Jump to bottom keeps focus in the prompt", async ({ ox: page }) => {
  await overflowing(page);
  await prompt(page).focus();
  await scrollUp(page);
  await jumpToBottom(page).click();
  await expect(jumpToBottom(page)).toHaveCount(0);
  await expect(prompt(page)).toBeFocused();
});

test("answering an approval while scrolled up returns to the bottom", async ({ ox: page }) => {
  await overflowing(page);
  const approval = await ask(page, "Bash", '{"command":"ls"}');
  await scrollUp(page);
  await allow(approval);
  await expect(replies(page).last()).toHaveText(/^You said: approve Bash/);
  await expect(replies(page).last()).toBeInViewport();
});

test("answering a question while scrolled up returns to the bottom", async ({ ox: page }) => {
  await overflowing(page);
  const form = await ask(page, "AskUserQuestion", questions);
  await scrollUp(page);
  await form
    .getByRole("group", { name: /Which color\?/ })
    .getByRole("radio", { name: "Red" })
    .check();
  await form.getByRole("button", { name: "Next" }).click();
  await form
    .getByRole("group", { name: /Which sections\?/ })
    .getByRole("checkbox", { name: "Appendix" })
    .check();
  await form.getByRole("button", { name: "Submit" }).click();
  await expect(replies(page).last()).toHaveText(/^You said: approve AskUserQuestion/);
  await expect(replies(page).last()).toBeInViewport();
});

test("declining a question while scrolled up returns to the bottom", async ({ ox: page }) => {
  await overflowing(page);
  const form = await ask(page, "AskUserQuestion", questions);
  await scrollUp(page);
  await form.getByRole("button", { name: "Decline" }).click();
  await expect(form).toHaveCount(0);
  await expect(jumpToBottom(page)).toHaveCount(0);
  await expect(toolCall(page, "AskUserQuestion")).toBeInViewport();
});

test("an oversized prompt fails visibly and stays in the box", async ({ ox: page }) => {
  await newSession(page, "small prompt");
  // The limit is UTF-8 bytes of text, not the length of the JSON request.
  const large = `${"é".repeat(1 << 19)}x`;
  await prompt(page).fill(large);
  await prompt(page).press("Enter");
  await expect(main(page).getByRole("alert")).toHaveText("prompt is larger than 1 MiB");
  await expect(send(page)).toBeEnabled();
  await expect(prompt(page)).toHaveValue(large);
});

test("Send becomes Stop once the page's send is accepted, and stops it", async ({ ox: page }) => {
  await newSession(page, "earlier prompt");
  const held = await hold(page, "session/send");
  await prompt(page).fill("wait 60000");
  await prompt(page).press("Enter");
  await held.arrived;
  await expect(send(page)).toBeDisabled();
  await expect(stop(page)).toHaveCount(0);
  const interrupt = await hold(page, "session/interrupt");
  held.release();
  await expect(stop(page)).toBeVisible();
  await expect(send(page)).toHaveCount(0);
  await stop(page).click();
  await interrupt.arrived;
  await expect(stop(page)).toHaveCount(0);
  await expect(send(page)).toBeDisabled();
  interrupt.release();
  await expect(errors(page)).toHaveText(["Interrupted"]);
  await expect(stop(page)).toHaveCount(0);
  await prompt(page).fill("wait 60000");
  await prompt(page).press("Enter");
  await expect(stop(page)).toBeVisible();
});

test("Stop waits for a steering send to be accepted, then drops its prompt", async ({ ox: page }) => {
  await newSession(page, "earlier prompt");
  await prompt(page).fill("wait 60000");
  await prompt(page).press("Enter");
  await expect(stop(page)).toBeVisible();
  const steering = await hold(page, "session/send");
  await prompt(page).fill("steer");
  await prompt(page).press("Enter");
  await steering.arrived;
  await expect(stop(page)).toHaveCount(0);
  await expect(send(page)).toBeDisabled();
  steering.release();
  await expect(stop(page)).toBeVisible();
  await stop(page).click();
  await expect(prompt(page)).toHaveValue("steer");
  await expect(errors(page)).toHaveText(["Interrupted"]);
  await expect(replies(page)).toHaveText(["You said: earlier prompt"]);
});

test("Send stays unavailable while Stop is held, and a prompt typed meanwhile starts the next turn", async ({
  ox: page,
}) => {
  await newSession(page, "earlier prompt");
  await prompt(page).fill("wait 60000");
  await prompt(page).press("Enter");
  const interrupt = await hold(page, "session/interrupt");
  await stop(page).click();
  await interrupt.arrived;
  const sends = rpcCalls(page, "session/send");
  await prompt(page).fill("next");
  await expect(send(page)).toBeDisabled();
  await prompt(page).press("Enter");
  expect(sends).toHaveLength(0);
  interrupt.release();
  await expect(errors(page)).toHaveText(["Interrupted"]);
  await expect(send(page)).toBeEnabled();
  await send(page).click();
  await expect(replies(page).last()).toHaveText("You said: next");
  expect(sends.map((params) => params.text)).toEqual(["next"]);
});

test("a refused Stop shows Stop again with the error", async ({ ox: page }) => {
  await newSession(page, "earlier prompt");
  await prompt(page).fill("wait 60000");
  await prompt(page).press("Enter");
  const interrupt = await hold(page, "session/interrupt");
  await stop(page).click();
  await interrupt.arrived;
  await expect(stop(page)).toHaveCount(0);
  interrupt.fail("relay unavailable");
  await expect(main(page).getByRole("alert")).toHaveText("relay unavailable");
  await expect(stop(page)).toBeVisible();
});

test("typing while Claude works turns Stop into Send", async ({ ox: page }) => {
  await newSession(page, "earlier prompt");
  await prompt(page).fill("wait 60000");
  await prompt(page).press("Enter");
  await expect(stop(page)).toBeVisible();
  await expect(send(page)).toHaveCount(0);
  await prompt(page).fill("steer");
  await expect(send(page)).toBeEnabled();
  await expect(stop(page)).toHaveCount(0);
  await prompt(page).fill("");
  await expect(stop(page)).toBeVisible();
});

test("Stop returns once oxd answers the Stop while the session still runs", async ({ ox: page }) => {
  await newSession(page, "idle prompt");
  const idle = sessionId(page);
  await newSession(page, "earlier prompt");
  await prompt(page).fill("wait 60000");
  await prompt(page).press("Enter");
  // oxd answers the Stop for the idle session, so this one keeps running.
  const interrupt = await hold(page, "session/interrupt");
  await stop(page).click();
  await interrupt.arrived;
  await expect(stop(page)).toHaveCount(0);
  interrupt.release({ session_id: idle });
  await expect(stop(page)).toBeVisible();
});

test("a send clears the composer and shows the prompt pending before oxd answers", async ({ ox: page }) => {
  await newSession(page, "earlier prompt");
  const held = await hold(page, "session/send");
  await prompt(page).fill("held prompt");
  await prompt(page).press("Enter");
  await held.arrived;
  await expect(prompt(page)).toHaveValue("");
  await expect(pending(page).getByRole("article", { name: "Prompt" })).toHaveText(["held prompt"]);
  await expect(send(page)).toBeDisabled();
  held.release();
  await expect(replies(page).last()).toHaveText("You said: held prompt");
  await expect(prompts(page)).toHaveText(["earlier prompt", "held prompt"]);
});

test("a refused send returns its text and images ahead of text typed since", async ({ ox: page }) => {
  await newSession(page, "earlier prompt");
  const held = await hold(page, "session/send");
  await prompt(page).fill("refused prompt");
  await attachPixel(page);
  await prompt(page).press("Enter");
  await held.arrived;
  await expect(thumbnail(page)).toHaveCount(0);
  await prompt(page).fill("typed since");
  held.fail("relay unavailable");
  await expect(main(page).getByRole("alert")).toHaveText("relay unavailable");
  await expect(prompt(page)).toHaveValue("refused prompt\ntyped since");
  await expect(thumbnail(page)).toBeVisible();
  await expect(pending(page)).toHaveCount(0);
});

test("a session in the background shows its status and stays configurable and archivable", async ({ ox: page }) => {
  await newDraft(page);
  await prompt(page).fill("background 60000");
  await prompt(page).press("Enter");
  await expect(replies(page)).toHaveText(["You said: background 60000"]);
  await expect(sessionButton(page, "background 60000")).toHaveAccessibleDescription("background");
  await expect(permissionMode(page)).toBeEnabled();
  await expect(stop(page)).toHaveCount(0);
  const archive = menuItem(await openMenu(sessionItem(page, "background 60000")), "Archive");
  await expect(archive).toBeEnabled();
  await archive.click();
  await expect(sessionButton(page, "background 60000")).toHaveCount(0);
});

test("a send held in one session leaves another usable", async ({ ox: page }) => {
  await newSession(page, "first session");
  await newSession(page, "second session");
  await sessionButton(page, "first session").click();
  const held = await hold(page, "session/send");
  await prompt(page).fill("held prompt");
  await prompt(page).press("Enter");
  await held.arrived;
  await sessionButton(page, "second session").click();
  await prompt(page).fill("free prompt");
  await prompt(page).press("Enter");
  await expect(replies(page).last()).toHaveText("You said: free prompt");
  held.release();
  await sessionButton(page, "first session").click();
  await expect(replies(page).last()).toHaveText("You said: held prompt");
});

test("reloading loads only the selected session", async ({ ox: page }) => {
  await newSession(page, "first session");
  await newSession(page, "second session");
  const shown = sessionId(page);
  const gets = rpcCalls(page, "session/get");
  await page.reload();
  await expect(prompts(page)).toHaveText(["second session"]);
  await expect(sessionButton(page, "first session")).toBeVisible();
  await expect(sessionButton(page, "first session")).toHaveAccessibleDescription("idle");
  await expect(sessionButton(page, "second session")).toHaveAccessibleDescription("idle");
  expect(gets.map((g) => g.session_id)).toEqual([shown]);
  await sessionButton(page, "first session").click();
  await expect(prompts(page)).toHaveText(["first session"]);
  expect(gets).toHaveLength(2);
  expect(gets[1].session_id).toBe(sessionId(page));
});

test("a reconnect reloads only the shown session", async ({ ox: page, services, context }) => {
  await newSession(page, "first session");
  await newSession(page, "second session");
  const other = await context.newPage();
  await other.goto(page.url());
  await expect(replies(other)).toHaveText(["You said: second session"]);
  const shown = sessionId(page);
  const gets = rpcCalls(page, "session/get");
  const snapshot = await hold(page, "session/get", { session_id: shown });
  await services.restartRelay();
  await snapshot.arrived;
  // The page shows this prompt only from the snapshot the reconnect loads.
  await prompt(other).fill("while reloading");
  await expect(send(other)).toBeEnabled();
  await prompt(other).press("Enter");
  await expect(replies(other).last()).toHaveText("You said: while reloading");
  snapshot.release();
  await expect(prompts(page)).toHaveText(["second session", "while reloading"]);
  expect(gets.map((g) => g.session_id)).toEqual([shown]);
});

clocked("a snapshot that fails after the user moves on shows no error", async ({ ox: page }) => {
  await newSession(page, "first session");
  await newSession(page, "second session");
  const snapshot = await hold(page, "session/get");
  await sessionButton(page, "first session").click();
  await snapshot.arrived;
  await sessionButton(page, "second session").click();
  await expect(prompts(page)).toHaveText(["second session"]);
  const failed = page.waitForResponse((response) => isRequest("session/get")(response.request()));
  snapshot.fail("snapshot unavailable");
  await failed;
  await sessionButton(page, "first session").click();
  await expect(prompts(page)).toHaveText(["first session"]);
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("a prompt sent before switching away resolves when its session is shown again", async ({ ox: page }) => {
  await newSession(page, "first session");
  await newSession(page, "second session");
  await sessionButton(page, "first session").click();
  const held = await hold(page, "session/send");
  await prompt(page).fill("held prompt");
  await prompt(page).press("Enter");
  await held.arrived;
  await sessionButton(page, "second session").click();
  held.release();
  await sessionButton(page, "first session").click();
  await expect(prompts(page)).toHaveText(["first session", "held prompt"]);
  await expect(prompt(page)).toHaveValue("");
});

test("Allow sends the exact numbers displayed in the tool input", async ({ ox: page }) => {
  await newDraft(page);
  const input = '{"ids":[9007199254740993],"amount":1.00000000000000001}';
  const approval = await ask(page, "Example", input);
  await approval.getByRole("group").click();
  await expect(
    approval.getByText('{ "ids": [ 9007199254740993 ], "amount": 1.00000000000000001 }', { exact: true }),
  ).toBeVisible();
  await expect(toolCall(page, "Example")).toContainText(input);
  await allow(approval);
  await expect(approval).toHaveCount(0);
  await expect(toolCall(page, "Example")).toContainText(`{"behavior":"allow","updatedInput":${input}}`);
  await expect(stop(page)).toHaveCount(0);
});

test("an answer hides its approval before oxd answers, and a refusal brings it back with the choice", async ({
  ox: page,
}) => {
  await newDraft(page);
  const approval = await ask(page, "Bash", '{"command":"ls"}');
  const held = await hold(page, "session/approve");
  await allow(approval);
  await held.arrived;
  await expect(waiting(page)).toBeHidden();
  held.fail("relay unavailable");
  await expect(main(page).getByRole("alert")).toHaveText("relay unavailable");
  await expect(waiting(page).getByRole("radio", { name: "Allow" })).toBeChecked();
});

// leaveAndReturn switches to the new-session draft and back to the session
// whose first prompt asked to approve tool.
async function leaveAndReturn(page: Page, tool: string) {
  await newDraft(page);
  await expect(waiting(page)).toHaveCount(0);
  await sessions(page)
    .getByRole("button", { name: new RegExp(`^approve ${tool}`) })
    .click();
}

test("a permission card keeps its typed reply after switching away and back", async ({ ox: page }) => {
  await newDraft(page);
  const approval = await ask(page, "Bash", '{"command":"ls"}');
  await approval.getByRole("textbox", { name: "Other response" }).fill("use ls -la");
  await leaveAndReturn(page, "Bash");
  await expect(approval.getByRole("textbox", { name: "Other response" })).toHaveValue("use ls -la");
  await expect(approval.getByRole("radio", { name: "Other" })).toBeChecked();
});

test("a refused answer sent before switching away returns with its reply", async ({ ox: page }) => {
  await newDraft(page);
  const approval = await ask(page, "Bash", '{"command":"ls"}');
  const held = await hold(page, "session/approve");
  await approval.getByRole("textbox", { name: "Other response" }).fill("use ls -la");
  await approval.getByRole("button", { name: "Submit" }).click();
  await held.arrived;
  await leaveAndReturn(page, "Bash");
  await expect(waiting(page)).toHaveCount(0);
  held.fail("relay unavailable");
  await expect(main(page).getByRole("alert")).toHaveText("relay unavailable");
  await expect(approval.getByRole("textbox", { name: "Other response" })).toHaveValue("use ls -la");
});

test("Ox's own tools show readable names in their approvals", async ({ ox: page }) => {
  await newDraft(page);
  const approval = await ask(page, "mcp__ox__send_message", '{"to":"some-session","text":"hello there"}');
  await expect(approval.getByText("Allow SendMessage?")).toBeVisible();
  await expect(approval.getByText("hello there", { exact: true })).toBeVisible();
  await expect(approval.getByText(/mcp__ox__/)).toHaveCount(0);
  await allow(approval);
  await expect(approval).toHaveCount(0);
  await expect(stop(page)).toHaveCount(0);

  const empty = await ask(page, "mcp__ox__list_sessions", "{}");
  await expect(empty.getByText("Allow ListSessions?")).toBeVisible();
  await expect(empty.getByText("Input", { exact: true })).toBeVisible();
  await expect(toolCall(page, "ListSessions").getByText("{}")).toBeHidden();
});

test("a message the session sends shows as a bubble headed with its recipient", async ({ ox: page }) => {
  await newSession(page, "recipient");
  const to = sessionId(page);
  await newDraft(page);
  const approval = await ask(page, "mcp__ox__send_message", JSON.stringify({ to, text: "hello there" }));
  await allow(approval);
  await expect(stop(page)).toHaveCount(0);
  await expect(transcript(page).getByRole("article", { name: "Message to recipient" })).toHaveText(
    "To recipienthello there",
  );
  await expect(toolCall(page, "SendMessage")).toHaveCount(0);
});

test("a prompt sent while Claude works stays pending until Claude takes it", async ({ ox: page }) => {
  await newDraft(page);
  await ask(page, "Bash", "{}");
  await expect(stop(page)).toBeVisible();
  await prompt(page).fill("steer");
  await prompt(page).press("Enter");
  await expect(prompt(page)).toHaveValue("");
  await expect(pending(page).getByRole("article")).toHaveText(["steer"]);
  await prompt(page).fill("more");
  await expect(send(page)).toBeDisabled();
  await prompt(page).fill("");

  await page.reload();
  await expect(pending(page).getByRole("article")).toHaveText(["steer"]);
  await allow(waiting(page).getByRole("article"));
  await expect(pending(page)).toHaveCount(0);
  await expect(transcript(page).getByRole("article")).toHaveText(["approve Bash {}", "steer", "You said: steer"]);
});

test("Stop drops a pending prompt and returns its text and image to the composer", async ({ ox: page }) => {
  await newDraft(page);
  await ask(page, "Bash", "{}");
  await attachPixel(page, "steer.png");
  await prompt(page).fill("steer");
  await prompt(page).press("Enter");
  await expect(pending(page).getByRole("article")).toHaveText(["steer"]);
  await expect(prompt(page)).toHaveValue("");
  await expect(thumbnail(page, "steer.png")).toHaveCount(0);
  const interrupt = await hold(page, "session/interrupt");
  await stop(page).click();
  await interrupt.arrived;
  await prompt(page).fill("more");
  interrupt.release();
  await expect(pending(page)).toHaveCount(0);
  await expect(prompt(page)).toHaveValue("steer\nmore");
  await expect(thumbnail(page, "steer.png")).toBeVisible();
  await expect(errors(page)).toHaveText(["Interrupted"]);
});

test("a dropped prompt returns only to the page that sent it", async ({ ox: page, context }) => {
  await newDraft(page);
  await ask(page, "Bash", "{}");
  const other = await context.newPage();
  await other.goto(page.url());
  await expect(waiting(other).getByRole("article")).toHaveCount(1);
  await prompt(page).fill("steer");
  await prompt(page).press("Enter");
  await expect(prompt(page)).toHaveValue("");
  await expect(pending(other).getByRole("article")).toHaveText(["steer"]);
  await stop(other).click();
  await expect(pending(page)).toHaveCount(0);
  await expect(pending(other)).toHaveCount(0);
  await expect(errors(other)).toHaveText(["Interrupted"]);
  await expect(prompt(page)).toHaveValue("steer");
  await expect(prompt(other)).toHaveValue("");
});

// messaging creates sessions "first from A" and "first from B" and leaves B
// waiting on an approval, and returns their IDs.
async function messaging(page: Page) {
  await newSession(page, "first from A");
  const a = sessionId(page);
  await newSession(page, "first from B");
  const b = sessionId(page);
  await ask(page, "Bash", "{}");
  return { a, b };
}

const fromA = (page: Page) => transcript(page).getByRole("article", { name: "Message from first from A" });

test("pending inputs show in order at the transcript's end and hold Send", async ({ ox: page, services }) => {
  const { a, b } = await messaging(page);
  await prompt(page).fill("steer");
  await prompt(page).press("Enter");
  await expect(pending(page).getByRole("article")).toHaveText(["steer"]);
  expect(await services.callTool(a, "send_message", { to: b, text: "hello from A" })).toBe(`Message queued for ${b}.`);
  await services.callTool(a, "send_message", { to: b, text: "another from A" });
  const queued = ["steer", "first from Ahello from A", "first from Aanother from A"];
  await expect(pending(page).getByRole("article", { name: "Prompt" })).toHaveText(["steer"]);
  await expect(pending(page).getByRole("article", { name: "Message from first from A" })).toHaveText(queued.slice(1));
  await expect(pending(page).getByRole("article")).toHaveText(queued);
  await expect(transcript(page).getByRole("article")).toHaveText([
    "first from B",
    "You said: first from B",
    "approve Bash {}",
    ...queued,
  ]);
  await prompt(page).fill("more");
  await expect(send(page)).toBeDisabled();
});

test("a pending message keeps its sender's label after the sender is deleted", async ({ ox: page, services }) => {
  const { a, b } = await messaging(page);
  await services.callTool(a, "send_message", { to: b, text: "hello from A" });
  await expect(fromA(page)).toHaveText(["first from Ahello from A"]);
  await menuItem(await openMenu(sessionItem(page, "first from A")), "Delete").click();
  await page.getByRole("alertdialog", { name: "Delete session?" }).getByRole("button", { name: "Delete" }).click();
  await expect(sessionButton(page, "first from A")).toHaveCount(0);
  await page.reload();
  await expect(pending(page).getByRole("article", { name: "Message from first from A" })).toHaveText([
    "first from Ahello from A",
  ]);
});

test("taken messages keep their labels after a reload", async ({ ox: page, services }) => {
  const { a, b } = await messaging(page);
  await services.callTool(a, "send_message", { to: b, text: "hello from A" });
  await services.callTool(a, "send_message", { to: b, text: "another from A" });
  await expect(pending(page).getByRole("article")).toHaveCount(2);
  await allow(waiting(page).getByRole("article"));
  await expect(pending(page)).toHaveCount(0);
  const taken = ["first from Ahello from A", "first from Aanother from A"];
  await expect(fromA(page)).toHaveText(taken);
  await expect(replies(page).last()).toContainText("another from A");
  await expect(stop(page)).toHaveCount(0);
  await page.reload();
  await expect(fromA(page)).toHaveText(taken);
});

test("Stop drops a pending message without touching the composer", async ({ ox: page, services }) => {
  const { a, b } = await messaging(page);
  await services.callTool(a, "send_message", { to: b, text: "hello from A" });
  await services.callTool(a, "send_message", { to: b, text: "another from A" });
  await expect(pending(page).getByRole("article", { name: "Message from first from A" })).toHaveCount(2);
  const interrupt = await hold(page, "session/interrupt");
  await stop(page).click();
  await interrupt.arrived;
  await prompt(page).fill("draft");
  interrupt.release();
  await expect(pending(page)).toHaveCount(0);
  await expect(fromA(page)).toHaveCount(0);
  await expect(prompt(page)).toHaveValue("draft");
  await expect(errors(page)).toHaveText(["Interrupted"]);
});

for (const outcome of ["taken", "dropped"] as const) {
  test(`a reconnect reconciles a prompt ${outcome} while the page was away`, async ({
    ox: page,
    services,
    context,
  }) => {
    await newDraft(page);
    await ask(page, "Bash", "{}");
    await prompt(page).fill("steer");
    await prompt(page).press("Enter");
    await expect(pending(page).getByRole("article")).toHaveText(["steer"]);
    const other = await context.newPage();
    await other.goto(page.url());
    await expect(pending(other).getByRole("article")).toHaveText(["steer"]);

    await expect(prompt(page)).toHaveValue("");
    await prompt(page).fill("next draft");
    // The page stays disconnected while the other page resolves the prompt.
    await page.route("**/events", (route) => route.abort());
    await services.restartRelay();
    await expect(page.getByRole("status").filter({ hasText: "Reconnecting…" })).toBeVisible();
    // Wait for the other page's new snapshot, not its old approval or the
    // HTTP acknowledgement of a session/get for some other session.
    await other.reload();
    await expect(pending(other).getByRole("article")).toHaveText(["steer"]);
    if (outcome === "taken") {
      await allow(waiting(other).getByRole("article"));
      await expect(replies(other).last()).toHaveText("You said: steer");
    } else {
      await stop(other).click();
      await expect(errors(other)).toHaveText(["Interrupted"]);
      await expect(prompt(other)).toHaveValue("");
    }
    await expect(pending(page).getByRole("article")).toHaveText(["steer"]);

    await page.unroute("**/events");
    await expect(send(page)).toBeEnabled({ timeout: 15_000 });
    const expected = outcome === "taken" ? ["approve Bash {}", "steer"] : ["approve Bash {}"];
    const composer = outcome === "taken" ? "next draft" : "steer\nnext draft";
    await expect(prompts(page)).toHaveText(expected);
    await expect(prompt(page)).toHaveValue(composer);
    // A later reload of the session must not restore the same input again.
    const snapshot = await hold(page, "session/get", { session_id: sessionId(page) });
    await services.restartRelay();
    await snapshot.arrived;
    snapshot.release();
    await expect(send(page)).toBeEnabled();
    await expect(prompt(page)).toHaveValue(composer);
    await expect(prompts(page)).toHaveText(expected);
  });
}

const questions =
  '{"questions":[{"question":"Which color?","header":"Color","options":[{"label":"Red","description":"Warm"},{"label":"Blue","description":"Cool"}],"multiSelect":false},{"question":"Which sections?","header":"Sections","options":[{"label":"Introduction","description":"a"},{"label":"Conclusion","description":"b"},{"label":"Appendix","description":"c"}],"multiSelect":true}]}';

// askQuestions has the fake harness ask the two questions above, and returns
// the form, its two questions, and its buttons.
async function askQuestions(page: Page) {
  await newDraft(page);
  const form = await ask(page, "AskUserQuestion", questions);
  return {
    form,
    color: form.getByRole("group", { name: /Which color\?/ }),
    sections: form.getByRole("group", { name: /Which sections\?/ }),
    submit: form.getByRole("button", { name: "Submit" }),
    next: form.getByRole("button", { name: "Next" }),
    previous: form.getByRole("button", { name: "Previous" }),
  };
}

test("Next waits for an answer to the shown question", async ({ ox: page }) => {
  const { form, color, sections, submit, next, previous } = await askQuestions(page);
  await expect(form.getByText("1 of 2")).toBeVisible();
  await expect(color).toBeVisible();
  await expect(sections).toBeHidden();
  await expect(previous).toBeDisabled();
  await expect(submit).toHaveCount(0);
  await expect(next).toBeDisabled();
  await color.getByRole("radio", { name: "Red" }).check();
  await next.click();
  await expect(sections).toBeVisible();
  await expect(color).toBeHidden();
  await expect(form.getByText("2 of 2")).toBeVisible();
  await expect(next).toHaveCount(0);
  await expect(submit).toBeDisabled();
  await sections.getByRole("checkbox", { name: "Appendix" }).check();
  await expect(submit).toBeEnabled();
});

test("Previous keeps answers", async ({ ox: page }) => {
  const { color, sections, submit, next, previous } = await askQuestions(page);
  await color.getByRole("textbox", { name: "Other answer" }).fill("Green");
  await next.click();
  await sections.getByRole("checkbox", { name: "Appendix" }).check();
  await previous.click();
  await expect(color.getByRole("radio", { name: "Other", exact: true })).toBeChecked();
  await expect(color.getByRole("textbox", { name: "Other answer" })).toHaveValue("Green");
  await next.click();
  await expect(sections.getByRole("checkbox", { name: "Appendix" })).toBeChecked();
  await expect(submit).toBeEnabled();
});

test("keyboard moves between questions", async ({ ox: page }) => {
  const { form, color, sections, previous } = await askQuestions(page);
  const otherAnswer = color.getByRole("textbox", { name: "Other answer" });
  await otherAnswer.press("Enter");
  await expect(form.getByText("1 of 2")).toBeVisible();
  await expect(sections).toBeHidden();
  await otherAnswer.fill("Green");
  await otherAnswer.press("Enter");
  await expect(sections).toBeVisible();
  const introduction = sections.getByRole("checkbox", { name: "Introduction" });
  await expect(introduction).toBeFocused();
  await introduction.check();
  await previous.click();
  await expect(color.getByRole("radio", { name: "Other", exact: true })).toBeFocused();
});

test("a form keeps its question and answers across a reconnect", async ({ ox: page, services }) => {
  const { form, color, sections, next } = await askQuestions(page);
  await color.getByRole("radio", { name: "Red" }).check();
  await next.click();
  await sections.getByRole("checkbox", { name: "Appendix" }).check();
  await services.restartRelay();
  await expect(main(page).getByRole("alert")).toHaveCount(0, { timeout: 10_000 });
  await prompt(page).fill("caught up");
  await expect(send(page)).toBeEnabled({ timeout: 10_000 });
  await expect(form.getByText("2 of 2")).toBeVisible();
  await expect(sections.getByRole("checkbox", { name: "Appendix" })).toBeChecked();
});

test("a form keeps its question and answers after switching away and back", async ({ ox: page }) => {
  const { form, color, sections, next, previous } = await askQuestions(page);
  await color.getByRole("radio", { name: "Red" }).check();
  await next.click();
  await sections.getByRole("checkbox", { name: "Appendix" }).check();
  await leaveAndReturn(page, "AskUserQuestion");
  await expect(form.getByText("2 of 2")).toBeVisible();
  await expect(sections.getByRole("checkbox", { name: "Appendix" })).toBeChecked();
  await previous.click();
  await expect(color.getByRole("radio", { name: "Red" })).toBeChecked();
});

test("a single question has no Previous or Next", async ({ ox: page }) => {
  await newDraft(page);
  const form = await ask(
    page,
    "AskUserQuestion",
    '{"questions":[{"question":"Which color?","header":"Color","options":[{"label":"Red"},{"label":"Blue"}],"multiSelect":false}]}',
  );
  await expect(form.getByRole("button", { name: "Previous" })).toHaveCount(0);
  await expect(form.getByRole("button", { name: "Next" })).toHaveCount(0);
  await expect(form.getByText("1 of 1")).toHaveCount(0);
  await form.getByRole("radio", { name: "Red" }).check();
  await expect(form.getByRole("button", { name: "Submit" })).toBeEnabled();
});

test("a question shows each option's preview", async ({ ox: page }) => {
  await newDraft(page);
  const form = await ask(
    page,
    "AskUserQuestion",
    '{"questions":[{"question":"Approve this wording?","header":"Wording","options":[{"label":"Approve as written","preview":"The page shows **every** session."},{"label":"Shorter","preview":"The page shows sessions."},{"label":"Revise"}],"multiSelect":false}]}',
  );
  await expect(form.getByRole("region", { name: "Preview" })).toHaveText([
    "The page shows every session.",
    "The page shows sessions.",
  ]);
});

test("choosing an option or Other leaves one answer to a single-select question", async ({ ox: page }) => {
  const { form, color, sections, submit, next } = await askQuestions(page);
  const other = color.getByRole("radio", { name: "Other", exact: true });
  const otherAnswer = color.getByRole("textbox", { name: "Other answer" });
  const red = color.getByRole("radio", { name: "Red" });
  await red.check();
  await other.check();
  await expect(red).not.toBeChecked();
  await expect(next).toBeDisabled();
  await red.check();
  await expect(next).toBeEnabled();
  await otherAnswer.fill("Green");
  await expect(red).not.toBeChecked();
  await otherAnswer.fill("");
  await expect(next).toBeDisabled();
  await otherAnswer.fill("Green");
  await red.check();
  await expect(other).not.toBeChecked();
  await expect(otherAnswer).toHaveValue("Green");
  await next.click();
  await sections.getByRole("checkbox", { name: "Introduction" }).check();
  await submit.click();
  await expect(form).toHaveCount(0);
  await expect(toolCall(page, "AskUserQuestion")).toContainText('"answers":{"Which color?":"Red",');
});

test("submitted answers reach the tool by question text", async ({ ox: page }) => {
  const { form, color, sections, submit, next } = await askQuestions(page);
  await expect(color).toContainText("Warm");
  await color.getByRole("radio", { name: "Red" }).check();
  await next.click();
  await sections.getByRole("checkbox", { name: "Appendix" }).check();
  await sections.getByRole("checkbox", { name: "Introduction" }).check();
  await sections.getByRole("textbox", { name: "Other answer" }).fill("Glossary");
  await submit.click();
  await expect(form).toHaveCount(0);
  await expect(toolCall(page, "AskUserQuestion")).toContainText(
    `{"behavior":"allow","updatedInput":${questions.slice(0, -1)},"answers":{"Which color?":"Red","Which sections?":"Introduction, Appendix, Glossary"}}}`,
  );
  await expect(stop(page)).toHaveCount(0);
});

test("Decline denies the question", async ({ ox: page }) => {
  const { form, color, next } = await askQuestions(page);
  await color.getByRole("radio", { name: "Red" }).check();
  await next.click();
  await form.getByRole("button", { name: "Decline" }).click();
  await expect(form).toHaveCount(0);
  await expect(toolCall(page, "AskUserQuestion")).toContainText(
    '{"behavior":"deny","message":"User declined to answer"}',
  );
  await expect(stop(page)).toHaveCount(0);
});

test("a question form shows no raw input", async ({ ox: page }) => {
  const { form, color } = await askQuestions(page);
  await expect(color).toBeVisible();
  await expect(form).not.toContainText('"multiSelect"');
});

test("a long question keeps its buttons in view", async ({ ox: page }) => {
  await newDraft(page);
  await page.setViewportSize({ width: 390, height: 700 });
  await expect(sessions(page)).toBeHidden();
  const options = Array.from({ length: 12 }, (_, i) => ({
    label: `Option ${i + 1}`,
    description: "A description long enough to wrap onto a second line on a phone",
  }));
  const form = await ask(
    page,
    "AskUserQuestion",
    JSON.stringify({ questions: [{ question: "Which option?", header: "Option", options, multiSelect: false }] }),
  );
  const submit = form.getByRole("button", { name: "Submit" });
  await expect(form.getByRole("group").getByText("Which option?")).toBeInViewport({ ratio: 1 });
  await expect(form.getByRole("button", { name: "Decline" })).toBeInViewport({ ratio: 1 });
  await expect(submit).toBeInViewport({ ratio: 1 });
  await form.getByRole("radio", { name: "Option 12" }).check();
  await expect(submit).toBeInViewport({ ratio: 1 });
  await expect(submit).toBeEnabled();
});

test("a long command keeps its approval's choices in view", async ({ ox: page }) => {
  await newDraft(page);
  const command = Array.from({ length: 30 }, (_, i) => `echo line ${i + 1}`).join("\n");
  const approval = await ask(page, "Bash", JSON.stringify({ command }));
  await expect(approval.getByText("echo line 1", { exact: false }).first()).toBeInViewport();
  await expect(approval.getByRole("radio", { name: "Allow" })).toBeInViewport({ ratio: 1 });
  await expect(approval.getByRole("textbox", { name: "Other response" })).toBeInViewport({ ratio: 1 });
  await expect(approval.getByRole("button", { name: "Submit" })).toBeInViewport({ ratio: 1 });
});

test("a malformed question falls back to Allow and Deny", async ({ ox: page }) => {
  await newDraft(page);
  const approval = await ask(page, "AskUserQuestion", '{"questions":"x"}');
  await expect(approval.getByRole("radio", { name: "Allow" })).toBeVisible();
  await expect(approval.getByRole("radio", { name: "Deny" })).toBeVisible();
});

test("a tool whose process ended with oxd shows stopped on every page", async ({
  ox: page,
  services,
  config,
  context,
}) => {
  await newDraft(page);
  await ask(page, "Bash", '{"command":"sleep 60"}');
  const marker = toolCall(page, "Bash").getByRole("img");
  await expect(marker).toHaveAccessibleName("running");
  await services.restartDaemon(config, "SIGKILL");
  await expect(marker).toHaveAccessibleName("stopped");
  await prompt(page).fill("after the crash");
  await prompt(page).press("Enter");
  await expect(replies(page).last()).toHaveText("You said: after the crash");
  const other = await context.newPage();
  await other.goto(page.url());
  await expect(transcript(other).getByRole("group", { name: "Bash" }).getByRole("img")).toHaveAccessibleName("stopped");
});

test("a tool its turn ended without a result shows stopped", async ({ ox: page }) => {
  // The page hears no tool_result, as with Ur, which publishes none for an interrupted call.
  await page.addInitScript(() => {
    const Original = window.EventSource;
    window.EventSource = class extends Original {
      constructor(url: string | URL, init?: EventSourceInit) {
        super(url, init);
        this.addEventListener("message", (event) => {
          if (JSON.parse(event.data).params?.type === "tool_result") event.stopImmediatePropagation();
        });
      }
    };
  });
  await page.goto(page.url());
  await newDraft(page);
  await ask(page, "Bash", '{"command":"sleep 60"}');
  const marker = toolCall(page, "Bash").getByRole("img");
  await expect(marker).toHaveAccessibleName("running");
  await stop(page).click();
  await expect(marker).toHaveAccessibleName("stopped");
});

test("a reconnect keeps an expanded tool call open", async ({ ox: page, services }) => {
  await newDraft(page);
  await allow(await ask(page, "Bash", '{"command":"ls"}'));
  await expect(stop(page)).toHaveCount(0);
  const tool = toolCall(page, "Bash");
  const input = tool.getByText('{ "command": "ls" }', { exact: true });
  await expect(input).toBeHidden();
  await tool.click();
  await expect(input).toBeVisible();
  // Send waits for the session's reloaded transcript.
  await prompt(page).fill("after the reconnect");
  const snapshot = await hold(page, "session/get");
  await services.restartRelay();
  await snapshot.arrived;
  await expect(send(page)).toBeDisabled();
  snapshot.release();
  await expect(send(page)).toBeEnabled();
  await expect(input).toBeVisible();
});

test("a session whose harness is no longer offered shows its settings", async ({ ox: page, services }) => {
  await newSession(page, "harness retired");
  const ur = {
    models: [{ id: "deepseek/deepseek-v4.1-flash-1017", name: "DeepSeek", efforts: [{ id: "low", name: "Low" }] }],
  };
  await services.restartDaemon({
    harnesses: { ur },
    defaults: { harness: "ur", model: ur.models[0].id, effort: "low", permission_mode: "manual" },
    titling: { harness: "ur", model: ur.models[0].id, effort: "low" },
    max_child_depth: 2,
    auto_archive_minutes: 60,
    auto_park_minutes: 5,
  });
  await expect(model(page)).toContainText("echo");
  await expect(permissionMode(page)).toHaveValue("manual");
});

test("reselecting a model repairs a retired effort when there is only one choice", async ({ ox: page, services }) => {
  await newSession(page, "retired effort");
  const effort = page.getByRole("slider", { name: "Effort" });
  await openModelPicker(page);
  await effort.press("End");
  await expect(model(page)).toContainText("High");
  await expect(model(page)).not.toHaveAttribute("aria-busy");
  await page.keyboard.press("Escape");
  const fake = fakeConfig.harnesses.fake;
  const echo = fake.models[0];
  await services.restartDaemon({
    ...fakeConfig,
    harnesses: { fake: { ...fake, models: [{ ...echo, efforts: echo.efforts.slice(0, 1) }] } },
  });
  await expect(model(page)).toContainText("high");
  await openModelPicker(page);
  await expect(effort).toBeDisabled();
  await page.getByRole("option", { name: "Echo" }).click();
  await expect(model(page)).toContainText("Low");
  await expect(model(page)).not.toHaveAttribute("aria-busy");
  await page.reload();
  await expect(model(page)).toContainText("Low");
});

test("a lost creation reply is recovered after leaving the draft", async ({ page, services }) => {
  const cutoff = await cutReply(page, "session_id");
  await open(page, services);
  await newSession(page, "another conversation");
  const listed = sessions(page).getByRole("listitem");
  await expect(listed).toHaveCount(1);
  await newDraft(page);
  await cutoff.arm();
  await prompt(page).fill("recover my prompt");
  await prompt(page).press("Enter");
  await cutoff.cut;
  // The open draft's row joins the two sessions.
  await expect(listed).toHaveCount(3);
  await expect(prompt(page)).toHaveValue("");
  await sessionButton(page, "another conversation").click();
  await services.restartRelay();
  await page.getByRole("button", { name: "Reopen draft" }).click();
  await expect(prompt(page)).toHaveValue("recover my prompt");
  await expect(main(page).getByRole("status")).toContainText("Session recovered");
  await expect(prompts(page)).toHaveCount(0);
  await send(page).click();
  await expect(replies(page)).toHaveText(["You said: recover my prompt"]);
  await expect(listed).toHaveCount(2);
});

test("a lost creation reply recovers the shown draft's session without sending", async ({ page, services }) => {
  const cutoff = await cutReply(page, "session_id");
  await open(page, services);
  const sends = rpcCalls(page, "session/send");
  await newDraft(page);
  await cutoff.arm();
  await prompt(page).fill("retry my prompt");
  await prompt(page).press("Enter");
  await cutoff.cut;
  await services.restartRelay();
  await expect(main(page).getByRole("status")).toContainText("Session recovered");
  await expect(prompt(page)).toHaveValue("retry my prompt");
  await expect(prompts(page)).toHaveCount(0);
  expect(sends).toEqual([]);
});

test("session list membership and order don't wait for transcripts", async ({ ox: page, services }) => {
  const listed = sessions(page).getByRole("listitem");
  const firstSnapshot = await hold(page, "session/get");
  await newDraft(page);
  await prompt(page).fill("older session");
  await prompt(page).press("Enter");
  await firstSnapshot.arrived;
  await expect(listed).toHaveText(["older session"]);
  await expect(menuItem(await openMenu(workspaceSection(page, services.workspace)), "Remove workspace")).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(main(page).getByRole("status")).toHaveText("Loading session…");
  await newSession(page, "younger session");
  await expect(listed).toHaveText(["younger session", "older session"]);
  firstSnapshot.release();
  await expect(listed).toHaveText(["younger session", "older session"]);

  const reloadSnapshot = await hold(page, "session/get", { session_id: sessionId(page) });
  await page.reload();
  await reloadSnapshot.arrived;
  await expect(main(page).getByRole("status")).toHaveText("Loading session…");
  await expect(listed).toHaveText(["younger session", "older session"]);
  for (const title of ["younger session", "older session"])
    await expect(sessionItem(page, title).getByRole("img", { name: "idle" })).toBeVisible();
  reloadSnapshot.release();
  await expect(replies(page)).toHaveText(["You said: younger session"]);
  await expect(listed).toHaveText(["younger session", "older session"]);
});

test("a hash change selects the session it names", async ({ ox: page }) => {
  await newSession(page, "older session");
  const url = page.url();
  await newSession(page, "younger session");
  await page.goto(url);
  await expect(sessionButton(page, "older session")).toHaveAttribute("aria-current", "page");
  await expect(replies(page)).toHaveText(["You said: older session"]);
});

test("Delete closes its dialog and removes the row before oxd answers, and a refusal brings it back with the error", async ({
  ox: page,
}) => {
  await newSession(page, "delete me");
  const held = await hold(page, "session/destroy");
  await menuItem(await openMenu(sessionItem(page, "delete me")), "Delete").click();
  const dialog = page.getByRole("alertdialog", { name: "Delete session?" });
  await dialog.getByRole("button", { name: "Delete" }).click();
  await held.arrived;
  await expect(dialog).toBeHidden();
  await expect(sessionButton(page, "delete me")).toHaveCount(0);
  held.fail("relay unavailable");
  await expect(sessions(page).getByRole("alert")).toHaveText("relay unavailable");
  await expect(sessionButton(page, "delete me")).toBeVisible();
});

test("a session created in a worktree runs in it, under Ox's worktree directory", async ({ ox: page, services }) => {
  gitRepo(services.workspace);
  await newSessionButton(page).click();
  await expect(location(page)).toHaveValue("worktree");
  await prompt(page).fill("in a worktree");
  await send(page).click();
  await expect(heading(page)).toHaveText("in a worktree");
  await expect(heading(page)).toHaveAccessibleDescription(new RegExp(`^${realpathSync(services.worktrees)}/`));
});

test("a session shows its current branch under its composer", async ({ ox: page, services }) => {
  gitRepo(services.workspace);
  const branch = (name: string) => page.getByRole("main").getByText(name, { exact: true });
  const current = execFileSync("git", ["-C", services.workspace, "branch", "--show-current"], { env: gitEnv })
    .toString()
    .trim();
  await newSession(page, "on a branch");
  await expect(branch(current)).toBeVisible();
  execFileSync("git", ["-C", services.workspace, "branch", "-m", "renamed"], { env: gitEnv });
  await expect(branch("renamed")).toBeVisible();
});

test("a session shows the lines its branch adds and removes beside the branch", async ({ ox: page, services }) => {
  gitRepo(services.workspace);
  const count = (text: string) => page.getByRole("main").getByText(text, { exact: true });
  await newSession(page, "on a branch");
  await expect(count("+0")).toBeVisible();
  await expect(count("−0")).toBeVisible();
  writeFileSync(join(services.workspace, "committed.txt"), "edited\nmore\n");
  await expect(count("+2")).toBeVisible();
  await expect(count("−1")).toBeVisible();
});

test("a detached HEAD shows its commit and totals under the composer and in the file tree", async ({
  ox: page,
  services,
}) => {
  gitRepo(services.workspace);
  execFileSync("git", ["-C", services.workspace, "checkout", "-q", "--detach"], { env: gitEnv });
  const commit = execFileSync("git", ["-C", services.workspace, "rev-parse", "--short", "HEAD"], { env: gitEnv })
    .toString()
    .trim();
  writeFileSync(join(services.workspace, "committed.txt"), "edited\nmore\n");
  await newSession(page, "detached");
  await showFiles(page);
  await expect(files(page).getByRole("button", { name: `${commit} +2 −1` })).toBeVisible();
  await page
    .getByRole("main")
    .getByRole("button", { name: `${commit} +2 −1` })
    .click();
  await expect(page.getByRole("tab", { name: /^Changes/ })).toHaveAttribute("aria-selected", "true");
});

test("clicking the branch under the composer opens Changes", async ({ ox: page, services }) => {
  gitRepo(services.workspace);
  const current = execFileSync("git", ["-C", services.workspace, "branch", "--show-current"], { env: gitEnv })
    .toString()
    .trim();
  await newSession(page, "on a branch");
  await page
    .getByRole("main")
    .getByRole("button", { name: `${current} +0 −0` })
    .click();
  await expect(page.getByRole("tab", { name: /^Changes/ })).toHaveAttribute("aria-selected", "true");
});

test("a worktree session shows its worktree's branch under its composer", async ({ ox: page, services }) => {
  gitRepo(services.workspace);
  await newSessionButton(page).click();
  await prompt(page).fill("in a worktree");
  await send(page).click();
  await expect(heading(page)).toHaveText("in a worktree");
  await expect(page.getByRole("main").getByText(/^ox\//)).toBeVisible();
});

test("a failed worktree creation keeps the draft's text and its Worktree choice", async ({ ox: page, services }) => {
  gitRepo(services.workspace);
  await newSessionButton(page).click();
  await prompt(page).fill("fails to create");
  await expect(location(page)).toHaveValue("worktree");
  const create = await hold(page, "session/create");
  await prompt(page).press("Enter");
  await create.arrived;
  create.fail("worktree unavailable");
  await expect(main(page).getByRole("alert")).toContainText("worktree unavailable");
  await expect(prompt(page)).toHaveValue("fails to create");
  await expect(location(page)).toHaveValue("worktree");
});

test("outside a git repository, the Location menu offers only Local and the session runs in the workspace", async ({
  ox: page,
  services,
}) => {
  await newSessionButton(page).click();
  await expect(location(page)).toHaveValue("local");
  await expect(location(page).getByRole("option")).toHaveText(["Local"]);
  await prompt(page).fill("no repository");
  await send(page).click();
  await expect(heading(page)).toHaveText("no repository");
  await expect(heading(page)).toHaveAccessibleDescription(services.workspace);
});

test("a draft's Location menu offers Worktree once its workspace becomes a git repository", async ({
  ox: page,
  services,
}) => {
  await newSessionButton(page).click();
  await expect(location(page).getByRole("option")).toHaveText(["Local"]);
  gitRepo(services.workspace);
  await expect(location(page).getByRole("option")).toHaveText(["Local", "Worktree"]);
  await expect(location(page)).toHaveValue("worktree");
});

test("deleting a worktree session says it deletes the worktree and keeps the branch", async ({
  ox: page,
  services,
}) => {
  gitRepo(services.workspace);
  await newSessionButton(page).click();
  await prompt(page).fill("delete my worktree");
  await send(page).click();
  await expect(replies(page)).toHaveText(["You said: delete my worktree"]);
  await menuItem(await openMenu(sessionItem(page, "delete my worktree")), "Delete").click();
  const dialog = page.getByRole("alertdialog", { name: "Delete session?" });
  await expect(dialog).toHaveAccessibleDescription(
    'This deletes "delete my worktree", its history, and its worktree. The branch and its commits are not deleted.',
  );
  await dialog.getByRole("button", { name: "Delete" }).click();
  await expect(sessionButton(page, "delete my worktree")).toHaveCount(0);
});

test("on reconnect each session waits for its own settings", async ({ ox: page, services, context }) => {
  await newSession(page, "available independently");
  await newSession(page, "refresh my settings");
  const other = await context.newPage();
  await other.goto(page.url());
  await expect(replies(other)).toHaveText(["You said: refresh my settings"]);

  const snapshot = await hold(page, "session/get", { session_id: sessionId(page) });
  await services.restartRelay();
  await snapshot.arrived;
  await permissionMode(other).selectOption("auto");
  await expect(permissionMode(other)).not.toHaveAttribute("aria-busy");
  await prompt(other).fill("written while reloading");
  await prompt(other).press("Enter");
  await expect(replies(other).last()).toHaveText("You said: written while reloading");
  await expect(permissionMode(page)).toHaveValue("manual");
  await expect(prompts(page)).toHaveText(["refresh my settings"]);
  await prompt(page).fill("after reload");
  await expect(send(page)).toBeDisabled();
  await sessionButton(page, "available independently").click();
  await prompt(page).fill("next");
  await expect(send(page)).toBeEnabled();
  await sessionButton(page, "refresh my settings").click();
  snapshot.release();
  await expect(permissionMode(page)).toHaveValue("auto");
  await expect(prompts(page)).toHaveText(["refresh my settings", "written while reloading"]);
  await expect(send(page)).toBeEnabled();
  await prompt(other).fill("written after reloading");
  await prompt(other).press("Enter");
  await expect(prompts(page)).toHaveText(["refresh my settings", "written while reloading", "written after reloading"]);
});

test("a creation failed by an empty relay answer shows its error with Reopen draft", async ({ ox: page }) => {
  await newSession(page, "existing conversation");
  await newDraft(page);
  const create = await hold(page, "session/create");
  await prompt(page).fill("keep this draft");
  await prompt(page).press("Enter");
  await create.arrived;
  await sessionButton(page, "existing conversation").click();
  create.fail("");
  const error = page.getByRole("alert").filter({ hasText: "502" });
  await expect(error).toBeVisible();
  await error.getByRole("button", { name: "Reopen draft" }).click();
  await expect(prompt(page)).toHaveValue("keep this draft");
});

test("a reconnect repeats a failed request until the page catches up", async ({ ox: page, services, context }) => {
  await newSession(page, "first");
  await newSession(page, "second");
  const other = await context.newPage();
  await other.goto(page.url());
  await expect(replies(other)).toHaveText(["You said: second"]);

  const id = sessionId(page);
  const listing = await hold(page, "workspace/list");
  const snapshot = await hold(page, "session/get", { session_id: id });
  await services.restartRelay();
  await listing.arrived;
  listing.fail("listing unavailable");
  const alert = page.getByRole("alert").filter({ hasText: "listing unavailable" });
  await expect(alert).toBeVisible();
  await snapshot.arrived;
  snapshot.fail("snapshot unavailable");
  await expect(page.getByRole("alert").filter({ hasText: "snapshot unavailable" })).toBeVisible();
  await prompt(other).fill("while failing");
  await prompt(other).press("Enter");
  await expect(replies(other).last()).toHaveText("You said: while failing");
  await expect(prompts(page)).toHaveText(["second", "while failing"]);
  await prompt(page).fill("next");
  await expect(send(page)).toBeEnabled();
  await expect(page.getByRole("alert")).toHaveCount(0);
});

clocked("a retry from a dropped stream does not use the next stream", async ({ ox: page, services }) => {
  await newSession(page, "first");
  const reconnecting = page.getByRole("status").filter({ hasText: "Reconnecting…" });
  // The first stream's reload sleeps on the paused clock after a failure.
  const listing = await hold(page, "workspace/list");
  await services.restartRelay();
  await expect(reconnecting).toBeVisible();
  await showPage(page);
  await listing.arrived;
  listing.fail("listing unavailable");
  await expect(page.getByRole("alert").filter({ hasText: "listing unavailable" })).toBeVisible();

  const catalog = await hold(page, "harness/list");
  const lists = rpcCalls(page, "workspace/list");
  await services.restartRelay();
  await expect(reconnecting).toBeVisible();
  await showPage(page);
  await catalog.arrived;
  // Wakes the first stream's retry while the second stream's reload waits.
  await page.clock.runFor(1000);
  catalog.release();
  await prompt(page).fill("next");
  await expect(send(page)).toBeEnabled();
  expect(lists).toHaveLength(1);
});

clocked("a session's load from a dropped stream does not use the next stream", async ({ ox: page, services }) => {
  await newSession(page, "parent");
  // The load that the first reconnect starts sleeps on the paused clock after
  // a failure.
  const snapshot = await hold(page, "session/get");
  await services.restartRelay();
  await expect(page.getByRole("status").filter({ hasText: "Reconnecting…" })).toBeVisible();
  await showPage(page);
  await snapshot.arrived;
  snapshot.fail("snapshot unavailable");
  await expect(page.getByRole("alert").filter({ hasText: "snapshot unavailable" })).toBeVisible();

  const posted: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "POST" || !request.url().includes("/rpc")) return;
    const { method } = request.postDataJSON();
    if (["harness/list", "workspace/list", "session/get"].includes(method)) posted.push(method);
  });
  const catalog = await hold(page, "harness/list");
  await services.restartRelay();
  await expect(page.getByRole("status").filter({ hasText: "Reconnecting…" })).toBeVisible();
  await showPage(page);
  await catalog.arrived;
  // Wakes the dropped stream's load while the next stream's reload waits.
  await page.clock.runFor(1000);
  catalog.release();
  await expect.poll(() => posted).toEqual(["harness/list", "workspace/list", "session/get"]);
});

// createChild has session parent create a child titled title, which starts
// with message, and returns the child's ID and directory.
async function createChild(services: Services, parent: string, title: string, args: Record<string, string> = {}) {
  const created = JSON.parse(
    await services.callTool(parent, "create_session", {
      name: title.toLowerCase().replaceAll(" ", "-"),
      title,
      message: "hello",
      ...args,
    }),
  );
  return created as { session_id: string; directory: string };
}

// family creates the session "Parent", its child "Child", and the child's
// child "Grandchild", and waits until all three are idle. Child reports its
// own turn and its turn on Grandchild's report, and Parent takes both before
// the family goes quiet.
async function family(page: Page, services: Services) {
  await newSession(page, "Parent");
  const child = await createChild(services, sessionId(page), "Child");
  await createChild(services, child.session_id, "Grandchild");
  await expect(transcript(page).getByRole("region", { name: "Report from Child" })).toHaveCount(2);
  for (const title of ["Parent", "Child", "Grandchild"]) {
    await expect(sessionButton(page, title)).toHaveAccessibleDescription("idle");
  }
}

// archive archives the session titled title from its menu.
async function archive(page: Page, title: string) {
  await menuItem(await openMenu(sessionItem(page, title)), "Archive").click();
  await expect(sessionButton(page, title)).toHaveCount(0);
}

// showArchived shows the archived sessions of the services' workspace.
async function showArchived(page: Page, services: Services) {
  await menuItem(await openMenu(workspaceSection(page, services.workspace)), "Show archived").click();
}

// remove deletes the session titled title from its menu.
async function remove(page: Page, title: string) {
  await menuItem(await openMenu(sessionItem(page, title)), "Delete").click();
  await page.getByRole("alertdialog", { name: "Delete session?" }).getByRole("button", { name: "Delete" }).click();
  await expect(sessionButton(page, title)).toHaveCount(0);
}

test("a child session shows its title, its directory, its files, and its parent's message, also after a reload", async ({
  ox: page,
  services,
}) => {
  await newSession(page, "child parent");
  const dir = basename(mkdtempSync(`${services.workspace}/child-`));
  const child = await createChild(services, sessionId(page), "Helper child", { message: "**hello** child", dir });
  const directory = `${services.workspace}/${dir}`;
  expect(child.directory).toBe(directory);
  writeFileSync(join(directory, "child.txt"), "the child's file\n");
  writeFileSync(join(services.workspace, "workspace.txt"), "");
  const files = page.getByRole("complementary", { name: "Files" });
  for (const reload of [false, true]) {
    if (reload) await page.reload();
    await sessionButton(page, "Helper child").click();
    await expect(heading(page)).toHaveText("Helper child");
    expect(sessionId(page)).toBe(child.session_id);
    await expect(heading(page)).toHaveAccessibleDescription(directory);
    const message = transcript(page).getByRole("article", { name: "Message from child parent" });
    await expect(message).toHaveText("child parenthello child");
    await expect(message.getByRole("strong")).toHaveText("hello");

    await expect(files.getByRole("button", { name: "child.txt", exact: true })).toBeVisible();
    await expect(files.getByRole("button", { name: "workspace.txt", exact: true })).toHaveCount(0);
    await files.getByRole("button", { name: "child.txt", exact: true }).click();
    await expect(page.getByRole("region", { name: "File" })).toHaveText("the child's file");
  }
});

test("a child's reply reaches its parent as a report headed with its title, also after a reload", async ({
  ox: page,
  services,
}) => {
  await newSession(page, "report parent");
  const parent = sessionId(page);
  await createChild(services, parent, "Report child", { message: "**hello**" });
  for (const reload of [false, true]) {
    if (reload) await page.reload();
    const report = transcript(page)
      .getByRole("article", { name: "Session reports" })
      .getByRole("region", { name: "Report from Report child" });
    await expect(report).toContainText(`Report childYou said: Message from Ox session ${parent} ("report parent")`);
    await expect(report.getByRole("strong")).toHaveText("hello");
    await expect(replies(page).last()).toContainText("You said: Reports from sessions you started");
  }
});

test("children list oldest first beneath their parent, each level one deeper, after newer top-level sessions", async ({
  ox: page,
  services,
}) => {
  await newSession(page, "tree root");
  const root = sessionId(page);
  await newSession(page, "after the root");
  const first = await createChild(services, root, "Tree first");
  await createChild(services, first.session_id, "Tree leaf");
  await createChild(services, root, "Tree second");
  const listed = sessions(page).getByRole("listitem");
  await expect(listed).toHaveText(["after the root", "tree root", "Tree first", "Tree leaf", "Tree second"]);
  await expect(sessions(page).getByRole("listitem", { level: 1 })).toHaveText(["after the root", "tree root"]);
  await expect(sessions(page).getByRole("listitem", { level: 2 })).toHaveText(["Tree first", "Tree second"]);
  await expect(sessions(page).getByRole("listitem", { level: 3 })).toHaveText(["Tree leaf"]);
});

// chevron is the button that hides and shows the sessions beneath the
// session titled title.
const chevron = (page: Page, title: string) =>
  sessionItem(page, title).getByRole("button", { name: "Child sessions", includeHidden: true });

// toggleChildren hovers the row of the session titled title and clicks its
// chevron.
async function toggleChildren(page: Page, title: string) {
  await sessionItem(page, title).hover();
  await chevron(page, title).click();
}

test("only a session with children has a chevron", async ({ ox: page, services }) => {
  await family(page, services);
  await expect(chevron(page, "Parent")).toHaveCount(1);
  await expect(chevron(page, "Child")).toHaveCount(1);
  await expect(chevron(page, "Grandchild")).toHaveCount(0);
});

test("the keyboard reaches a row's chevron after a click on it", async ({ ox: page, services }) => {
  await family(page, services);
  await toggleChildren(page, "Child");
  await page.mouse.move(0, 0);
  await page.keyboard.press("Shift+Tab");
  await expect(sessionButton(page, "Child")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(chevron(page, "Child")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(sessionItem(page, "Child").getByRole("button", { name: "Session actions" })).toBeFocused();
});

test("a chevron hides and shows every session beneath it without opening its session", async ({
  ox: page,
  services,
}) => {
  await family(page, services);
  const listed = sessions(page).getByRole("listitem");
  await sessionButton(page, "Child").click();
  const url = page.url();
  await toggleChildren(page, "Child");
  await expect(listed).toHaveText(["Parent", "Child"]);
  await expect(chevron(page, "Child")).toHaveAttribute("aria-expanded", "false");
  await expect(sessionButton(page, "Child")).toHaveAttribute("aria-current", "page");
  expect(page.url()).toBe(url);
  await toggleChildren(page, "Parent");
  await expect(listed).toHaveText(["Parent"]);
  // Showing the parent's children leaves the collapsed child collapsed.
  await toggleChildren(page, "Parent");
  await expect(listed).toHaveText(["Parent", "Child"]);
  await expect(chevron(page, "Child")).toHaveAttribute("aria-expanded", "false");
  await toggleChildren(page, "Child");
  await expect(listed).toHaveText(["Parent", "Child", "Grandchild"]);
});

test("hidden sessions stay hidden through a reconnect", async ({ ox: page, services }) => {
  await family(page, services);
  const listed = sessions(page).getByRole("listitem");
  await toggleChildren(page, "Parent");
  await expect(listed).toHaveText(["Parent"]);
  const list = await hold(page, "workspace/list");
  await services.restartRelay();
  await list.arrived;
  list.release();
  // Archive is enabled once the page is connected and has the new list.
  await expect(menuItem(await openMenu(sessionItem(page, "Parent")), "Archive")).toBeEnabled();
  await page.keyboard.press("Escape");
  await expect(listed).toHaveText(["Parent"]);
});

test("clicking a parent's row beside its buttons opens the session", async ({ ox: page, services }) => {
  await family(page, services);
  await sessionButton(page, "Child").click();
  await expect(heading(page)).toHaveText("Child");
  // The row's middle lies past the short title and its chevron.
  await sessionItem(page, "Parent").click();
  await expect(sessionButton(page, "Parent")).toHaveAttribute("aria-current", "page");
  await expect(heading(page)).toHaveText("Parent");
});

test("a reload shows every hidden session again", async ({ ox: page, services }) => {
  await family(page, services);
  const listed = sessions(page).getByRole("listitem");
  await toggleChildren(page, "Parent");
  await expect(listed).toHaveText(["Parent"]);
  await page.reload();
  await expect(listed).toHaveText(["Parent", "Child", "Grandchild"]);
});

test("collapsing the open session's family leaves it open, and a new child stays hidden", async ({
  ox: page,
  services,
}) => {
  await family(page, services);
  const parent = sessionId(page);
  const listed = sessions(page).getByRole("listitem");
  await sessionButton(page, "Grandchild").click();
  await toggleChildren(page, "Parent");
  await expect(listed).toHaveText(["Parent"]);
  await expect(heading(page)).toHaveText("Grandchild");
  await expect(sessionButton(page, "Parent")).not.toHaveAttribute("aria-current");

  const late = await createChild(services, parent, "Late child");
  await page.goto(`${new URL(page.url()).origin}/#${encodeURIComponent(late.session_id)}`);
  await expect(heading(page)).toHaveText("Late child");
  await expect(listed).toHaveText(["Parent"]);
  await toggleChildren(page, "Parent");
  await expect(listed).toHaveText(["Parent", "Child", "Grandchild", "Late child"]);
});

test.describe("on a touch screen", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("tapping Send sends and keeps the keyboard on the prompt", async ({ ox: page }) => {
    await setSafeArea(page, { top: 47, bottom: 34 });
    await newSessionButton(page).tap();
    await location(page).selectOption("local");
    await prompt(page).fill("first");
    await send(page).tap();
    await expect(replies(page).last()).toHaveText("You said: first");
    await prompt(page).fill("second");
    await send(page).tap();
    await expect(replies(page).last()).toHaveText("You said: second");
    await expect(prompt(page)).toBeFocused();
  });

  test("Return starts a new line", async ({ ox: page }) => {
    await newSession(page, "keyboard test");
    await prompt(page).fill("first line");
    await prompt(page).press("Enter");
    await prompt(page).pressSequentially("second line");
    await expect(prompt(page)).toHaveValue("first line\nsecond line");
    await expect(prompts(page)).toHaveText(["keyboard test"]);
  });

  test("a parent's chevron works without hover and keeps the session list open", async ({ ox: page, services }) => {
    await newSession(page, "Parent");
    await createChild(services, sessionId(page), "Child");
    await page.getByRole("button", { name: "Open sessions" }).tap();
    await expect(sessionButton(page, "Child")).toBeVisible();
    await chevron(page, "Parent").tap();
    await expect(sessionButton(page, "Child")).toHaveCount(0);
    await expect(sessions(page)).toBeVisible();
  });

  test("a wide table scrolls inside its reply instead of the transcript", async ({ ox: page }) => {
    const paths = [
      "cmd/ox/web/e2e/workspace.spec.ts:352",
      "cmd/ox/web/e2e/session.spec.ts:1220",
      "cmd/ox/web/src/FileView.tsx:14",
    ];
    const markdown = await reply(
      page,
      [
        "Locations",
        "",
        "| Title | Location |",
        "| --- | --- |",
        ...paths.map((path) => `| \`${path}\` | \`${path.split("/").pop()}\` |`),
      ].join("\n"),
    );
    const table = markdown.getByRole("table");
    await expect(table.getByRole("row")).toHaveCount(paths.length + 1);
    const lastCell = table.getByRole("row").last().getByRole("cell").last();
    await expect(lastCell).toHaveText("FileView.tsx:14");
    await expect(table).toBeInViewport({ ratio: 1 });
    await expect(lastCell).not.toBeInViewport({ ratio: 1 });
    await table.evaluate((el) => el.scrollTo({ left: el.scrollWidth }));
    await expect(lastCell).toBeInViewport({ ratio: 1 });
    await expect.poll(() => transcript(page).evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  });
});

test("a session with children cannot be deleted", async ({ ox: page, services }) => {
  await newSession(page, "Parent");
  await createChild(services, sessionId(page), "Child");
  await expect(sessionButton(page, "Child")).toBeVisible();
  const deletion = menuItem(await openMenu(sessionItem(page, "Parent")), "Delete");
  await expect(deletion).toHaveAccessibleDescription("Delete its child sessions first");
  await expect(deletion).toBeDisabled();
});

test("a session whose last child's delete is in flight offers Delete", async ({ ox: page, services }) => {
  await newSession(page, "Parent");
  await createChild(services, sessionId(page), "Child");
  await expect(sessionButton(page, "Child")).toBeVisible();
  await hold(page, "session/destroy");
  await menuItem(await openMenu(sessionItem(page, "Child")), "Delete").click();
  await page.getByRole("alertdialog", { name: "Delete session?" }).getByRole("button", { name: "Delete" }).click();
  await expect(sessionButton(page, "Child")).toHaveCount(0);
  const deletion = menuItem(await openMenu(sessionItem(page, "Parent")), "Delete");
  await expect(deletion).toBeEnabled();
  await expect(deletion).toHaveAccessibleDescription("");
});

test("a waiting descendant keeps its family from being archived", async ({ ox: page, services }) => {
  await family(page, services);
  await sessionButton(page, "Grandchild").click();
  await ask(page, "Bash", "{}");
  const blocked = menuItem(await openMenu(sessionItem(page, "Parent")), "Archive");
  await expect(blocked).toHaveAccessibleDescription("Wait until it and its child sessions are idle");
  await expect(blocked).toBeDisabled();
});

test("a child archived alone hides beneath its parent with its own children", async ({ ox: page, services }) => {
  await family(page, services);
  await archive(page, "Child");
  await expect(sessionButton(page, "Grandchild")).toHaveCount(0);
  await expect(sessionButton(page, "Parent")).toBeVisible();
  await showArchived(page, services);
  await expect(sessionItem(page, "Child")).toHaveAttribute("aria-level", "2");
  await expect(sessionItem(page, "Grandchild")).toHaveAttribute("aria-level", "3");
  await expect(sessionButton(page, "Child")).toHaveAccessibleDescription("archived");
  await expect(sessionButton(page, "Grandchild")).toHaveAccessibleDescription("archived");
  await expect(sessionButton(page, "Parent")).toHaveAccessibleDescription("idle");
});

test("archiving a parent archives the sessions beneath it", async ({ ox: page, services }) => {
  await family(page, services);
  await archive(page, "Parent");
  await expect(sessionButton(page, "Child")).toHaveCount(0);
  await expect(sessionButton(page, "Grandchild")).toHaveCount(0);
  await showArchived(page, services);
  for (const title of ["Parent", "Child", "Grandchild"]) {
    await expect(sessionButton(page, title)).toHaveAccessibleDescription("archived");
  }
});

test("a child cannot be unarchived while its parent is archived", async ({ ox: page, services }) => {
  await family(page, services);
  await archive(page, "Parent");
  await showArchived(page, services);
  const unarchive = menuItem(await openMenu(sessionItem(page, "Child")), "Unarchive");
  await expect(unarchive).toHaveAccessibleDescription("Unarchive its parent first");
  await expect(unarchive).toBeDisabled();
  await page.keyboard.press("Escape");
  await sessionButton(page, "Child").click();
  await expect(main(page).getByText("This session is archived with its parent.")).toBeVisible();
  await expect(main(page).getByRole("button", { name: "Unarchive" })).toBeDisabled();
});

test("archived sessions show with an archived marker when shown", async ({ ox: page, services }) => {
  await newSession(page, "archive me");
  await archive(page, "archive me");
  await showArchived(page, services);
  await expect(sessionItem(page, "archive me").getByRole("img", { name: "archived" })).toBeVisible();
  await expect(sessionButton(page, "archive me")).toHaveAccessibleDescription("archived");
});

test("a pinned session lists first, also before oxd answers and after a reload", async ({ ox: page, services }) => {
  await newSession(page, "older");
  await newSession(page, "newer");
  const rows = workspaceSection(page, services.workspace).getByRole("listitem");
  await expect(rows).toHaveText(["newer", "older"]);
  const pin = await hold(page, "session/pin");
  await sessionItem(page, "older").click({ button: "right" });
  await menuItem(page.getByRole("menu"), "Pin").click();
  await pin.arrived;
  await expect(rows).toHaveText(["older", "newer"]);
  pin.release();
  await expect(menuItem(await openMenu(sessionItem(page, "older")), "Unpin")).toBeEnabled();
  await page.keyboard.press("Escape");
  await page.reload();
  await expect(rows).toHaveText(["older", "newer"]);
  await menuItem(await openMenu(sessionItem(page, "older")), "Unpin").click();
  await expect(rows).toHaveText(["newer", "older"]);
});

test("a child session's menu offers no Pin", async ({ ox: page, services }) => {
  await newSession(page, "Parent");
  await createChild(services, sessionId(page), "Child");
  const menu = await openMenu(sessionItem(page, "Child"));
  await expect(menuItem(menu, "Archive")).toBeVisible();
  await expect(menuItem(menu, "Pin")).toHaveCount(0);
});

test.describe("with clipboard access", () => {
  test.use({ permissions: ["clipboard-read", "clipboard-write"] });

  test("a session's Copy path copies the directory it works in", async ({ ox: page, services }) => {
    await newSession(page, "hello");
    await menuItem(await openMenu(sessionItem(page, "hello")), "Copy path").click();
    await expect.poll(() => clipboard(page)).toBe(services.workspace);
  });

  test("a session's Copy session ID copies its ID", async ({ ox: page }) => {
    await newSession(page, "hello");
    await menuItem(await openMenu(sessionItem(page, "hello")), "Copy session ID").click();
    await expect.poll(() => clipboard(page)).toBe(sessionId(page));
  });
});

test("deleting a family from the leaves up enables each parent's Delete", async ({ ox: page, services }) => {
  await family(page, services);
  for (const title of ["Parent", "Child"]) {
    await expect(menuItem(await openMenu(sessionItem(page, title)), "Delete")).toBeDisabled();
    await page.keyboard.press("Escape");
  }
  await remove(page, "Grandchild");
  await remove(page, "Child");
  await expect(menuItem(await openMenu(sessionItem(page, "Parent")), "Delete")).toBeEnabled();
});

test("Archive waits until the session is idle", async ({ ox: page }) => {
  await newSession(page, "archive me");
  const approval = await ask(page, "Bash", '{"command":"ls"}');
  const busy = menuItem(await openMenu(sessionItem(page, "archive me")), "Archive");
  await expect(busy).toHaveAccessibleDescription("Wait until it is idle");
  await expect(busy).toBeDisabled();
  await page.keyboard.press("Escape");
  await allow(approval);
  await expect(stop(page)).toHaveCount(0);
  await expect(menuItem(await openMenu(sessionItem(page, "archive me")), "Archive")).toBeEnabled();
});

test("Archive and Unarchive are unavailable while not connected", async ({ ox: page, services }) => {
  await newSession(page, "archive me");
  const offline = await hold(page, "workspace/list");
  await services.restartRelay();
  await offline.arrived;
  const archiveItem = menuItem(await openMenu(sessionItem(page, "archive me")), "Archive");
  await expect(archiveItem).toHaveAccessibleDescription("Not connected");
  await expect(archiveItem).toBeDisabled();
  await page.keyboard.press("Escape");
  offline.release();
  await archive(page, "archive me");
  await showArchived(page, services);

  const reconnect = await hold(page, "workspace/list");
  await services.restartRelay();
  await reconnect.arrived;
  const unarchiveItem = menuItem(await openMenu(sessionItem(page, "archive me")), "Unarchive");
  await expect(unarchiveItem).toHaveAccessibleDescription("Not connected");
  await expect(unarchiveItem).toBeDisabled();
  await page.keyboard.press("Escape");
  const unarchive = main(page).getByRole("button", { name: "Unarchive" });
  await expect(unarchive).toBeDisabled();
  reconnect.release();
  await expect(unarchive).toBeEnabled();
});

test("a failed archive shows its error in the session list", async ({ ox: page, services }) => {
  await newSession(page, "archive me");
  const failed = await hold(page, "session/archive");
  await menuItem(await openMenu(sessionItem(page, "archive me")), "Archive").click();
  await failed.arrived;
  await expect(sessionButton(page, "archive me")).toHaveCount(0);

  // Shown with the archived sessions, the row offers nothing until oxd answers.
  await showArchived(page, services);
  const menu = await openMenu(sessionItem(page, "archive me"));
  for (const label of ["Unarchive", "Delete"]) {
    await expect(menuItem(menu, label)).toBeDisabled();
    await expect(menuItem(menu, label)).toHaveAccessibleDescription("Wait until Ox answers");
  }
  await page.keyboard.press("Escape");

  failed.fail("relay unavailable");
  await expect(sessions(page).getByRole("alert")).toHaveText("relay unavailable");
  await expect(sessionButton(page, "archive me")).toHaveAccessibleDescription("idle");
  await menuItem(await openMenu(sessionItem(page, "archive me")), "Archive").click();
  await expect(sessionButton(page, "archive me")).toHaveAccessibleDescription("archived");
  await expect(sessions(page).getByRole("alert")).toHaveCount(0);
});

test("an archived session shows its transcript and Unarchive in place of the composer", async ({ ox: page }) => {
  await newSession(page, "archive me");
  await archive(page, "archive me");
  await expect(main(page).getByText("This session is archived.")).toBeVisible();
  await expect(main(page).getByRole("button", { name: "Unarchive" })).toBeEnabled();
  await expect(prompt(page)).toHaveCount(0);
  await expect(permissionMode(page)).toHaveCount(0);
  await expect(replies(page)).toHaveText(["You said: archive me"]);
});

test("an archived session is archived on every page", async ({ ox: page, context }) => {
  await newSession(page, "archive me");
  const other = await context.newPage();
  await other.goto(page.url());
  await expect(prompt(other)).toBeVisible();
  await archive(page, "archive me");
  await expect(main(other).getByText("This session is archived.")).toBeVisible();
  await expect(prompt(other)).toHaveCount(0);
});

test("showing archived sessions lasts through hiding the session list", async ({ ox: page, services }) => {
  await newSession(page, "archive me");
  await archive(page, "archive me");
  await showArchived(page, services);
  const archived = sessionButton(page, "archive me");
  await expect(archived).toBeVisible();
  await viewIcon(page, "Sessions").click();
  await expect(archived).toBeHidden();
  await viewIcon(page, "Sessions").click();
  await expect(archived).toBeVisible();
  await expect(archived).toHaveAccessibleDescription("archived");
});

test("opening a menu while another is open shows the new one", async ({ ox: page, services }) => {
  await newSession(page, "archive me");
  await archive(page, "archive me");
  await showArchived(page, services);
  await openMenu(sessionItem(page, "archive me"));
  const menu = await openMenu(workspaceSection(page, services.workspace));
  await expect(menu.getByRole("menuitem")).toHaveText(["Copy path", "Hide archived", /^Remove workspace/]);
  // Choosing from it shows it stayed open past the first menu's close.
  await menuItem(menu, "Hide archived").click();
  await expect(sessionButton(page, "archive me")).toHaveCount(0);
});

test("a menu opened near the bottom edge stays on screen as it grows", async ({ ox: page, services }) => {
  // Newer sessions list above the row, leaving the menu room to open upward.
  await newSession(page, "menu row");
  await newSession(page, "above");
  await newSession(page, "further above");
  await newSession(page, "furthest above");
  const item = sessionItem(page, "menu row");
  const viewport = page.viewportSize();
  const box = await item.boundingBox();
  if (!viewport || !box) throw new Error("no viewport or row box");
  await page.setViewportSize({ width: viewport.width, height: Math.ceil(box.y + box.height) + 4 });
  await item.click({ button: "right", position: { x: 10, y: box.height - 2 } });
  const menu = page.getByRole("menu");
  await expect(menu).toBeInViewport({ ratio: 1 });
  // A reason that appears while the menu is open keeps it on screen.
  const lost = await hold(page, "workspace/list");
  await services.restartRelay();
  await lost.arrived;
  await expect(menuItem(menu, "Archive")).toHaveAccessibleDescription("Not connected");
  await expect(menu).toBeInViewport({ ratio: 1 });
});

test("unarchiving returns the unsent text", async ({ ox: page }) => {
  await newSession(page, "archive me");
  await prompt(page).fill("kept while archived");
  await archive(page, "archive me");
  await expect(prompt(page)).toHaveCount(0);
  await main(page).getByRole("button", { name: "Unarchive" }).click();
  await expect(prompt(page)).toHaveValue("kept while archived");
  await expect(sessionButton(page, "archive me")).not.toHaveAccessibleDescription("archived");
});

test("Unarchive shows the composer before oxd answers", async ({ ox: page }) => {
  await newSession(page, "archive me");
  await archive(page, "archive me");
  const held = await hold(page, "session/unarchive");
  await main(page).getByRole("button", { name: "Unarchive" }).click();
  await held.arrived;
  await expect(prompt(page)).toBeVisible();
  await expect(send(page)).toBeDisabled();
  held.release();
  await prompt(page).fill("after unarchive");
  await expect(send(page)).toBeEnabled();
});

test("an archive missed while disconnected shows after reconnecting", async ({ ox: page, services, context }) => {
  await newSession(page, "archive me");
  await page.route("**/events", (route) => route.abort());
  await services.restartRelay();
  const archiver = await context.newPage();
  await archiver.goto(page.url());
  await archive(archiver, "archive me");
  await expect(main(archiver).getByText("This session is archived.")).toBeVisible();
  await archiver.close();
  await expect(prompt(page)).toBeVisible();
  await page.unroute("**/events");
  await expect(main(page).getByText("This session is archived.")).toBeVisible();
});

test("a reload hides archived sessions, and an archived session's URL opens it", async ({ ox: page, services }) => {
  await newSession(page, "archive me");
  await archive(page, "archive me");
  await showArchived(page, services);
  await expect(sessionButton(page, "archive me")).toBeVisible();
  await page.reload();
  await expect(main(page).getByText("This session is archived.")).toBeVisible();
  await expect(heading(page)).toHaveText("archive me");
  await expect(sessionButton(page, "archive me")).toHaveCount(0);
});

// transfer is a DataTransfer in the page carrying a file named name, of type,
// holding the bytes of base64, as a paste or drop carries it.
const transfer = (page: Page, name: string, type: string, base64: string) =>
  page.evaluateHandle(
    ([name, type, base64]) => {
      const data = new DataTransfer();
      data.items.add(new File([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], name, { type }));
      return data;
    },
    [name, type, base64],
  );

// attachment is the image shown in a sent prompt's bubble.
const attachment = (page: Page) => prompts(page).getByRole("img", { name: "Attachment" });

// loaded is how wide an image loaded, 0 until it has.
const loaded = (image: ReturnType<typeof attachment>) => image.evaluate((img: HTMLImageElement) => img.naturalWidth);

test("an image picked through Attach Image shows as a thumbnail", async ({ ox: page }) => {
  await newDraft(page);
  await attachPixel(page);
  await expect(thumbnail(page)).toBeVisible();
});

test("a pasted image shows as a thumbnail", async ({ ox: page }) => {
  await newDraft(page);
  const data = await transfer(page, "pasted.png", "image/png", pixel.toString("base64"));
  await prompt(page).evaluate(
    (field, clipboardData) => field.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true })),
    data,
  );
  await expect(thumbnail(page, "pasted.png")).toBeVisible();
});

test("an image dropped on the transcript shows as a thumbnail", async ({ ox: page }) => {
  await newSession(page, "drop here");
  const data = await transfer(page, "dropped.png", "image/png", pixel.toString("base64"));
  await transcript(page).dispatchEvent("dragover", { dataTransfer: data });
  await transcript(page).dispatchEvent("drop", { dataTransfer: data });
  await expect(thumbnail(page, "dropped.png")).toBeVisible();
});

test("an image dropped on an archived session's transcript is not attached", async ({ ox: page }) => {
  await newSession(page, "archive me");
  await archive(page, "archive me");
  const data = await transfer(page, "dropped.png", "image/png", pixel.toString("base64"));
  await transcript(page).dispatchEvent("dragover", { dataTransfer: data });
  await transcript(page).dispatchEvent("drop", { dataTransfer: data });
  await main(page).getByRole("button", { name: "Unarchive" }).click();
  await expect(prompt(page)).toBeVisible();
  await expect(thumbnail(page, "dropped.png")).toHaveCount(0);
});

test("Remove Image removes the attached image", async ({ ox: page }) => {
  await newDraft(page);
  await attachPixel(page);
  await main(page).getByRole("button", { name: "Remove Image" }).click();
  await expect(thumbnail(page)).toHaveCount(0);
});

test("a file that is not an image is refused with an error", async ({ ox: page }) => {
  await newDraft(page);
  await pickFiles(page, [{ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("notes") }]);
  await expect(main(page).getByRole("alert")).toHaveText("Attach PNG, JPEG, GIF, or WebP images.");
  await expect(thumbnail(page, "notes.txt")).toHaveCount(0);
});

test("images over 10 MiB in total are refused with an error", async ({ ox: page }) => {
  await newDraft(page);
  const half = Buffer.alloc(5 << 20);
  await pickFiles(page, [
    { name: "a.png", mimeType: "image/png", buffer: half },
    { name: "b.png", mimeType: "image/png", buffer: Buffer.alloc((5 << 20) + 1) },
  ]);
  await expect(main(page).getByRole("alert")).toHaveText("Images can total at most 10 MiB.");
  await expect(thumbnail(page, "a.png")).toHaveCount(0);
});

test("a prompt of an image alone sends, and its bubble shows only the image", async ({ ox: page }) => {
  await newDraft(page);
  await attachPixel(page);
  await prompt(page).press("Enter");
  await expect(replies(page)).toHaveText(["You said:  [images: 1]"]);
  await expect(prompts(page)).toHaveText([""]);
  await expect(attachment(page)).toBeVisible();
});

test("a sent image shows in its prompt on every page and after a reload", async ({ ox: page, context }) => {
  await newSession(page, "first");
  await attachPixel(page);
  await prompt(page).fill("look");
  await prompt(page).press("Enter");
  await expect(replies(page).last()).toHaveText("You said: look [images: 1]");
  await expect.poll(() => loaded(attachment(page))).toBe(1);

  const other = await context.newPage();
  await other.goto(page.url());
  await expect(prompts(other)).toHaveText(["first", "look"]);
  await expect.poll(() => loaded(attachment(other))).toBe(1);

  await page.reload();
  await expect(prompts(page)).toHaveText(["first", "look"]);
  await expect.poll(() => loaded(attachment(page))).toBe(1);
});

test("an image a tool call returns shows beneath the collapsed call, before and after a reload", async ({
  ox: page,
}) => {
  const image = transcript(page).getByRole("img", { name: "Tool result" });
  await newSession(page, "read image");
  await expect(toolCall(page, "Read")).toBeVisible();
  await expect(toolCall(page, "Read").getByText('"file_path": "red.png"')).toBeHidden();
  await expect.poll(() => loaded(image)).toBe(8);

  await page.reload();
  await expect(replies(page).last()).toHaveText("You said: read image");
  await expect(toolCall(page, "Read").getByText('"file_path": "red.png"')).toBeHidden();
  await expect.poll(() => loaded(image)).toBe(8);
});

// shownImage is the image an image tab shows, by its alt text.
const shownImage = (page: Page, name: string) =>
  page.getByRole("region", { name: "Image" }).getByRole("img", { name, exact: true });

test("clicking an image a tool call returns opens it in a tab of its own, and again shows that tab", async ({
  ox: page,
}) => {
  await newSession(page, "read image");
  const image = transcript(page).getByRole("button", { name: "Open image" });
  await image.click();
  const tab = page.getByRole("tab", { name: "red.png", exact: true });
  await expect(tab).toHaveAttribute("aria-selected", "true");
  await expect.poll(() => loaded(shownImage(page, "red.png"))).toBe(8);

  await heading(page).click();
  await image.click();
  await expect(tab).toHaveCount(1);
  await expect(tab).toHaveAttribute("aria-selected", "true");
});

test("clicking an image attached to a prompt opens it in a tab of its own", async ({ ox: page }) => {
  await newSession(page, "first");
  await attachPixel(page);
  await prompt(page).fill("look");
  await prompt(page).press("Enter");
  await expect(replies(page).last()).toHaveText("You said: look [images: 1]");
  await prompts(page).getByRole("button", { name: "Open image" }).click();
  await expect(page.getByRole("tab", { name: "Attachment", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect.poll(() => loaded(shownImage(page, "Attachment"))).toBe(1);
});

test("a send clears the composer's images", async ({ ox: page }) => {
  await newSession(page, "first");
  await attachPixel(page);
  await prompt(page).fill("look");
  await prompt(page).press("Enter");
  await expect(replies(page).last()).toHaveText("You said: look [images: 1]");
  await expect(thumbnail(page)).toHaveCount(0);
});
