import {
  copyFile,
  mkdir,
  mkdtemp,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import { type Browser, chromium, type Locator, type Page } from "playwright";
import { startServer } from "../src/server";
import page from "../src/web/index.html";

const fixtures = resolve(import.meta.dir, "../../crates/oxd/tests/fixtures");

/** When the page thinks it is. */
const now = new Date("2026-01-01T12:00:00Z");

type Capture = (name: string, ready: Locator) => Promise<void>;

/** Writes `events`, as Ox's agent does, for the scripted one to repeat. */
function script(directory: string, file: string, events: object[]) {
  const lines = events.map((event) => `${JSON.stringify(event)}\n`);
  return Bun.write(join(directory, file), lines.join(""));
}

/** Feed the scripted agent a transcript with a gate before its last chunk. */
async function prepareTranscript(directory: string) {
  const says = (text: string, thinking = false) => ({
    Text: { thinking, text },
  });
  const id = "makefile";
  const hour = 60 * 60;
  const limit = (hours: number, used: number, left: number) => ({
    seconds: hours * hour,
    used,
    resets: now.getTime() + left * hour * 1000,
  });
  const usage = {
    harness: "ox",
    models: "test/",
    limits: [limit(5, 22, 1.75), limit(168, 64, 80), limit(720, 48, 700)],
  };
  await script(directory, "events", [
    { Usage: { Ok: usage } },
    says(
      "Check which targets the project requires before suggesting a command.\n\nThe Makefile lists them.",
      true,
    ),
    { Call: { id, name: "read", arguments: { path: "Makefile" } } },
    { CallStarted: id },
    { CallEnded: { id, text: "Targets: lint, test", failed: false } },
    says(
      "### Build checks\n\nRun the two checks from the workspace root.\n\n```sh\nmake lint\nmake test\n```\n\n",
    ),
  ]);
  await script(directory, "answer", [
    says(
      "[Ox's project rules](https://example.com/project-rules) call for both checks.",
    ),
  ]);
}

/**
 * Puts a scripted `gh` on oxd's path in `root`, signed in as alice, who has a
 * pull request in every group. The one it opens has a comment from `minute`.
 */
async function installGitHub(root: string, minute: number) {
  const now = `2026-01-01T11:0${minute}:00Z`;
  const list = (...nodes: object[]) => ({ nodes });
  const pull = (number: number, title: string, rest: object = {}) => ({
    id: `PR_${number}`,
    url: `https://github.com/railway/stock/pull/${number}`,
    title,
    state: "OPEN",
    updatedAt: now,
    isDraft: false,
    headRefOid: "head",
    mergeStateStatus: "CLEAN",
    reviewDecision: null,
    author: { login: "alice" },
    reviewRequests: { totalCount: 0 },
    reviewThreads: list(),
    statusCheckRollup: null,
    ...rest,
  });
  const details = {
    reviews: list(),
    mine: list(),
    latestOpinionatedReviews: list(),
    comments: list(),
    reviewThreads: list(),
    commits: list(),
    timelineItems: list(),
    requests: list(),
    statusCheckRollup: null,
  };
  const comment = {
    author: { __typename: "User", login: "bob" },
    authorAssociation: "MEMBER",
    createdAt: now,
  };
  const old = { oid: "old" };
  const asked = pull(40, "Record every brake test", {
    author: { login: "bob" },
  });
  const overviews = {
    involved: list(
      pull(41, "Stop couplings working loose"),
      pull(38, "Log the wheel temperatures"),
      pull(36, "Paint the buffers", { isDraft: true }),
      pull(33, "Move the timetable to the new clock", {
        author: { login: "carol" },
      }),
    ),
    asked: list(asked),
    itself: list(asked),
  };
  const read = {
    p0: { ...details, comments: list(comment) },
    p1: details,
    p2: details,
    p3: {
      ...details,
      mine: list({ submittedAt: "2026-01-01T10:00:00Z", commit: old }),
      latestOpinionatedReviews: list({
        author: { login: "alice" },
        state: "CHANGES_REQUESTED",
        commit: old,
      }),
    },
    p4: details,
  };
  const json = (data: object) => JSON.stringify({ data });
  await Bun.write(join(root, "overviews.json"), json(overviews));
  await Bun.write(join(root, "details.json"), json(read));
  const gh = `#!/bin/sh
case "$*" in
"auth status"*) echo '{"hosts":{"github.com":[{"login":"alice"}]}}' ;;
"auth token"*) echo token ;;
"pr create"*) echo https://github.com/railway/stock/pull/41 ;;
*) case $(cat) in
   *"fragment overview"*) cat '${root}/overviews.json' ;;
   *) cat '${root}/details.json' ;;
   esac ;;
esac
`;
  await writeFile(join(root, "gh"), gh, { mode: 0o755 });
}

/** How an agent runs the tool server that oxd gave it. */
type ToolServer = { command: string; args: string[] };

/**
 * The tool server of the scripted agent in `directory`. Read it before a child
 * starts there, whose own then takes its place.
 */
async function toolServer(directory: string) {
  return (await Bun.file(join(directory, "tools")).json()) as ToolServer;
}

/** Have the agent with `server` call `name`, as the call `id`. */
async function callTool(
  server: ToolServer,
  name: string,
  input: object,
  id = `call_${name}`,
) {
  const request = {
    id: 1,
    method: "tools/call",
    params: {
      name,
      arguments: input,
      _meta: { "ox/callId": id },
    },
  };
  const tool = Bun.spawn([server.command, ...server.args], {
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
  const draft = async (folder: string, text: string) => {
    const directory = join(root, folder);
    await mkdir(directory);
    await add.click();
    await addPath(directory);
    // Not the draft shown before it.
    await button("Workspace").filter({ hasText: folder }).waitFor();
    await prompt.fill(text);
    return directory;
  };
  /** Resolves once the scripted agent has answered `text` with the same. */
  const echoed = (text: string) =>
    transcript.getByText(text, { exact: true }).nth(1).waitFor();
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
  await pick("Ox", "Reflect");
  await picker.getByRole("slider", { name: "Effort" }).press("End");
  await model.filter({ hasText: "High" }).click();
  const chart = await tab.screenshot();
  await tab.getByLabel("Images", { exact: true }).setInputFiles([
    { name: "before.png", mimeType: "image/png", buffer: chart },
    { name: "after.png", mimeType: "image/png", buffer: chart },
  ]);
  await button("Remove after.png").waitFor();
  await capture("05-draft", heading("New Session"));
  await button("Send").click();
  await transcript
    .getByRole("img", { name: "Attached to the prompt" })
    .nth(1)
    .waitFor();
  await capture(
    "06-streaming",
    transcript.getByRole("heading", { name: "Build checks" }),
  );
  await button("Reasoning").click();
  await transcript.getByRole("button", { name: "Read Makefile" }).click();
  await capture(
    "07-transcript-details",
    transcript.getByText("Targets: lint, test"),
  );
  await Bun.write(join(workspace, "finish"), "");
  await transcript.getByRole("link", { name: "Ox's project rules" }).waitFor();
  await capture("08-ready", ready);

  await send("hold for review");
  await echoed("hold for review");
  await send("Focus on startup failures.", "Steer");
  await capture(
    "09-pending-steer",
    transcript.getByText("Focus on startup failures."),
  );
  await pick("Ox", "Fixture");
  await model.click();
  await capture("10-model-changed", model.filter({ hasText: "Fixture" }));
  await button("Stop").click();
  await transcript.getByText("Interrupted", { exact: true }).waitFor();
  await capture("11-interrupted", ready);

  await button("Session").click();
  await capture("12-session-menu", menuItem("Archive"));
  await menuItem("Archive").click();
  await button("Archived").click();
  await capture("14-archived", button("Unarchive"));
  await button("Session").click();
  await menuItem("Delete Session…").click();
  await capture("14a-delete-session", tab.getByRole("alertdialog"));
  await button("Cancel").click();
  await button("Active").click();
  await capture("14b-active", tab.getByText("No Active Sessions"));
  await button("Workspaces").click();

  const switchyard = sidebar.getByRole("heading", { name: "switchyard" });
  await switchyard.click({ button: "right" });
  await capture("14c-workspace-menu", menuItem("Remove Workspace…"));
  await menuItem("Rename…").click();
  const name = tab.getByRole("textbox", { name: "Name" });
  await capture("14d-rename-workspace", name);
  await button("Cancel").click();
  await mkdir(join(root, "empty"));
  await add.click();
  await addPath(join(root, "empty"));
  await sidebar
    .getByRole("heading", { name: "empty" })
    .click({ button: "right" });
  await menuItem("Remove Workspace…").click();
  await capture("14e-remove-workspace", tab.getByRole("alertdialog"));
  await button("Remove").click();

  const delayed = await draft("delayed", "Check startup");
  await button("Send").click();
  await capture(
    "15-starting-session",
    transcript.getByText("Check startup", { exact: true }),
  );
  await Bun.write(join(delayed, "start"), "");
  await echoed("Check startup");
  await ready.waitFor();
  await draft("startup", "Check startup errors");
  await button("Send").click();
  await capture("16-agent-failure", tab.getByText("fixture startup failed"));
  const fail = join(root, "data/ox/fail");
  await Bun.write(fail, "Not logged in\n");
  await draft("unlisted", "Check the model list");
  // A failed refresh leaves the last list usable. Reload without that list.
  await model.filter({ hasText: "Fixture" }).waitFor();
  await tab.reload();
  await capture("17-models-error", button("Retry"));
  await rm(fail);
  await button("Retry").click();
  await model.filter({ hasText: "Fixture" }).waitFor();

  await button("Settings").click();
  const settings = tab.getByRole("dialog", { name: "Settings" });
  const allow = (name: string) => settings.getByRole("switch", { name });
  const effort = (name: string) => settings.getByRole("checkbox", { name });
  const childSessions = settings.getByRole("button", {
    name: "Child Sessions",
  });
  await childSessions.click();
  await allow("Fixture fixture").check();
  await allow("Reflect test/reflect").check();
  await effort("Low").uncheck();
  await settings.getByRole("button", { name: "Close" }).click();
  await settings.waitFor({ state: "detached" });

  const family = await draft("checks", "Review the test plan");
  await button("Send").click();
  await echoed("Review the test plan");
  await ready.waitFor();
  const server = await toolServer(family);
  await send("wait");
  await tab.getByPlaceholder("Steer this turn").waitFor();
  await callTool(server, "create_session", {
    name: "test-review",
    message: "Check that the build runs the test suite.",
    harness: "claude",
    settings: { model: "fixture" },
  });
  await capture(
    "18-child-report",
    transcript.getByText("From: test-review", { exact: true }),
  );
  await ready.waitFor();
  await send("wait");
  await tab.getByPlaceholder("Steer this turn").waitFor();
  const checkout = join(root, "checks-plan");
  await mkdir(checkout);
  await callTool(server, "set_directory", { directory: checkout });
  await tab.getByText(/ · checks-plan$/).waitFor();
  const command = "sleep 1000 # until stopped";
  await callTool(server, "shell", {
    command,
    description: "Serve the test report",
    background: true,
  });
  await callTool(server, "cron", {
    action: "create",
    schedule: "0 9 * * 1-5",
    command: "comm -13 seen <(ls reports)",
    description: "Watch for new test reports",
  });
  const processes = tab.getByRole("button", { name: /^Processes\b/ });
  await processes.click();
  await button("Watch for new test reports").click();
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
  const id = "call_write";
  await script(family, "events", [
    { Call: { id, name: "write", arguments: input } },
    { CallStarted: id },
  ]);
  await send("wait");
  await transcript.getByRole("img", { name: "Running" }).waitFor();
  const written = callTool(server, "write", input);
  await capture("20-approval", transcript.getByText("Waiting for approval"));
  const approval = tab.getByRole("region", { name: "Approve write" });
  await approval.getByRole("button", { name: "Allow" }).click();
  await written;
  await rm(join(family, "events"));
  await button("Stop").click();
  await ready.waitFor();
  await button("Show Child Sessions").click();
  await button("test-review").click();
  await ready.waitFor();
  await capture("21-child-session", transcript.getByText(/^From: checks-/));
  // The parent's turn ends with the report of another child, out of view.
  const parent = sidebar.getByRole("button", { name: "Review the test plan" });
  await parent.click();
  await send("wait");
  await tab.getByPlaceholder("Steer this turn").waitFor();
  await button("test-review").click();
  await callTool(server, "create_session", {
    name: "lint-review",
    message: "Check that the build runs the linter.",
    harness: "claude",
    settings: { model: "fixture" },
  });
  await capture("22-unread", sidebar.getByTitle("Unread"));
  await button("Hide Sidebar").click();
  await capture("23-sidebar-hidden", button("Show Sidebar"));

  await button("Show Sidebar").click();
  const tools = await draft("signals", "Fix the signal test");
  await button("Send").click();
  await echoed("Fix the signal test");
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
  await button("Open Session").click();
  await heading("lamp-review").waitFor();
  await button("Session").click();
  await menuItem("Delete Session…").click();
  await button("Delete").click();
  await tab.getByText("No Session Selected").waitFor();
  await tab.goBack();
  await row("Start lamp-review").click();
  await capture(
    "26b-deleted-child",
    button("Open Session").and(tab.locator(":disabled")),
  );
  await rm(join(tools, "events"));
  await send("wait");
  await tab.getByPlaceholder("Steer this turn").waitFor();
  const queue = tab.getByRole("list", { name: "Queued prompts" });
  const attach = tab.getByLabel("Images", { exact: true });
  const file = { name: "red.png", mimeType: "image/png", buffer: chart };
  await attach.setInputFiles([file, { ...file, name: "green.png" }]);
  await send("Compare these to the design.", "Queue for After This Turn");
  await queue.getByRole("button", { name: /2 images$/ }).waitFor();
  await prompt.fill("Update the changelog, one line for each change.");
  await prompt.press("ControlOrMeta+Enter");
  await queue.getByText("Update the changelog").waitFor();
  await prompt.fill("Use the names from the design");
  const edit = (number: number) =>
    queue.getByRole("button", { name: `Edit Queued Prompt ${number}:` });
  await capture("27-queued-prompts", edit(2));
  await edit(1).click();
  await capture("28-editing-queued-prompt", button("Remove image").nth(1));
  await button("Cancel").click();
  await button("Remove Queued Prompt 1").click();
  await button("Remove Queued Prompt 2").waitFor({ state: "detached" });
  await capture(
    "29-queued-prompt-removed",
    tab.getByText("Use the names from the design"),
  );

  await showChanges(draft, capture, tab);
  await Bun.write(join(root, "points-detector/docs/blade.png"), chart);
  await showFiles(capture, tab);

  await installGitHub(root, 0);
  const coupler = await draft("couplings", "Fix the coupling and open a PR");
  const remote = "git@github.com:railway/stock.git";
  await Bun.$`git init --quiet && git remote add origin ${remote}`.cwd(coupler);
  await button("Send").click();
  await echoed("Fix the coupling and open a PR");
  await ready.waitFor();
  await send("wait");
  await tab.getByPlaceholder("Steer this turn").waitFor();
  await callTool(await toolServer(coupler), "shell", {
    command: "gh pr create --fill",
    description: "Open the pull request",
  });
  await capture(
    "47-pull-request-news",
    transcript.getByRole("link", { name: "railway/stock#41" }),
  );
  // Its agent hears of the next while another session shows.
  await ready.waitFor();
  await installGitHub(root, 1);
  await button("Check startup").click();
  await button("Pull Requests").click();
  const page = tab.getByRole("main");
  await page
    .getByRole("button", { name: "Stop couplings working loose" })
    .and(page.getByRole("button", { description: /Unread/ }))
    .waitFor();
  await capture("48-pull-requests", button("Record every brake test"));
  await button("Record every brake test").click();
  const review = "Review https://github.com/railway/stock/pull/40 as alice";
  await capture("49-review-draft", tab.getByText(review).last());

  const limited = await draft("timetable", "Check the timetable");
  await button("Send").click();
  await echoed("Check the timetable");
  await ready.waitFor();
  await send("fail");
  await tab.getByPlaceholder("Steer this turn").waitFor();
  await send("Add the Sunday trains.", "Queue for After This Turn");
  await send("Then update the tests.", "Queue for After This Turn");
  await button("Remove Queued Prompt 2").waitFor();
  await Bun.write(join(limited, "finish"), "");
  await capture("30-held-queue", tab.getByText("the queue is held"));

  await button("Settings").click();
  await allow("Reflect test/reflect").waitFor();
  await capture("31-settings", allow("Reflect test/reflect"));
  await childSessions.click();
  await capture("31b-child-sessions", effort("High"));
  await settings.getByRole("button", { name: "Web Search" }).click();
  await capture("31c-web-search", settings.getByText("No key is saved"));
  await settings.getByRole("button", { name: "MCP Servers" }).click();
  await capture("31d-mcp-servers", settings.getByText("No servers yet."));
  await settings.getByRole("button", { name: "Add Server…" }).click();
  const typed = async (name: string, value: string) =>
    settings.getByLabel(name, { exact: true }).fill(value);
  await typed("Name", "probe");
  await typed("Command", "absent");
  await typed("Arguments, one per line", join(fixtures, "mcp/server"));
  await settings.getByRole("button", { name: "Add Variable" }).click();
  await typed("Variable name", "TOKEN");
  await typed("Value of TOKEN", "red");
  await settings.getByRole("button", { name: "Save" }).click();
  await capture("31e-mcp-server-refused", settings.getByRole("alert"));
  await typed("Command", "sh");
  await settings.getByRole("button", { name: "Save" }).click();
  await capture("31f-mcp-server", settings.getByRole("switch"));
  await settings.getByRole("button", { name: "Edit probe" }).click();
  await capture("31g-mcp-server-form", settings.getByText("Edit probe"));
  await settings.getByRole("button", { name: "Cancel" }).click();
  await settings.getByRole("button", { name: "Devices" }).click();
  await settings.getByText("Off").waitFor({ state: "attached" });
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
  await pick("Ox", "Reflect");
  await capture("35-model-picker", picker.getByRole("slider"));
  await model.click();

  const skill = async (name: string, description: string, hint: string) => {
    const file = join(root, `.config/ox/skills/${name}/SKILL.md`);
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
 * Have the scripted agent in `directory` make a turn's worth of calls, which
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
        harness: "claude",
        settings: { model: "fixture" },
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
  await script(directory, "events", [
    ...calls.map(([name, input], index) => ({
      Call: { id: id(index), name, arguments: input },
    })),
    ...calls.map(([, , error], index) => ({
      CallEnded: {
        id: id(index),
        text: error ?? "Done",
        failed: error !== undefined,
      },
    })),
  ]);
  const server = await toolServer(directory);
  await wait();
  for (const [index, [name, input]] of calls.entries())
    await callTool(server, name, input, id(index));
}

/** Uncommitted and branch changes in a session's linked checkout. */
async function showChanges(
  draft: (folder: string, text: string) => Promise<string>,
  capture: Capture,
  tab: Page,
) {
  const button = (name: string | RegExp) => tab.getByRole("button", { name });
  const wait = tab.getByPlaceholder("Steer this turn");
  const main = await draft("points", "Fix the points");
  const git = async (cwd: string, ...args: string[]) => {
    const as = ["-c", "user.name=a", "-c", "user.email=a@example.com"];
    const all = ["git", ...as, "-c", "commit.gpgsign=false", ...args];
    if ((await Bun.spawn(all, { cwd, stderr: "ignore" }).exited) !== 0) {
      throw new Error(`git ${args.join(" ")}`);
    }
  };
  const commit = async (cwd: string, message: string) => {
    await git(cwd, "add", "--all");
    await git(cwd, "commit", "--quiet", `--message=${message}`);
  };
  const points = (rest: string) =>
    [
      "/** How far a blade moves, in millimeters. */",
      "export const throwOf = 115;",
      "",
      "export type Points = {",
      "  id: string;",
      '  set: "normal" | "reverse";',
      "};",
      "",
      rest,
      "",
    ].join("\n");
  const lock = "export function locked(points: Points) {";
  await Bun.write(
    join(main, ".gitignore"),
    "tools\nreceived\nlaunched\nconfigured\n",
  );
  await Bun.write(
    join(main, "src/points.ts"),
    points(`${lock}\n  return true;\n}`),
  );
  await Bun.write(join(main, "src/legacy.ts"), "export const lever = 1;\n");
  await git(main, "init", "--quiet", "--initial-branch=main");
  await commit(main, "Start");
  await git(main, "worktree", "add", "--quiet", "../points-detector");
  const detector = `${main}-detector`;
  await button("Send").click();
  const transcript = tab.getByRole("region", { name: "Transcript" });
  await transcript
    .getByText("Fix the points", { exact: true })
    .nth(1)
    .waitFor();
  await tab.getByPlaceholder("Ask anything", { exact: true }).waitFor();
  const server = await toolServer(main);
  const prompt = tab.getByRole("textbox", { name: "Prompt" });
  await prompt.fill("wait");
  await button("Send").click();
  await wait.waitFor();
  await callTool(server, "set_directory", { directory: detector });
  await Bun.write(
    join(detector, "src/detector.ts"),
    "export const contacts = 2;\n",
  );
  await commit(detector, "Add the detector");
  await Bun.write(join(main, "notes.md"), "Order more grease.\n");
  await rm(join(detector, "src/legacy.ts"));
  await callTool(server, "write", {
    path: "docs/how the detector tells that a blade is home.md",
    content: [
      "---",
      "status: draft",
      "---",
      "# Knowing a blade is home",
      "",
      "Both contacts close. See [the source](../src/detector.ts) and",
      "[the standard](https://example.com).",
      "",
      "| Contact | Closes at |",
      "| --- | --- |",
      "| Toe | 3 mm |",
      "| Heel | 5 mm |",
      "",
      "```ts",
      "export const contacts = 2;",
      "```",
      "",
    ].join("\n"),
  });
  await callTool(server, "write", {
    path: "src/points.ts",
    content: points(
      `${lock}\n  return points.contacts.every((contact) => contact.closed && contact.blade === points.set);\n}`,
    ).replace("115", "120"),
  });
  await button("Changes").click();
  const file = tab.getByRole("button", { name: /points\.ts/ });
  await file.click();
  await capture("37-changes", tab.getByText("contact.closed"));
  await button("Branch").click();
  await tab.getByRole("button", { name: /detector\.ts/ }).click();
  await capture("38-branch-changes", tab.getByText("contacts = 2"));
  await button("Changes").click();
  await button("Stop").click();
  await tab.getByPlaceholder("Ask anything", { exact: true }).waitFor();
}

/** The files of the session that `showChanges` leaves shown, beside its chat. */
async function showFiles(capture: Capture, tab: Page) {
  const files = tab.getByRole("complementary", { name: "Files" });
  const row = (name: RegExp) => files.getByRole("button", { name });
  const opened = (name: string) => tab.getByRole("tab", { name });
  await tab.getByRole("button", { name: "Files", exact: true }).click();
  await row(/docs$/).click();
  await row(/src$/).click();
  await row(/^modified points\.ts$/).waitFor();
  await capture("40-files", row(/how the detector/));
  await row(/points\.ts$/).click();
  await capture("41-file", tab.getByText("contact.closed"));
  await row(/detector\.ts$/).dblclick();
  await row(/blade\.png$/).click();
  const image = tab.getByRole("img", { name: "blade.png" });
  await image.evaluate((shown: HTMLImageElement) => shown.decode());
  await capture("42-image", image);
  const room = (await tab.getByRole("tabpanel").boundingBox())!;
  const [x, y] = [room.x + room.width - 40, room.y + room.height / 2];
  await opened("detector.ts").hover();
  await tab.mouse.down();
  await tab.mouse.move(x, y, { steps: 5 });
  await capture("43-tab-drag", opened("detector.ts"));
  await tab.mouse.up();
  await row(/points\.ts$/).click();
  await opened("points.ts").hover();
  await tab.mouse.down();
  await tab.mouse.move(x, room.y + room.height - 40, { steps: 5 });
  await tab.mouse.up();
  await tab.getByRole("textbox", { name: "Prompt" }).waitFor();
  await capture("44-split", tab.getByText("contacts = 2"));
  // Shown again, the session still opens files in the pane last used.
  await tab.getByText("contacts = 2").click();
  await tab.goBack();
  await opened("detector.ts").waitFor({ state: "detached" });
  await tab.goForward();
  await row(/how the detector/).click();
  await opened("detector.ts").waitFor({ state: "visible" });
  await image.waitFor();
  await capture(
    "45-preview",
    tab.getByRole("heading", { name: "Knowing a blade is home" }),
  );
  await tab.getByRole("button", { name: "Show Source" }).click();
  await capture("46-source", tab.getByText("# Knowing a blade is home"));
  await tab.getByRole("button", { name: "Show Preview" }).click();
  await tab.getByRole("button", { name: "Files", exact: true }).click();
}

/** Use a fresh daemon, browser context, and workspaces for each theme. */
async function captureTheme(
  browser: Browser,
  executable: string,
  output: string,
  colorScheme: "light" | "dark",
) {
  // Short enough for the daemon's Unix socket path on macOS.
  const root = await mkdtemp("/tmp/ox-shots-");
  const env = {
    HOME: root,
    PATH: `${root}:/usr/bin:/bin`,
    OX_STATE_DIR: join(root, "state"),
    OX_DATA_DIR: join(root, "data"),
  };
  try {
    // oxd runs the `ox-agent` beside it.
    await copyFile(executable, join(root, "oxd"));
    await copyFile(join(fixtures, "ox/agent"), join(root, "ox-agent"));
    await copyFile(join(fixtures, "claude/agent"), join(root, "claude"));
    const server = startServer({ state: env.OX_STATE_DIR, page, port: 0 });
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
      const daemon = Bun.spawn([join(root, "oxd"), "--remote-port", "0"], {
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
      await server.stop();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const [, , executable, output] = process.argv;
if (!executable || !output)
  throw new Error("Usage: screenshots.ts <oxd> <output directory>");
await using browser = await chromium.launch({ timeout: 10_000 });
for (const theme of ["light", "dark"] as const) {
  await captureTheme(browser, executable, output, theme);
}
