import type { Page } from "@playwright/test";
import { advance, claudeScript } from "./claude.ts";
import { expect, type Ox, test } from "./oxd.ts";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const message = (page: Page) => page.getByRole("textbox", { name: "Message" });
const phone = () => test.info().project.name !== "desktop";
// The desktop returns focus to the composer when an approval resolves; the phone leaves it to the user.
const expectComposerFocus = async (page: Page) => {
  if (phone()) await expect(message(page)).not.toBeFocused();
  else await expect(message(page)).toBeFocused();
};
const sent = (page: Page, method = "session/approve") =>
  page.waitForRequest(
    (r) => r.method() === "POST" && new URL(r.url()).pathname === "/rpc" && r.postDataJSON().method === method,
  );
const front = async (oxd: Ox) => (await oxd.rpc("session/get", { session_id: "a" })).approvals[0].request_id;
const command = "echo first\necho second with distinct argument";
const permission = { tool: "mcp__ox__shell", input: { command, description: "Inspect command", background: true } };
const questions = [
  {
    header: "Database",
    question: "Which database?",
    options: [
      { label: "SQLite", description: "Embedded", preview: "SELECT 1;" },
      { label: "Postgres", description: "Server" },
    ],
  },
  {
    header: "Extras",
    question: "Which extras?",
    multiSelect: true,
    options: [{ label: "Cache" }, { label: "Search" }, { label: "Queue" }],
  },
];
const question = { tool: "AskUserQuestion", input: { questions } };
const workspaces = [
  {
    name: "atlas",
    ago: 60,
    sessions: [{ id: "a", label: "Field notes", state: "requires_action", ago: 1, permission_mode: "manual" }],
  },
];
const scene = (approval: { tool: string; input: unknown }) => ({ workspaces, approvals: { a: approval } });

const nativeScene = { workspaces, session_overrides: { a: { state: "parked" } } };
const start = (oxd: Ox) => oxd.rpc("session/send", { session_id: "a", text: "Check the field notes." });
const ask = (id: string, { tool, input }: { tool: string; input: unknown }) =>
  `ask(${JSON.stringify(id)}, ${JSON.stringify(tool)}, json.loads(${JSON.stringify(JSON.stringify(input))}))`;
const read = (id: string, path: string) => ask(id, { tool: "Read", input: { path } });
const cancel = (id: string) => `emit({"type":"control_cancel_request", "request_id":${JSON.stringify(id)}})`;
const scripted = (...steps: string[]) =>
  test.extend({
    claude: async ({ scene: _scene }, use, info) =>
      use(
        claudeScript(
          info,
          `
def ask(id, tool, args):
    block = {"type": "tool_use", "id": id, "name": tool, "input": args}
    emit({"type": "assistant", "message": {"content": [block]}})
    emit({"type": "control_request", "request_id": id, "request": {"subtype": "can_use_tool", "tool_name": tool, "input": args, "tool_use_id": id}})

take()
${steps.join("\nstep()\n")}
`,
        ),
      ),
  });
