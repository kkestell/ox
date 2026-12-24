import { copyFile, mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { type Browser, chromium, type Locator, type Page } from "playwright";
import { startServer, urdSocket } from "../src/server";
import page from "../src/web/index.html";

const fixtures = resolve(import.meta.dir, "../../crates/urd/tests/fixtures");

/** When the page thinks it is. */
const now = new Date("2026-01-01T12:00:00Z");

type Capture = (name: string, ready: Locator) => Promise<void>;

/** Feed the scripted Pi a transcript with a gate before its last chunk. */
async function prepareTranscript(directory: string) {
  const delta = (type: string, delta: string) => ({
    type: "message_update",
    assistantMessageEvent: { type, contentIndex: 0, delta },
  });
  const thinking =
    "Check which targets the project requires before suggesting a command.";
  const toolCallId = "makefile";
  const hour = 60 * 60;
  const limit = (hours: number, used: number, left: number) => ({
    seconds: hours * hour,
    used,
    resets: now.getTime() + left * hour * 1000,
  });
  const usage = {
    models: "test/",
    limits: [limit(5, 22, 1.75), limit(168, 64, 80), limit(720, 48, 700)],
  };
  const events = [
    {
      type: "extension_ui_request",
      id: "usage",
      method: "setStatus",
      statusKey: "ur:usage",
      statusText: JSON.stringify(usage),
    },
    delta("thinking_delta", thinking),
    {
      type: "message_end",
      message: {
        role: "assistant",
        stopReason: "toolUse",
        content: [
          { type: "thinking", thinking },
          {
            type: "toolCall",
            id: toolCallId,
            name: "read",
            arguments: { path: "Makefile" },
          },
        ],
      },
    },
    { type: "tool_execution_start", toolCallId },
    {
      type: "tool_execution_end",
      toolCallId,
      result: { content: [{ type: "text", text: "Targets: lint, test" }] },
      isError: false,
      durationMs: 1,
    },
    delta(
      "text_delta",
      "### Build checks\n\nRun the two checks from the workspace root.\n\n```sh\nmake lint\nmake test\n```\n\n",
    ),
  ];
  const last = delta(
    "text_delta",
    "[Ur's project rules](https://example.com/project-rules) call for both checks.",
  );
  const lines = (records: object[]) =>
    records.map((record) => `${JSON.stringify(record)}\n`).join("");
  await Bun.write(join(directory, "events"), lines(events));
  await Bun.write(join(directory, "answer"), lines([last]));
}

/**
 * Have the scripted Claude in `directory` call `name` through the tool server
 * an agent uses, as the call `id`.
 */
async function callTool(
  directory: string,
  name: string,
  input: object,
  id = `call_${name}`,
) {
  const config = (await Bun.file(join(directory, "tools")).json()) as {
    mcpServers: { ur: { command: string; args: string[] } };
  };
  const { command, args } = config.mcpServers.ur;
  const request = {
    id: 1,
    method: "tools/call",
    params: {
      name,
      arguments: input,
      _meta: { "claudecode/toolUseId": id },
    },
  };
  const tool = Bun.spawn([command, ...args], {
    stdin: new Blob([`${JSON.stringify(request)}\n`]),
    stdout: "inherit",
    stderr: "inherit",
    timeout: 10_000,
  });
  if ((await tool.exited) !== 0) throw new Error(`Couldn't invoke ${name}`);
}

/** Drive the real page; wait for rendered states rather than elapsed time. */
async function captureStates(tab: Page, root: string, capture: Capture) {
  const button = (name: string) =>
    tab.getByRole("button", { name, exact: true });
  const heading = (name: string) =>
    tab.getByRole("heading", { name, exact: true });
  const menuItem = (name: string) =>
    tab.getByRole("menuitem", { name, exact: true });
  const sidebar = tab.getByRole("complementary", { name: "Sidebar" });
  const add = sidebar.getByRole("button", { name: "Add Workspace" });
  const prompt = tab.getByRole("textbox", { name: "Prompt" });
  const ready = tab.getByPlaceholder("Ask anything", { exact: true });
  const transcript = tab.getByRole("region", { name: "Transcript" });
  const addPath = async (path: string) => {
    await tab.getByRole("textbox", { name: "Absolute path" }).fill(path);
    await button("Add").click();
  };
  const model = tab.getByRole("button", { name: /^Model:/ });
  const picker = tab.getByRole("dialog", { name: "Model" });
  const pick = async (agent: string, name: string) => {
    await model.click();
    await picker
      .getByRole("group", { name: agent })
      .getByRole("option", { name })
      .click();
  };
  const draft = async (folder: string, text: string, agent = "Pi") => {
    const directory = join(root, folder);
    await mkdir(directory);
    await add.click();
    await addPath(directory);
    // Not the draft shown before it.
    await button("Workspace").filter({ hasText: folder }).waitFor();
    if (agent !== "Pi") {
      await pick(agent, "Fixture");
      await model.click();
    }
    await prompt.fill(text);
    return directory;
  };
  const send = async (text: string, action = "Send") => {
    await prompt.fill(text);
    await button(action).click();
  };

  await capture("02-empty-workspaces", heading("Add a Workspace"));
  await add.click();
  await capture(
    "03-add-workspace",
    tab.getByRole("dialog", { name: "Add Workspace" }),
  );
  await addPath(join(root, "missing"));
  await capture("04-workspace-error", tab.getByRole("alertdialog"));
  await button("OK").click();

  const title = "inspect the build configuration";
  const workspace = await draft("switchyard", title);
  await prepareTranscript(workspace);
  await pick("Pi", "Reflect");
  await picker.getByRole("slider", { name: "Effort" }).press("End");
  await model.filter({ hasText: "High" }).click();
  const chart = await tab.screenshot();
  await tab.getByLabel("Images", { exact: true }).setInputFiles([
    { name: "before.png", mimeType: "image/png", buffer: chart },
    { name: "after.png", mimeType: "image/png", buffer: chart },
  ]);
  await button("Remove after.png").waitFor();
  await capture("05-draft", heading(title));
  await button("Send").click();
  await transcript
    .getByRole("img", { name: "Attached to the prompt" })
    .nth(1)
    .waitFor();
  await capture(
    "06-streaming",
    transcript.getByRole("heading", { name: "Build checks" }),
  );
  await button("Thinking").click();
  await transcript.getByRole("button", { name: "Read Makefile" }).click();
  await capture(
    "07-transcript-details",
    transcript.getByText("Targets: lint, test"),
  );
  await Bun.write(join(workspace, "finish"), "");
  await transcript.getByRole("link", { name: "Ur's project rules" }).waitFor();
  await capture("08-ready", ready);

  await send("wait for review");
  await transcript
    .getByText("wait for review", { exact: true })
    .nth(1)
    .waitFor();
  await send("Focus on startup failures.", "Steer");
  await capture(
    "09-pending-steer",
    tab
      .getByRole("region", { name: "Steers waiting" })
      .getByText("Focus on startup failures."),
  );
  await pick("Pi", "Fixture");
  await model.click();
  await capture(
    "10-settings-pending",
    model.getByRole("img", { name: "Settings pending" }),
  );
  await button("Stop").click();
  await transcript.getByText("Interrupted", { exact: true }).waitFor();
  await capture("11-interrupted", ready);

  await button("Session").click();
  await capture("12-session-menu", menuItem("Archive"));
  await menuItem("Close Session").click();
  await capture(
    "13-closed",
    sidebar
      .getByRole("button", { name: title })
      .getByRole("img", { name: "Closed" }),
  );
  await button("Session").click();
  await menuItem("Archive").click();
  await button("Archived").click();
  await capture(
    "14-archived",
    tab.getByPlaceholder("This session is archived."),
  );

  const delayed = await draft("delayed", "Check startup");
  await button("Send").click();
  await capture("15-starting-session", tab.getByText("Starting…"));
  await Bun.write(join(delayed, "start"), "");
  await transcript.getByText("Check startup", { exact: true }).nth(1).waitFor();
  await ready.waitFor();
  await draft("startup", "Check startup errors");
  await button("Send").click();
  await capture("16-agent-failure", tab.getByRole("alertdialog"));
  await button("OK").click();
  const fail = join(root, "data/pi/fail");
  await Bun.write(fail, "Not logged in\n");
  await draft("unlisted", "Check the model list");
  await capture("17-models-error", button("Retry"));
  await rm(fail);

  await button("Settings").click();
  const settings = tab.getByRole("dialog", { name: "Settings" });
  const allow = (name: string) => settings.getByRole("switch", { name });
  const effort = (name: string) => settings.getByRole("checkbox", { name });
  await allow("Fixture test/fixture").check();
  await allow("Reflect test/reflect").check();
  await effort("Minimal").uncheck();
  await settings.getByRole("button", { name: "Close" }).click();
  await settings.waitFor({ state: "detached" });

  const family = await draft("checks", "Review the test plan", "Claude Code");
  await button("Send").click();
  await transcript.getByText("ok", { exact: true }).waitFor();
  await ready.waitFor();
  await send("wait");
  await tab.getByPlaceholder("Steer this turn").waitFor();
  await callTool(family, "create_session", {
    name: "test-review",
    message: "Check that the build runs the test suite.",
    harness: "pi",
    settings: { model: "test/fixture" },
  });
  await capture(
    "18-child-report",
    transcript.getByRole("region", { name: "Message from test-review" }),
  );
  await ready.waitFor();
  await send("wait");
  await tab.getByPlaceholder("Steer this turn").waitFor();
  const checkout = join(root, "checks-plan");
  await mkdir(checkout);
  await callTool(family, "set_directory", { directory: checkout });
  await tab.getByText("in checks-plan", { exact: true }).waitFor();
  const command = "sleep 1000 # until stopped";
  await callTool(family, "shell", {
    command,
    description: "Serve the test report",
    background: true,
  });
  const processes = tab.getByRole("button", { name: /^Processes\b/ });
  await processes.click();
  await button("Serve the test report").click();
  await capture("19-processes", tab.getByText(command, { exact: true }));
  await processes.click();
  await button("Stop").click();
  await ready.waitFor();
  await button("Approvals: YOLO").click();
  await tab.getByRole("menuitemradio", { name: "Manual", exact: true }).click();
  const input = {
    path: "docs/test-plan.md",
    content: "# Test plan\n\n1. Run `make lint`.\n2. Run `make test`.\n",
  };
  const name = "mcp__ur__write";
  const use = { type: "tool_use", id: "call_write", name, input };
  const message = { id: "write", content: [use] };
  const events = join(family, "events");
  await Bun.write(
    events,
    `${JSON.stringify({ type: "assistant", message })}\n`,
  );
  await send("wait");
  await transcript.getByText("Running", { exact: true }).waitFor();
  const written = callTool(family, "write", input);
  await capture("20-approval", transcript.getByText("Waiting for approval"));
  const approval = tab.getByRole("region", { name: "Approve write" });
  await approval.getByRole("button", { name: "Allow" }).click();
  await written;
  await rm(events);
  await button("Stop").click();
  await ready.waitFor();
  await button("test-review").click();
  await ready.waitFor();
  await capture(
    "21-child-session",
    transcript.getByRole("region", { name: /^Message from checks-/ }),
  );
  // The parent's turn ends with the report of another child, out of view.
  const parent = sidebar.getByRole("button", { name: "Review the test plan" });
  await parent.click();
  await send("wait");
  await tab.getByPlaceholder("Steer this turn").waitFor();
  await button("test-review").click();
  await callTool(family, "create_session", {
    name: "lint-review",
    message: "Check that the build runs the linter.",
    harness: "pi",
    settings: { model: "test/fixture" },
  });
  await capture("22-unread", parent.getByRole("img", { name: "Unread" }));
  await button("Hide Sidebar").click();
  await capture("23-sidebar-hidden", button("Show Sidebar"));

  await button("Show Sidebar").click();
  const tools = await draft("signals", "Fix the signal test", "Claude Code");
  await button("Send").click();
  await transcript.getByText("ok", { exact: true }).waitFor();
  await ready.waitFor();
  await showTools(tools, () => send("wait"));
  const row = (name: string) => transcript.getByRole("button", { name });
  await row("List commands").waitFor();
  await row("Serve the signals").first().waitFor();
  await capture("24-tool-calls", row("Read src/missing.ts"));
  await row("Write src/signal.ts").click();
  await row("Edit src/signal.ts").click();
  await row("Search green").click();
  await capture("25-tool-details", transcript.getByText("src/lamp.ts").last());
  await row("Run the tests").click();
  await row("Start lamp-review").click();
  await capture("26-more-tool-details", button("Open Session"));

  // The child's report ended that turn.
  await ready.waitFor();
  await rm(join(tools, "events"));
  await send("wait");
  await tab.getByPlaceholder("Steer this turn").waitFor();
  const queue = tab.getByRole("list", { name: "Queued prompts" });
  const attach = tab.getByLabel("Images", { exact: true });
  const file = { name: "red.png", mimeType: "image/png", buffer: chart };
  await attach.setInputFiles([file, { ...file, name: "green.png" }]);
  await send("Compare these to the design.", "Queue for After This Turn");
  await queue.getByRole("img", { name: "2 images" }).waitFor();
  await prompt.fill("Update the changelog, one line for each change.");
  await prompt.press("ControlOrMeta+Enter");
  await queue.getByText("Update the changelog").waitFor();
  await prompt.fill("Use the names from the design");
  await capture("27-queued-prompts", button("Edit Queued Prompt 2"));
  await button("Edit Queued Prompt 1").click();
  await capture("28-editing-queued-prompt", button("Remove image").nth(1));
  await button("Cancel").click();
  await button("Remove Queued Prompt 1").click();
  await button("Remove Queued Prompt 2").waitFor({ state: "detached" });
  await capture(
    "29-queued-prompt-removed",
    tab.getByText("Use the names from the design"),
  );

  const limited = await draft("timetable", "Check the timetable");
  await button("Send").click();
  await ready.waitFor();
  await send("fail");
  await tab.getByPlaceholder("Steer this turn").waitFor();
  await send("Add the Sunday trains.", "Queue for After This Turn");
  await send("Then update the tests.", "Queue for After This Turn");
  await button("Remove Queued Prompt 2").waitFor();
  await Bun.write(join(limited, "finish"), "");
  await capture("30-held-queue", tab.getByText("the queue is held"));

  await button("Settings").click();
  await capture("31-settings", effort("High"));
  await settings.getByRole("button", { name: "Devices" }).click();
  await capture("32-devices", settings.getByRole("img"));
  const unpair = settings.getByRole("button", { name: "Unpair…" });
  await tab.setViewportSize({ width: 640, height: 360 });
  await settings.getByText("Pairing Code").hover();
  await tab.mouse.wheel(0, 900);
  await capture("33-devices-scrolled", unpair);
  await tab.setViewportSize({ width: 1440, height: 900 });
  await unpair.click();
  await capture("34-unpair", tab.getByRole("button", { name: "Cancel" }));
  await button("Cancel").click();
  await settings.getByRole("button", { name: "Close" }).click();

  await draft("signage", "Redraw the platform signs");
  await pick("Pi", "Reflect");
  await capture("35-model-picker", picker.getByRole("slider"));
  await model.click();

  const skill = async (name: string, description: string, hint: string) => {
    const file = join(root, `.config/ur/skills/${name}/SKILL.md`);
    const fields = `description: ${description}\nargument-hint: '${hint}'`;
    await Bun.write(file, `---\n${fields}\n---\n`);
  };
  await skill("plan", "Plan a change before making it.", "[goal]");
  await skill(
    "release",
    "Release the app: check the tests, write the notes from the commits since the last tag, and publish the build. Use when the user asks to ship, publish or tag a version.",
    "[version]",
  );
  await skill("review", "Review the changes of a branch.", "");
  await prompt.fill("/re");
  const option = (name: string) => tab.getByRole("option", { name });
  await option("/release").waitFor();
  await prompt.press("ArrowDown");
  await capture(
    "36-skills",
    option("/review").and(tab.locator("[data-active=true]")),
  );
}

/**
 * Have the scripted Claude in `directory` make a turn's worth of calls, which
 * `wait` starts.
 */
async function showTools(directory: string, wait: () => Promise<void>) {
  const signal = [
    "/** What a train may do. */",
    'export type Aspect = "red" | "green";',
    "",
    "export function next(clear: boolean): Aspect {",
    '  return clear ? "red" : "green";',
    "}",
    "",
  ].join("\n");
  await Bun.write(
    join(directory, "src/lamp.ts"),
    'export const lit = "green";\nexport const unlit = "red";\n',
  );
  const path = "src/signal.ts";
  // Each tool, its arguments, and the error it answers with, if any.
  const calls: [string, object, string?][] = [
    ["glob", { pattern: "**/*.ts" }],
    ["read", { path: "src/lamp.ts" }],
    ["write", { path, content: signal }],
    [
      "edit",
      { path, old_string: '"red" : "green"', new_string: '"green" : "red"' },
    ],
    ["grep", { pattern: "green", path: "src" }],
    [
      "shell",
      {
        command: "echo '1 failed: next(true)' && exit 1",
        description: "Run the tests",
      },
      "1 failed: next(true)\n[exit code 1]",
    ],
    [
      "shell",
      {
        command: "sleep 1000",
        description: "Serve the signals",
        background: true,
      },
    ],
    ["shell_process", { action: "list" }],
    [
      "create_session",
      {
        name: "lamp-review",
        message: "Review `src/lamp.ts` for **unused** exports.",
        harness: "pi",
        settings: { model: "test/fixture" },
      },
    ],
    ["notify_user", {}],
    [
      "read",
      { path: "src/missing.ts" },
      `${await realpath(directory)}/src/missing.ts: No such file or directory (os error 2)`,
    ],
  ];
  const id = (index: number) => `call_${index}`;
  const uses = calls.map(([name, input], index) => ({
    type: "tool_use",
    id: id(index),
    name: `mcp__ur__${name}`,
    input,
  }));
  const results = calls.map(([, , error], index) => ({
    type: "tool_result",
    tool_use_id: id(index),
    content: error ?? "Done",
    is_error: error !== undefined,
  }));
  const records = [
    { type: "assistant", message: { id: "tools", content: uses } },
    { type: "user", message: { role: "user", content: results } },
  ];
  await Bun.write(
    join(directory, "events"),
    records.map((record) => `${JSON.stringify(record)}\n`).join(""),
  );
  await wait();
  for (const [index, [name, input]] of calls.entries())
    await callTool(directory, name, input, id(index));
}

/** Use a fresh daemon, browser context, and workspaces for each theme. */
async function captureTheme(
  browser: Browser,
  executable: string,
  output: string,
  colorScheme: "light" | "dark",
) {
  // Short enough for the daemon's Unix socket path on macOS.
  const root = await mkdtemp("/tmp/ur-shots-");
  const env = {
    HOME: root,
    PATH: `${root}:/usr/bin:/bin`,
    UR_STATE_DIR: join(root, "state"),
    UR_DATA_DIR: join(root, "data"),
  };
  try {
    for (const agent of ["pi", "claude"])
      await copyFile(join(fixtures, agent, "agent"), join(root, agent));
    const server = startServer({ urd: urdSocket(env), page, port: 0 });
    try {
      await using tab = await browser.newPage({
        colorScheme,
        viewport: { width: 1440, height: 900 },
        reducedMotion: "reduce",
        timezoneId: "UTC",
      });
      // The Processes panel displays elapsed time, which is none before a start.
      await tab.clock.setFixedTime(now);
      tab.setDefaultTimeout(10_000);
      const capture: Capture = async (name, ready) => {
        await ready.waitFor({ state: "visible" });
        const path = join(output, colorScheme, `${name}.png`);
        await tab.screenshot({ path, animations: "disabled" });
        console.log(path);
      };
      await tab.goto(server.url.href);
      await capture(
        "01-connecting",
        tab.getByText("Connecting…", { exact: true }),
      );
      const daemon = Bun.spawn([executable, "--remote-port", "0"], {
        env,
        stdout: "inherit",
        stderr: "inherit",
      });
      try {
        await captureStates(tab, root, capture);
      } finally {
        daemon.kill();
        await daemon.exited;
      }
    } finally {
      await server.stop(true);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const [, , executable, output] = process.argv;
if (!executable || !output)
  throw new Error("Usage: screenshots.ts <urd> <output directory>");
await using browser = await chromium.launch({ timeout: 10_000 });
for (const theme of ["light", "dark"] as const) {
  await captureTheme(browser, executable, output, theme);
}