const nonShell = { path: "notes", edits: [{ before: "a", after: "b" }] };
const longCommand = { command: "echo long argument\n".repeat(100), description: "Print a long argument" };
test.describe("permission", () => {
  test.use({
    colorScheme: "dark",
    scene: {
      ...nativeScene,
      histories: {
        a: [{ type: "prompt", text: "Earlier turn" }, { type: "done" }, { type: "context", tokens: 420, window: 1000 }],
      },
    },
  });
  scripted(
    ask("first", permission),
    read("second", "second"),
    cancel("first"),
    cancel("second"),
  )("remote cancellations leave digits in Model search, not in the next permission", async ({ page, oxd }, info) => {
    await start(oxd);
    await page.goto("/#a");
    await expect(page.getByRole("form", { name: "Permission request" })).toBeFocused();
    const approvals: unknown[] = [];
    page.on("request", (r) => {
      if (
        r.method() === "POST" &&
        new URL(r.url()).pathname === "/rpc" &&
        r.postDataJSON().method === "session/approve"
      )
        approvals.push(r.postDataJSON().params);
    });
    await advance(info);
    await expect(page.getByText("1 of 2", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: /^Model:/ }).click();
    const search = page.getByRole("combobox", { name: "Search models" });
    await search.fill("5.");
    await advance(info);
    await expect(page.getByText("Allow Read?", { exact: true })).toBeAttached();
    await page.keyboard.type("1");
    await expect(search).toBeFocused();
    await expect(search).toHaveValue("5.1");
    expect(approvals).toEqual([]);
    await advance(info);
    await expect(page.getByLabel("Message", { exact: true })).toBeAttached();
    await expect(search).toBeFocused();
  });

  scripted(
    ask("first", permission),
    ask("second", { tool: "edit", input: nonShell }),
    read("third", "file"),
    ask("fourth", { tool: "AskUserQuestion", input: { questions: [] } }),
    ask("fifth", { tool: "mcp__ox__shell", input: longCommand }),
  )(
    "allows exact input, denies by button and Return, and never allows malformed questions",
    async ({ page, oxd }, info) => {
      await start(oxd);
      await page.goto("/#a");
      const form = page.getByRole("form", { name: "Permission request" });
      const reply = form.getByRole("textbox", { name: "Reply" });
      const row = page.getByRole("article", { name: "Shell: Inspect command" });
      const prompts: unknown[] = [];
      page.on("request", (r) => {
        if (r.method() === "POST" && new URL(r.url()).pathname === "/rpc" && r.postDataJSON().method === "session/send")
          prompts.push(r.postDataJSON().params);
      });
      await expect(form.getByRole("heading", { name: "Run a command?" })).toBeVisible();
      await expect(form.getByText("Inspect command", { exact: true })).toBeVisible();
      await expect(form.getByText(command, { exact: true })).toBeVisible();
      await expect(form.getByText("Background:", { exact: true })).toBeVisible();
      await expect(form.getByText("Yes", { exact: true })).toBeVisible();
      await expect(row.getByRole("img", { name: "waiting" })).toBeVisible();
      await expect(message(page)).toHaveCount(0);
      await expect(form).toBeFocused();
      let id = await front(oxd);
      let rpc = sent(page);
      await page.keyboard.press("1");
      expect((await rpc).postDataJSON().params).toEqual({
        session_id: "a",
        request_id: id,
        response: { behavior: "allow", updatedInput: permission.input },
      });
      await expect(form).toHaveCount(0);
      await expect(row.getByRole("img", { name: "running" })).toBeVisible();
      await expectComposerFocus(page);
      await message(page).fill("prompt stays");
      await advance(info);
      await expect(form.getByRole("heading", { name: "Allow Edit?" })).toBeVisible();
      await expect(form.getByText("Path:", { exact: true })).toBeVisible();
      await expect(form.getByText("notes", { exact: true })).toBeVisible();
      await expect(form.getByText("Edits:", { exact: true })).toBeVisible();
      await expect(form.getByText("Before:", { exact: true })).toBeVisible();
      await expect(form.getByText("a", { exact: true })).toBeVisible();
      await expect(form.getByText("After:", { exact: true })).toBeVisible();
      await expect(form.getByText("b", { exact: true })).toBeVisible();
      id = await front(oxd);
      rpc = sent(page);
      await button(page, "Deny").click();
      expect((await rpc).postDataJSON().params).toEqual({
        session_id: "a",
        request_id: id,
        response: { behavior: "deny", message: "Denied by user" },
      });
      await expect(form).toHaveCount(0);
      await advance(info);
      await expect(message(page)).toHaveCount(0);
      await reply.press("1");
      await expect(reply).toHaveValue("1");
      await expect(button(page, "Allow")).toBeDisabled();
      await reply.fill("use another file");
      id = await front(oxd);
      rpc = sent(page);
      await reply.press("Enter");
      expect((await rpc).postDataJSON().params).toEqual({
        session_id: "a",
        request_id: id,
        response: { behavior: "deny", message: "use another file" },
      });
      await expect(form).toHaveCount(0);
      await expect(message(page)).toHaveValue("prompt stays");
      await expectComposerFocus(page);
      await advance(info);
      await expect(form.getByRole("heading", { name: "Unsupported approval request" })).toBeVisible();
      await expect(button(page, "Allow")).toHaveCount(0);
      id = await front(oxd);
      rpc = sent(page);
      await button(page, "Deny").click();
      expect((await rpc).postDataJSON().params).toMatchObject({ request_id: id, response: { behavior: "deny" } });
      await expect(form).toHaveCount(0);
      await advance(info);
      await expect(form).toBeVisible();
      await expect(form.getByRole("heading", { name: "Run a command?" })).toBeInViewport();
      await expect(form.getByText("Print a long argument", { exact: true })).toBeInViewport();
      await expect(button(page, "Deny")).toBeInViewport();
      await expect(button(page, "Allow")).toBeInViewport();
      await expect(reply).toBeInViewport();
      await expect(form).toBeFocused();
      await page.screenshot({ path: info.outputPath("long-command.png") });
      id = await front(oxd);
      rpc = sent(page);
      await page.keyboard.press("2");
      expect((await rpc).postDataJSON().params).toMatchObject({ request_id: id, response: { behavior: "deny" } });
      await expect(form).toHaveCount(0);
      expect(prompts).toEqual([]);
    },
  );

  scripted(
    ask("first", permission),
    read("second", "second"),
    read("third", "third"),
    cancel("third"),
    cancel("second"),
  )("keeps the front response on nonfront cancellation, refresh, and a refused answer", async ({ page, oxd }, info) => {
    await start(oxd);
    await page.goto("/#a");
    const form = page.getByRole("form", { name: "Permission request" });
    const reply = form.getByRole("textbox", { name: "Reply" });
    await expect(form).toBeFocused();
    await advance(info);
    await expect(form.getByText("1 of 2")).toBeVisible();
    await expect(page.getByRole("button", { name: "Context and usage" }).getByText("42%")).toBeVisible();
    await page.screenshot({ path: info.outputPath("permission.png") });
    await reply.fill("keep this reply");
    await expect(button(page, "Allow")).toBeDisabled();
    await page.screenshot({ path: info.outputPath("permission-reply.png") });
    await advance(info);
    await expect(form.getByText("1 of 3")).toBeVisible();
    await advance(info);
    await expect(form.getByText("1 of 2")).toBeVisible();
    await expect(form.getByRole("heading", { name: "Run a command?" })).toBeVisible();
    await expect(reply).toHaveValue("keep this reply");
    const first = await front(oxd);
    const refreshed = sent(page, "session/get");
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await refreshed;
    await expect(button(page, "Deny")).toBeEnabled();
    await expect(reply).toHaveValue("keep this reply");
    const gate = Promise.withResolvers<void>();
    const requests: unknown[] = [];
    await page.route("**/rpc?*", async (route) => {
      if (route.request().postDataJSON().method !== "session/approve") return route.continue();
      requests.push(route.request().postDataJSON().params);
      if (requests.length === 1) {
        await gate.promise;
        await route.fulfill({ status: 400, body: "approval refused" });
      } else await route.continue();
    });
    const rpc = sent(page);
    await button(page, "Deny").click();
    await rpc;
    await expect(button(page, "Deny")).toBeDisabled();
    await expect(button(page, "Allow")).toBeDisabled();
    await expect(reply).toBeDisabled();
    await expect(message(page)).toHaveCount(0);
    gate.resolve();
    const dialog = page.getByRole("alertdialog");
    // The same failure alert used by other RPCs holds the error.
    await expect(page.getByText("approval refused", { exact: true })).toBeVisible();
    await expect(reply).toHaveValue("keep this reply");
    await button(page, "OK").click();
    await expect(dialog).toHaveCount(0);
    await button(page, "Deny").click();
    await expect(form.getByRole("heading", { name: "Allow Read?" })).toBeVisible();
    await expect(reply).toHaveValue("");
    await expect(form.getByText("1 of 2")).toHaveCount(0);
    expect(requests).toEqual(
      Array.from({ length: 2 }, () => ({
        session_id: "a",
        request_id: first,
        response: { behavior: "deny", message: "keep this reply" },
      })),
    );
    await page.reload();
    await expect(form.getByRole("heading", { name: "Allow Read?" })).toBeVisible();
    await advance(info);
    await expect(form).toHaveCount(0);
  });
});

test.describe("question", () => {
  const input = {
    questions: [
      ...questions,
      {
        header: "Name",
        question: "What should it be called?",
        options: [{ label: "Field notes" }, { label: "Notebook" }],
      },
    ],
  };
  test.use({
    colorScheme: "dark",
    scene: {
      ...scene({ tool: question.tool, input }),
      histories: {
        a: [
          { type: "prompt", text: "Set up the database for field notes." },
          { type: "text", text: "Before I set up storage, I need three choices." },
          { type: "usage", windows: [{ interval_seconds: 18000, used_percent: 21, resets_in_minutes: 180 }] },
          { type: "context", tokens: 420, window: 1000 },
        ],
      },
    },
  });
  test("navigates questions, chooses Other and multiple options, and declines", async ({ page, oxd }, info) => {
    await page.goto("/#a");
    const form = page.getByRole("form", { name: "Question form" });
    const other = form.getByRole("textbox", { name: "Other answer" });
    const option = (name: string, multi = false) => form.getByRole(multi ? "checkbox" : "radio", { name, exact: true });
    await expect(form.getByText("Database", { exact: true })).toBeVisible();
    await expect(form.getByText("Which database?", { exact: true })).toBeVisible();
    await expect(form.getByText("Embedded")).toBeVisible();
    await expect(form.getByText("SELECT 1;")).toBeVisible();
    await expect(option("SQLite")).toHaveAccessibleDescription("Embedded SELECT 1;");
    await expect(option("Postgres")).toHaveAccessibleDescription("Server");
    await expect(form.getByText("1 of 3")).toBeVisible();
    await expect(form.getByRole("button", { name: "Back", exact: true })).toBeDisabled();
    await expect(button(page, "Next")).toBeDisabled();
    await expect(form).toBeFocused();
    await expect(page.getByRole("button", { name: "Context and usage" })).toHaveText("42%");
    await option("SQLite").focus();
    await expect(option("SQLite")).toBeFocused();
    await option("SQLite").press("Space");
    await expect(option("SQLite")).toBeChecked();
    await form.focus();
    await page.screenshot({ path: info.outputPath("question-single.png") });
    await page.keyboard.press("2");
    await expect(form.getByText("2 of 3")).toBeVisible();
    await expect(
      form.getByText("Database", { exact: true }).getByRole("img", { name: "Answered", exact: true }),
    ).toBeVisible();
    await expect(
      form.getByText("Name", { exact: true }).getByRole("img", { name: "Unanswered", exact: true }),
    ).toBeVisible();
    await form.getByRole("button", { name: "Back", exact: true }).click();
    await expect(option("Postgres")).toBeChecked();
    await page.keyboard.press("3");
    await expect(other).toBeFocused();
    await page.keyboard.type("2 custom database");
    await expect(other).toHaveValue("2 custom database");
    await expect(option("Other")).toBeChecked();
    await expect(option("Postgres")).not.toBeChecked();
    await other.press("Enter");
    await expect(form.getByRole("heading", { name: "Extras" })).toBeVisible();
    await expect(form.getByText("choose any")).toHaveCount(0);
    await expect(form).toBeFocused();
    await page.keyboard.press("2");
    await page.keyboard.press("1");
    await expect(option("Search", true)).toBeChecked();
    await expect(option("Cache", true)).toBeChecked();
    await form.focus();
    await page.screenshot({ path: info.outputPath("question.png") });
    if (info.project.name === "phone") {
      await option("Other", true).tap();
      await expect(option("Other", true)).toBeChecked();
      await expect(other).not.toBeFocused();
      await option("Other", true).tap();
      await expect(option("Other", true)).not.toBeChecked();
      await other.tap();
      await expect(other).toBeFocused();
      await page.setViewportSize({ width: 402, height: 420 });
    }
    await other.fill("Metrics");
    await expect(option("Other", true)).toBeChecked();
    await expect(other).toBeInViewport();
    await expect(button(page, "Next")).toBeInViewport();
    await option("Queue", true).check();
    await option("Queue", true).uncheck();
    await button(page, "Next").click();
    await expect(form.getByText("3 of 3")).toBeVisible();
    await option("Notebook").check();
    await form.getByRole("button", { name: "Back", exact: true }).press("Enter");
    await expect(form.getByText("2 of 3")).toBeVisible();
    await page.keyboard.down("Enter");
    await expect(option("Notebook")).toBeChecked();
    await page.keyboard.down("Enter");
    await page.keyboard.up("Enter");
    await expect(form).toBeFocused();
    await button(page, "Decline").focus();
    await page.keyboard.press("1");
    await expect(option("Field notes")).toBeFocused();
    await expect(option("Field notes")).toBeChecked();
    await expect(button(page, "Submit")).toBeEnabled();
    const first = await front(oxd);
    const rpc = sent(page);
    await page.keyboard.press("Enter");
    expect((await rpc).postDataJSON().params).toEqual({
      session_id: "a",
      request_id: first,
      response: {
        behavior: "allow",
        updatedInput: {
          ...input,
          answers: {
            "Which database?": "2 custom database",
            "Which extras?": "Cache, Search, Metrics",
            "What should it be called?": "Field notes",
          },
        },
      },
    });
    await expect(form).toHaveCount(0);
    await expect.poll(async () => (await oxd.rpc("session/get", { session_id: "a" })).state).toBe("idle");
    await oxd.rpc("session/send", {
      session_id: "a",
      text: `approve ${question.tool} ${JSON.stringify(question.input)}`,
    });
    await expect(form.getByText("1 of 2")).toBeVisible();
    const second = await front(oxd);
    const decline = sent(page);
    await button(page, "Decline").press("Enter");
    expect((await decline).postDataJSON().params).toEqual({
      session_id: "a",
      request_id: second,
      response: { behavior: "deny", message: "User declined to answer" },
    });
    await expect(form).toHaveCount(0);
  });
});

const long = "Which approach should the rendering use for very long option text? ".repeat(4).trim();
const longQuestion = {
  tool: "AskUserQuestion",
  input: {
    questions: [
      {
        header: "Long",
        question: long,
        options: Array.from({ length: 8 }, (_, i) => ({
          label: `Option ${i + 1}`,
          description: "A deliberately long description that wraps across several lines. ".repeat(4),
        })),
      },
    ],
  },
};

test.describe("long question", () => {
  test.use({ scene: scene(longQuestion) });
  test("keeps the question and its buttons in view while the options scroll", async ({ page }) => {
    await page.goto("/#a");
    const form = page.getByRole("form", { name: "Question form" });
    await expect(form.getByText(long, { exact: true })).toBeInViewport();
    await expect(button(page, "Decline")).toBeInViewport();
    await expect(button(page, "Submit")).toBeInViewport();
    await expect(form.getByText("Option 8", { exact: true })).not.toBeInViewport();
    await expect(form.getByRole("button", { name: "Back", exact: true })).toHaveCount(0);
    await expect(form.getByText("1 of 1")).toHaveCount(0);
    await form.getByRole("radio", { name: "Option 8", exact: true }).check();
    await expect(form.getByText(long, { exact: true })).toBeInViewport();
    await expect(button(page, "Submit")).toBeInViewport();
    await expect(button(page, "Submit")).toBeEnabled();
  });
});

test.describe("following", () => {
  const paragraphs = (label: string) => Array.from({ length: 80 }, (_, i) => `${label} ${i + 1}.`).join("\n\n");
  test.use({ scene: { ...nativeScene, histories: { a: [] } } });
  const lines = (label: string) =>
    `emit({"type": "stream_event", "event": {"type":"content_block_delta", "delta":{"type":"text_delta", "text":${JSON.stringify(`\n\n${paragraphs(label)}`)}}}})`;
  scripted(
    `${lines("Field note")}\n${ask("first", permission)}`,
    read("second", "next"),
    ask("third", question),
    lines("Final note"),
  )("only local answers resume following, not remote answers or question navigation", async ({ page, oxd }, info) => {
    await start(oxd);
    await page.goto("/#a");
    const transcript = page.getByRole("region", { name: "Transcript" });
    const line = (name: string) => transcript.getByText(name, { exact: true });
    const jump = button(page, "Scroll to Bottom");
    const scrollBack = async () => {
      if (info.project.name === "desktop") {
        await transcript.hover();
        await page.mouse.wheel(0, -10000);
      } else {
        await transcript.focus();
        await page.keyboard.press("Home");
      }
      await expect(line("Field note 1.")).toBeInViewport();
      await expect(jump).toBeInViewport();
    };
    await expect(line("Field note 80.")).toBeInViewport();
    await scrollBack();
    await advance(info);
    await oxd.rpc("session/approve", {
      session_id: "a",
      request_id: await front(oxd),
      response: { behavior: "allow", updatedInput: permission.input },
    });
    await expect(page.getByRole("heading", { name: "Allow Read?" })).toBeVisible();
    await expect(jump).toBeInViewport();
    await button(page, "Allow").click();
    await expect(jump).toHaveCount(0);
    await expect(line("Field note 80.")).toBeInViewport();
    await scrollBack();
    await advance(info);
    const form = page.getByRole("form", { name: "Question form" });
    await form.getByRole("radio", { name: "SQLite" }).check();
    await button(page, "Next").click();
    await expect(jump).toBeInViewport();
    await form.getByRole("button", { name: "Back", exact: true }).click();
    await expect(jump).toBeInViewport();
    await button(page, "Next").click();
    await form.getByRole("checkbox", { name: "Search" }).check();
    await button(page, "Submit").click();
    await expect(form).toHaveCount(0);
    await expect(jump).toHaveCount(0);
    await expect(line("Field note 80.")).toBeInViewport();
    await advance(info);
    await expect(line("Final note 80.")).toBeInViewport();
  });
});
