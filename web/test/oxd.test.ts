// The page's model and connection against the relay and a real oxd, which runs
// the scripted agents of its own tests.

import { afterAll, beforeAll, expect, test } from "bun:test";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { startServer } from "../src/server";
import {
  imagePath,
  type Sharing,
  sharingPath,
  socketPath,
} from "../src/shared/api";
import { Connection } from "../src/web/connection";
import { encode } from "../src/web/encode";
import { callKey, type Entry } from "../src/web/entries";
import { type Host, Model, type State, type Stored } from "../src/web/model";
import { imagesLimit } from "../src/shared/oxd";
import { placeOf } from "../src/web/repositories";
import { rowsOf } from "../src/web/settings";
import { toolNames } from "../src/web/toolView";
import page from "../src/web/index.html";
import { askTools, type ToolServer } from "./tools";

const crates = resolve(import.meta.dir, "../../crates");
// Short, since a socket's path is.
const home = realpathSync(mkdtempSync("/tmp/ox-web-"));
// oxd runs the `ox-agent` beside it, so a copy of it runs the scripted one.
const executable = join(home, "oxd");
const env = {
  HOME: home,
  PATH: `${home}:/usr/bin:/bin`,
  OX_STATE_DIR: join(home, "state"),
  OX_DATA_DIR: join(home, "data"),
};

let oxd: ReturnType<typeof start>;
let server: ReturnType<typeof startServer>;

function start() {
  return Bun.spawn([executable, "--remote-port", "0"], {
    env,
    stdio: ["ignore", "inherit", "inherit"],
  });
}

beforeAll(() => {
  const built = process.env["OXD"] ?? resolve(crates, "../target/debug/oxd");
  copyFileSync(built, executable);
  const fixtures = join(crates, "oxd/tests/fixtures");
  copyFileSync(join(fixtures, "ox/agent"), join(home, "ox-agent"));
  copyFileSync(join(fixtures, "claude/agent"), join(home, "claude"));
  oxd = start();
  server = startServer({ state: env.OX_STATE_DIR, page, port: 0 });
});

afterAll(async () => {
  await server.stop();
  oxd.kill();
  await oxd.exited;
  rmSync(home, { recursive: true });
});

/** Has Ox's agent exit as it starts, until `mendAgent`, so its prompts wait. */
function breakAgent() {
  renameSync(join(home, "ox-agent"), join(home, "aside"));
  const dies = "#!/bin/sh\nread -r line\nexit 1\n";
  writeFileSync(join(home, "ox-agent"), dies, { mode: 0o755 });
}

function mendAgent() {
  renameSync(join(home, "aside"), join(home, "ox-agent"));
}

function kept(value: string | null = null): Stored {
  return {
    read: () => value,
    write: (next) => {
      value = next;
    },
  };
}

const unshared = { address: null, url: null, networks: [] };

/** A page on the relay, with everything of a browser's but the screen. */
class Page {
  private path = "/";
  private focused = true;
  private onFocus = () => {};
  private ws: WebSocket | undefined;
  /** The body of each notice shown, by tag. */
  readonly notices = new Map<string, string>();
  readonly model: Model;
  readonly stop: () => void;

  constructor() {
    const host: Host = {
      path: () => this.path,
      push: (path) => {
        this.path = path;
      },
      replace: (path) => {
        this.path = path;
      },
      back: () => {},
      onNavigate: () => () => {},
      onePane: () => false,
      onPanes: () => () => {},
      focused: () => this.focused,
      onFocus: (listener) => {
        this.onFocus = listener;
        return () => {};
      },
      askToNotify: () => {},
      copy: () => Promise.resolve(),
      notify: ({ tag, body }) => {
        this.notices.set(tag, body);
        return () => this.notices.delete(tag);
      },
      connect: (events) =>
        new Connection(events, () => (this.ws = socket(server.url.origin))),
      encode,
      image: async (id) => new File([await (await image(id)).blob()], id),
      sharing: () => Promise.resolve(unshared),
      share: () => Promise.resolve(unshared),
      layout: kept(),
      unsent: kept(),
      images: { read: () => new Map(), write: () => {} },
    };
    this.model = new Model(host);
    this.stop = this.model.start();
  }

  focus(focused: boolean) {
    this.focused = focused;
    this.onFocus();
  }

  /** Loses the connection at once, with whatever was on its way. */
  drop() {
    const { ws } = this;
    if (!ws) throw new Error("not connected");
    const closed = ws.onclose;
    ws.onclose = null;
    ws.onmessage = null;
    ws.close();
    closed?.call(ws, new CloseEvent("close"));
  }

  /** Resolves once `ready` holds, which the test's own deadline bounds. */
  until(ready: (state: State) => boolean) {
    return new Promise<void>((done) => {
      const check = () => {
        if (!ready(this.model.state)) return;
        unsubscribe();
        done();
      };
      const unsubscribe = this.model.subscribe(check);
      check();
    });
  }

  /**
   * Sends a draft in a new folder called `name`, with `prompt`, on `settings`
   * by ID over the first model `agent` offers.
   */
  async draft(
    name: string,
    prompt: string,
    agent: string,
    settings: Record<string, string> = {},
  ) {
    const folder = join(home, name);
    mkdirSync(folder);
    await this.model.addWorkspace(folder, null);
    const { route } = this.model.state;
    if (route.kind !== "draft") throw new Error("expected a draft");
    this.model.editDraft(route.id, { text: prompt });
    const offer = () => this.model.state.offers.get(agent);
    await this.until(() => offer()?.state === "offered");
    const models = offer();
    const first = models?.state === "offered" ? models.models[0]?.id : "";
    this.model.chooseModel(route.id, agent, settings["model"] ?? first ?? "");
    if (settings["effort"] !== undefined) {
      this.model.chooseEffort(route.id, settings["effort"]);
    }
    await this.model.submitDraft(route.id);
    return folder;
  }

  /** Starts a session as `draft` does, and returns it with its folder. */
  async start(
    name: string,
    prompt: string,
    agent = "ox",
    settings: Record<string, string> = {},
  ) {
    const folder = await this.draft(name, prompt, agent, settings);
    const shown = this.model.state.route;
    if (shown.kind !== "session") throw new Error("expected a session");
    return { id: shown.id, folder };
  }

  get watched() {
    return this.model.state.server?.watched;
  }
}

function socket(origin: string) {
  const url = new URL(socketPath, server.url);
  url.protocol = "ws:";
  // Bun's WebSocket takes headers, which the DOM's type does not know.
  const options = { headers: { Origin: origin } } as unknown as string[];
  return new WebSocket(url, options);
}

function image(id: string, host = server.url.host) {
  const url = new URL(`${imagePath}/${id}`, server.url);
  return fetch(url, { headers: { Host: host } });
}

function shown(entries: readonly Entry[] | undefined) {
  return entries?.map((entry) =>
    "text" in entry ? [entry.kind, entry.text] : [entry.kind],
  );
}

const settled = (id: string) => (state: State) =>
  state.server?.watched?.id === id &&
  state.server.watched.phase === "ready" &&
  state.server.watched.entries.at(-1)?.kind === "end";

test("a draft becomes a session whose conversation, settings, and life the page controls", async () => {
  const page = new Page();
  await page.until(({ link }) => link === "open");
  const agents = page.model.state.server?.agents.map(({ id }) => id);
  expect(agents).toEqual(["ox", "claude"]);
  const picked = { model: "test/reflect", effort: "high" };
  const { id, folder } = await page.start("work", "Hello", "ox", picked);
  await page.until(settled(id));
  expect(page.watched).toMatchObject({
    agent: "ox",
    origin: folder,
    cwd: folder,
    title: "Hello",
  });
  const turn = [["user", "Hello"], ["agent", "Hello"], ["end"]];
  expect(shown(page.watched?.entries)).toEqual(turn);
  expect(page.watched?.settings).toMatchObject([
    { id: "model", value: "test/reflect" },
    { id: "effort", value: "high" },
  ]);

  await page.model.configure(id, "model", "test/fixture");
  expect(page.model.state.dialog).toBeNull();
  await page.until(
    ({ server }) => server?.watched?.settings[0]?.value === "test/fixture",
  );
  expect(page.watched?.settings).toHaveLength(1);

  await page.model.renameSession(id, "Greeting");
  await page.until((state) => state.server?.watched?.title === "Greeting");

  // Another page finds it all, and a parked session takes a prompt.
  await page.model.archive(id);
  await page.until((state) => state.server?.watched?.phase === "stored");
  await page.model.unarchive(id);
  const other = new Page();
  await other.until(({ link }) => link === "open");
  other.model.navigate({ kind: "session", id });
  await other.until((state) => state.server?.watched?.id === id);
  expect(shown(other.watched?.entries)).toEqual(turn);
  expect(other.watched?.title).toBe("Greeting");
  other.model.compose(id, { text: "Again" });
  await other.model.send(id);
  await page.until(
    (state) =>
      settled(id)(state) && state.server?.watched?.entries.length === 6,
  );
  expect(shown(page.watched?.entries)?.slice(3)).toEqual([
    ["user", "Again"],
    ["agent", "Again"],
    ["end"],
  ]);

  await page.model.archive(id);
  await other.until((state) => state.server?.watched?.archived === true);

  await page.model.deleteSession(id);
  await other.until(({ route }) => route.kind === "none");
  expect(page.model.state.server?.sessions.has(id)).toBe(false);
  expect(page.model.state.dialog).toBeNull();
  page.stop();
  other.stop();
});

/** What `page` shows as recorded, without which prompts it saw waiting. */
function recorded(page: Page) {
  return (page.watched?.entries ?? []).map((entry) => ({
    ...entry,
    prompt: undefined,
  }));
}

test("a long conversation opens at its end, and the rest comes when asked for", async () => {
  const page = new Page();
  await page.until(({ link }) => link === "open");
  const { id } = await page.start("long", "0");
  // Each turn is three entries: together one more than a page opens with.
  for (let turn = 1; turn <= 11; turn += 1) {
    await page.until(
      (state) =>
        settled(id)(state) &&
        state.server?.watched?.entries.length === 3 * turn,
    );
    if (turn === 11) break;
    page.model.compose(id, { text: `${turn}` });
    await page.model.send(id);
  }
  const other = new Page();
  await other.until(({ link }) => link === "open");
  other.model.navigate({ kind: "session", id });
  await other.until((state) => state.server?.watched?.id === id);
  expect(recorded(other)).toEqual(recorded(page).slice(1));
  // Losing the connection, before or after asking, is no failure to tell of.
  const asked = other.model.readEarlier();
  other.drop();
  await asked;
  await other.model.readEarlier();
  expect(other.model.state.dialog).toBeNull();
  expect(other.watched?.entries).toHaveLength(32);
  // Connected again, it has what it had, and what was said meanwhile.
  await other.until(({ link }) => link === "connecting");
  page.model.compose(id, { text: "12" });
  await page.model.send(id);
  await other.until(({ server }) => server?.watched?.entries.at(-1)?.id === 35);
  expect(other.watched?.entries).toHaveLength(35);
  expect(other.model.state.server?.resets).toBe(1);
  // A find has what the page has yet to read, such as the first prompt.
  expect(other.watched?.entries[0]?.id).toBeGreaterThan(0);
  other.model.startFind(id, null);
  other.model.findFor("0");
  await other.until(({ find }) => find?.answer?.text === "0");
  const hits = other.model.state.find?.answer?.hits;
  expect(hits?.at(-1)).toEqual({ entry: 0, count: 1 });
  other.model.endFind();
  // Asked for twice at once, as scrolling does, it comes once.
  await Promise.all([other.model.readEarlier(), other.model.readEarlier()]);
  expect(recorded(other)).toEqual(recorded(page));
  await other.model.readEarlier();
  expect(other.model.state.dialog).toBeNull();
  page.stop();
  other.stop();
});

test("a working session shows its steers and stops on request", async () => {
  const page = new Page();
  await page.until(({ link }) => link === "open");
  const { id } = await page.start("steered", "hold");
  await page.until(
    (state) => state.server?.watched?.entries.at(-1)?.kind === "agent",
  );
  page.model.compose(id, { text: "Skip it" });
  await page.model.send(id);
  await page.until((state) => state.server?.watched?.waiting.length === 1);
  expect(page.watched?.waiting).toMatchObject([
    { message: { from: "User", text: "Skip it", images: [] }, queued: false },
  ]);
  await page.model.cancel(id);
  await page.until((state) => state.server?.watched?.phase === "ready");
  expect(page.model.state.dialog).toBeNull();
  expect(shown(page.watched?.entries)).toEqual([
    ["user", "hold"],
    ["agent", "hold"],
    ["notice", "Interrupted"],
  ]);
  page.stop();
});

test("a setting chosen during a turn shows on every page and applies after it", async () => {
  const page = new Page();
  await page.until(({ link }) => link === "open");
  const { id } = await page.start("changed", "hold");
  await page.until((state) => state.server?.watched?.phase === "running");
  const other = new Page();
  await other.until(({ link }) => link === "open");
  other.model.navigate({ kind: "session", id });
  await other.until((state) => state.server?.watched?.id === id);

  await page.model.configure(id, "model", "test/reflect");
  page.model.compose(id, { text: "Next" });
  await page.model.send(id);
  await other.until((state) => state.server?.watched?.waiting.length === 1);
  expect(other.watched).toMatchObject({
    phase: "running",
    settings: [{ value: "test/fixture" }],
    pending: { model: "test/reflect" },
  });
  await other.model.cancel(id);
  await page.until(
    ({ server }) => server?.watched?.settings[0]?.value === "test/reflect",
  );
  expect(page.watched).toMatchObject({ pending: {}, refused: null });
  page.stop();
  other.stop();
});

test("a queued prompt can change, with its images, until its turn begins", async () => {
  const page = new Page();
  await page.until(({ link }) => link === "open");
  const { id, folder } = await page.start("queued", "Hello");
  await page.until(settled(id));
  // Ends once told to.
  await Bun.write(join(folder, "events"), "");
  await Bun.write(join(folder, "answer"), "");
  page.model.compose(id, { text: "inspect" });
  await page.model.send(id);
  await page.until((state) => state.server?.watched?.phase === "running");
  const queue = async (text: string, images: File[] = []) => {
    page.model.compose(id, { text, images });
    await page.model.send(id, "queue");
  };
  await queue("One", [png(8), png(9)]);
  await queue("Two");
  await queue("Three");
  await page.until(({ server }) => server?.watched?.waiting.length === 3);
  const [one, two] = page.watched?.waiting ?? [];
  if (!one || !two) throw new Error("expected queued prompts");

  page.model.compose(id, { text: "Unfinished" });
  await page.model.editPrompt(id, one);
  const kept = page.model.state.editing.get(id)?.images.slice(1) ?? [];
  page.model.revise(id, { text: "First", images: kept });
  await page.model.saveEdit(id);
  await page.model.removePrompt(id, two.id);
  await page.until(({ server }) => server?.watched?.waiting.length === 2);
  expect(page.model.state.composing.get(id)?.text).toBe("Unfinished");

  await Bun.write(join(folder, "finish"), "");
  await page.until(
    (state) =>
      settled(id)(state) && state.server?.watched?.entries.length === 11,
  );
  expect(shown(page.watched?.entries)?.slice(3)).toEqual([
    ["user", "inspect"],
    ["end"],
    ["user", "First"],
    ["agent", "First"],
    ["end"],
    ["user", "Three"],
    ["agent", "Three"],
    ["end"],
  ]);
  const first = page.watched?.entries[5];
  const sent = first?.kind === "user" ? first.images : [];
  expect(sent).toHaveLength(1);
  expect(await (await image(sent[0]?.id ?? "")).bytes()).toHaveLength(9);
  page.stop();
});

/** Asks the tool server oxd gave the scripted agent in `folder`. */
async function ask(folder: string, method: string, params: object) {
  const tools = (await Bun.file(join(folder, "tools")).json()) as ToolServer;
  return askTools(tools, method, params);
}

/** Calls the tool `name`, as the call `call_<name>`, and returns its result. */
function callTool(folder: string, name: string, input: object) {
  const _meta = { "ox/callId": `call_${name}` };
  return ask(folder, "tools/call", { name, arguments: input, _meta });
}

test("the page knows how to show every tool agents have, and no other", async () => {
  const page = new Page();
  await page.until(({ link }) => link === "open");
  const { id, folder } = await page.start("tools", "Hello");
  await page.until(settled(id));
  const { result } = (await ask(folder, "tools/list", {})) as {
    result: { tools: { name: string }[] };
  };
  expect(result.tools.map(({ name }) => name)).toEqual(toolNames);
  page.stop();
});

test("the settings save an MCP server once it works", async () => {
  const page = new Page();
  await page.until(({ link }) => link === "open");
  page.model.showSettings();
  const servers = () => page.model.state.settings?.servers;
  await page.until(() => servers()?.saved != null);
  const draft = { name: "probe", command: "absent", args: [], env: {} };
  expect(await page.model.saveMcpServer(null, draft)).toContain("absent");
  const fixture = join(crates, "oxd/tests/fixtures/mcp/server");
  const works = {
    ...draft,
    command: "sh",
    args: [fixture],
    env: { TOKEN: "red" },
  };
  expect(await page.model.saveMcpServer(null, works)).toBeNull();
  await page.model.switchMcpServer("probe", false);
  expect(servers()?.saved).toEqual([{ ...works, env: ["TOKEN"], on: false }]);
  await page.model.removeMcpServer("probe");
  expect(servers()).toEqual({ saved: [], changing: false, error: null });
  page.stop();
});

test("in Manual a call waits for an answer, which every page sees", async () => {
  const page = new Page();
  await page.until(({ link }) => link === "open");
  const { id, folder } = await page.start("asking", "Hello");
  await page.until(settled(id));
  expect(page.watched).toMatchObject({ mode: "yolo", approvals: [] });
  await page.model.setMode(id, "manual");
  expect(page.watched?.mode).toBe("manual");
  const file = join(folder, "new.txt");
  const write = { path: "new.txt", content: "one\ntwo" };
  const call = { id: "call_write", name: "write", arguments: write };
  await Bun.write(
    join(folder, "events"),
    `${JSON.stringify({ Call: call })}\n`,
  );
  page.model.compose(id, { text: "wait" });
  await page.model.send(id);
  const calls = ({ server }: State) =>
    server?.watched?.entries.filter((entry) => entry.kind === "tool") ?? [];
  await page.until((state) => calls(state).length === 1);

  const asked = (state: State) => state.server?.watched?.asking === true;
  const denied = callTool(folder, "write", write);
  await page.until(asked);
  const [approval] = page.watched?.approvals ?? [];
  expect(calls(page.model.state)[0]?.call).toBe("call_write");
  expect(approval).toMatchObject({
    call: "call_write",
    tool: "write",
    path: file,
    input: write,
  });
  const other = new Page();
  await other.until(({ link }) => link === "open");
  other.model.navigate({ kind: "session", id });
  await other.until((state) => state.server?.watched?.id === id);
  expect(other.watched?.approvals).toEqual(page.watched?.approvals);
  await other.model.deny(id, approval?.id ?? "", "Not yet");
  await page.until((state) => !asked(state));
  expect(page.watched?.approvals).toEqual([]);
  expect(JSON.stringify(await denied)).toContain("denied this call: Not yet");

  const allowed = callTool(folder, "write", write);
  await page.until(asked);
  await page.model.allow(id, page.watched?.approvals[0]?.id ?? "");
  await allowed;
  expect(await Bun.file(file).text()).toBe("one\ntwo");
  const [first] = calls(page.model.state);
  const key = first ? callKey(first) : "";
  const written = { type: "written", path: file, created: true } as const;
  const did = ({ server }: State) => server?.watched?.outputs.get(key);
  await page.until((state) => did(state) !== undefined);
  expect(did(page.model.state)).toEqual(written);
  // A page that comes later gets it with the history.
  const late = new Page();
  await late.until(({ link }) => link === "open");
  late.model.navigate({ kind: "session", id });
  await late.until((state) => state.server?.watched?.id === id);
  expect(did(late.model.state)).toEqual(written);
  late.stop();
  page.stop();
  other.stop();
});

test("a turn's end is unread on every page until the user sees it on one", async () => {
  const [page, other] = [new Page(), new Page()];
  await page.until(({ link }) => link === "open");
  other.focus(false);
  await other.until(({ link }) => link === "open");
  const { id } = await page.start("unread", "Hello", "claude");
  await page.until(settled(id));
  const unread = ({ server }: State) => server?.sessions.get(id)?.unread;
  await page.until((state) => unread(state) === null);

  page.focus(false);
  page.model.compose(id, { text: "Again" });
  await page.model.send(id);
  await page.until((state) => unread(state) !== null);
  const ended = unread(page.model.state);
  await other.until((state) => unread(state) === ended);
  expect([...other.notices]).toEqual([[`unread:${ended}`, "Turn ended"]]);
  expect([...page.notices]).toEqual([...other.notices]);
  page.focus(true);
  await other.until((state) => unread(state) === null);
  expect(other.notices.size).toBe(0);
  page.stop();
  other.stop();
});

test("a child nests under its parent, and each shows the other’s messages", async () => {
  const page = new Page();
  await page.until(({ link }) => link === "open");
  // A turn that ends with its answer to the child's report.
  const { id, folder } = await page.start("family", "wait");
  await page.until((state) => state.server?.watched?.phase === "running");
  // The user allows its model in the settings first.
  page.model.showSettings();
  const offered = ({ settings, offers }: State) =>
    settings?.chosen.children.saved
      ? rowsOf(settings.chosen.children, offers.get("ox"), "ox").find(
          ({ model }) => model.id === "test/reflect",
        )
      : undefined;
  await page.until((state) => offered(state) !== undefined);
  const model = offered(page.model.state)?.model;
  if (model === undefined) throw new Error("Ox offers no test/reflect");
  await page.model.toggleModel("children", model);
  for (const { value } of model.efforts)
    if (value !== "low")
      await page.model.toggleEffort("children", model, value);
  page.model.showSettings();
  await page.until(({ settings }) => !!settings?.chosen.children.saved);
  const low = { ...model, efforts: [{ value: "low", name: "Low" }] };
  expect(page.model.state.settings?.chosen.children.saved).toEqual([low]);
  page.model.closeSettings();
  const child = {
    name: "tests",
    message: "Run",
    harness: "ox",
    settings: { model: "test/reflect", effort: "low" },
  };
  await callTool(folder, "create_session", child);

  await page.until(settled(id));
  expect(page.watched?.entries[1]).toMatchObject({
    kind: "message",
    from: "tests",
  });
  const sessions = [...(page.model.state.server?.sessions.values() ?? [])];
  const started = sessions.find(({ parent }) => parent === id);
  expect(started).toMatchObject({ label: "tests" });
  page.model.navigate({ kind: "session", id: started?.id ?? "" });
  await page.until(settled(started?.id ?? ""));
  expect(page.watched?.entries[0]).toEqual({
    id: 0,
    kind: "message",
    from: "family-1",
    text: "Run",
  });
  page.stop();
});

test("the models chosen for sessions outlast the page, apart from those for children", async () => {
  const page = new Page();
  await page.until(({ link }) => link === "open");
  const open = async () => {
    page.model.showSettings();
    await page.until(({ settings }) => !!settings?.chosen.sessions.saved);
  };
  await open();
  const model = { harness: "ox", id: "chosen", name: "Chosen", efforts: [] };
  await page.model.toggleModel("sessions", model);
  const again = new Page();
  await again.until(({ link }) => link === "open");
  expect(again.model.state.server?.chosen).toEqual([model]);
  again.model.showSettings();
  await again.until(({ settings }) => !!settings?.chosen.children.saved);
  expect(again.model.state.settings?.chosen.children.saved).not.toContainEqual(
    model,
  );
  // The other tests pick from every model.
  await page.model.toggleModel("sessions", model);
  await open();
  expect(page.model.state.server?.chosen).toEqual([]);
  again.stop();
  page.stop();
});

test("unpairing the devices replaces the code Settings show", async () => {
  const page = new Page();
  await page.until(({ link }) => link === "open");
  const code = () => {
    const pairing = page.model.state.settings?.pairing;
    return pairing?.state === "read" ? pairing.code : undefined;
  };
  page.model.showSettings();
  await page.until(() => code() !== undefined);
  const old = code();
  expect(old).toStartWith("ox://");
  await page.model.unpairDevices();
  const replaced = code();
  expect(replaced).toStartWith("ox://");
  expect(replaced).not.toBe(old);
  page.model.closeSettings();
  page.model.showSettings();
  await page.until(() => code() !== undefined);
  expect(code()).toBe(replaced);
  page.stop();
});

test("Settings say whether oxd has a key to search the web with", async () => {
  const page = new Page();
  await page.until(({ link }) => link === "open");
  page.model.showSettings();
  await page.until(({ settings }) => settings?.searchKey.saved === false);
  await page.model.removeSearchKey();
  expect(page.model.state.settings?.searchKey).toEqual({
    saved: false,
    saving: false,
    error: null,
  });
  page.stop();
});

test("a session whose agent moves it stays where it started", async () => {
  const page = new Page();
  await page.until(({ link }) => link === "open");
  const { id, folder } = await page.start("moving", "wait");
  await page.until((state) => state.server?.watched?.phase === "running");
  mkdirSync(join(folder, "checkout"));
  await callTool(folder, "set_directory", { directory: "checkout" });
  const cwd = join(folder, "checkout");
  await page.until(({ server }) => server?.watched?.cwd === cwd);
  expect(page.watched).toMatchObject({ id, origin: folder });
  page.stop();
});

test("the page shows what an agent changes in its checkout, and how", async () => {
  const page = new Page();
  await page.until(({ link }) => link === "open");
  const { folder } = await page.start("committing", "wait");
  await page.until((state) => state.server?.watched?.phase === "running");
  const git = (...args: string[]) => {
    const as = ["-c", "user.name=a", "-c", "user.email=a@example.com"];
    const run = Bun.spawnSync(
      ["git", ...as, "-c", "commit.gpgsign=false", ...args],
      { cwd: folder },
    );
    if (!run.success) throw new Error(String(run.stderr));
  };
  git("init", "--quiet", "--initial-branch=main");
  git("commit", "--quiet", "--allow-empty", "--message=Start");
  git("worktree", "add", "--quiet", "../committing-fix");
  const fix = `${folder}-fix`;
  await callTool(folder, "set_directory", { directory: fix });
  const checkout = ({ server }: State) =>
    server ? placeOf(server.repositories, fix)?.checkout : undefined;
  await page.until((state) => checkout(state)?.changed === false);
  await callTool(folder, "write", { path: "a.txt", content: "red\n" });
  await page.until((state) => checkout(state)?.changed === true);
  const files = await page.model.listChanges(fix, "uncommitted");
  const file = {
    path: "a.txt",
    from: null,
    change: "added",
    lines: { added: 1, removed: 0 },
  } as const;
  expect(files).toEqual({ value: [file] });
  expect(await page.model.readDiff(fix, "uncommitted", file)).toEqual({
    value: { hunks: [{ old: 0, new: 1, lines: ["+red"] }], cut: false },
  });
  expect(await page.model.listChanges(home, "branch")).toEqual({
    error: "not in a Git repository",
  });
  page.stop();
});

test("the page browses a session's files, and says why one can't be shown", async () => {
  const page = new Page();
  await page.until(({ link }) => link === "open");
  const { folder } = await page.start("browsing", "Hello");
  mkdirSync(join(folder, "src"));
  writeFileSync(join(folder, "src/a.ts"), "export const a = 1;\n");
  const image = Uint8Array.fromHex("89504e470d0a1a0a00");
  writeFileSync(join(folder, "a.png"), image);
  const { model } = page;
  const listed = await model.listFolder(join(folder, "src"));
  expect(listed).toEqual({ value: [{ name: "a.ts", folder: false }] });
  expect(await model.readFile(join(folder, "src/a.ts"))).toEqual({
    value: { text: "export const a = 1;\n" },
  });
  expect(await model.readFile(join(folder, "a.png"))).toEqual({
    value: { image: image.toBase64() },
  });
  const gone = join(folder, "gone");
  for (const answer of [model.readFile(gone), model.listFolder(gone)]) {
    const { error } = (await answer) as { error: string };
    expect(error).toContain(gone);
  }
  page.stop();
});

test("the page lists the skills of a folder, and keeps a command that names none", async () => {
  const page = new Page();
  await page.until(({ link }) => link === "open");
  const { id, folder } = await page.start("skilled", "Hello");
  await page.until(settled(id));
  await Bun.write(
    join(folder, ".ox/skills/ship/SKILL.md"),
    "---\ndescription: Release it\nargument-hint: '[version]'\n---\nShip it.",
  );
  const skill = { name: "ship", description: "Release it", hint: "[version]" };
  expect(await page.model.listSkills(folder)).toEqual({
    state: "listed",
    skills: [skill],
  });

  page.model.compose(id, { text: "/shp" });
  await page.model.send(id);
  const { errors, composing } = page.model.state;
  expect(errors.get(id)).toContain("shp");
  expect(composing.get(id)?.text).toBe("/shp");
  page.model.compose(id, { text: "/ship 2" });
  await page.model.send(id);
  await page.until(
    (state) =>
      settled(id)(state) && state.server?.watched?.entries.length === 6,
  );
  expect(shown(page.watched?.entries)?.[3]).toEqual(["user", "/ship 2"]);
  page.stop();
});

test("a session whose agent fails to start says why and leaves its draft", async () => {
  const page = new Page();
  await page.until(({ link }) => link === "open");
  const folder = await page.draft("startup", "Hello", "ox");
  const { errors, drafts, server } = page.model.state;
  expect([...errors.values()]).toEqual([
    "Ox exited during startup: Code(1) fixture startup failed",
  ]);
  expect([...drafts.values()]).toMatchObject([
    { cwd: folder, text: "Hello", pending: false },
  ]);
  const cwds = [...(server?.sessions.values() ?? [])].map(({ cwd }) => cwd);
  expect(cwds).not.toContain(folder);
  page.stop();
});

test("the page reconnects to a restarted oxd and shows its session again", async () => {
  const page = new Page();
  await page.until(({ link }) => link === "open");
  const { id } = await page.start("restart", "Hello");
  await page.until(settled(id));
  oxd.kill();
  await page.until(({ link }) => link === "connecting");
  await oxd.exited;
  oxd = start();
  await page.until(({ server }) => server?.watched?.id === id);
  expect(shown(page.watched?.entries)?.[0]).toEqual(["user", "Hello"]);
  page.stop();
});

/** A PNG file of `size` bytes, as far as oxd looks. */
function png(size: number) {
  const signature = "\x89PNG\r\n\x1a\n";
  const bytes = new Uint8Array(size).fill(1);
  bytes.set(Uint8Array.from(signature, (each) => each.charCodeAt(0)));
  return new File([bytes], "image.png");
}

test("images as large as a prompt takes reach every page, and larger ones stay unsent", async () => {
  const page = new Page();
  await page.until(({ link }) => link === "open");
  const { id } = await page.start("pictured", "Hello");
  await page.until(settled(id));
  await page.model.archive(id);
  await page.until(({ server }) => server?.watched?.phase === "stored");
  await page.model.unarchive(id);
  // The scripted agent would be slow to read as much.
  breakAgent();
  const images = [png(8), png(imagesLimit - 8)];
  page.model.compose(id, { images });
  await page.model.send(id);
  expect(page.model.state.errors.size).toBe(0);
  const other = new Page();
  await other.until(({ link }) => link === "open");
  other.model.navigate({ kind: "session", id });
  await other.until(({ server }) => server?.watched?.waiting.length === 1);
  mendAgent();
  const sent = other.watched?.waiting[0]?.message.images ?? [];
  const read = await Promise.all(sent.map(({ id }) => image(id)));
  for (const [index, file] of images.entries()) {
    expect(read[index]?.headers.get("Content-Type")).toBe("image/png");
    expect(await read[index]?.bytes()).toEqual(await file.bytes());
  }
  expect((await image("unknown")).status).toBe(404);

  page.model.compose(id, { images: [...images, png(8)] });
  await page.model.send(id);
  expect(page.model.state.link).toBe("open");
  expect(page.model.state.errors.get(id)).toBeDefined();
  expect(page.model.state.composing.get(id)?.images).toHaveLength(3);
  page.stop();
  other.stop();
});

test("a prompt to continue after a restart waits as Ox’s", async () => {
  const page = new Page();
  await page.until(({ link }) => link === "open");
  const { id } = await page.start("continued", "hold");
  await page.until(
    ({ server }) => server?.watched?.entries.at(-1)?.kind === "agent",
  );
  oxd.kill();
  await page.until(({ link }) => link === "connecting");
  await oxd.exited;
  breakAgent();
  oxd = start();
  await page.until(({ server }) => server?.watched?.waiting.length === 1);
  mendAgent();
  expect(page.watched?.id).toBe(id);
  expect(page.watched?.waiting[0]?.message.from).toBe("Ox");
  page.stop();
});

test("a page shows a session's commands, stops one and shows its end", async () => {
  const page = new Page();
  await page.until(({ link }) => link === "open");
  const { id, folder } = await page.start("commands", "wait");
  await page.until((state) => state.server?.watched?.phase === "running");
  await callTool(folder, "shell", {
    command: "echo serving; sleep 1000; true",
    description: "Serve",
    background: true,
  });
  await page.until(
    ({ server }) => server?.watched?.processes[0]?.state === "background",
  );
  expect(page.watched?.processStarts).toHaveLength(1);
  const process = page.watched?.processes[0]?.id ?? "";
  await page.model.stopProcess(id, process);
  await page.until(
    ({ server }) => typeof server?.watched?.processes[0]?.state === "object",
  );
  expect(page.watched?.processes[0]).toMatchObject({
    description: "Serve",
    state: { ended: { exit: { signal: 15 }, stopped: true } },
  });
  expect(page.watched?.processStarts).toEqual([]);
  await page.until(
    ({ server }) =>
      server?.watched?.entries.some(
        (entry) =>
          entry.kind === "ended" &&
          entry.description === "Serve" &&
          entry.stopped,
      ) === true,
  );
  page.stop();
});

test("a page shows a session's jobs and deletes one", async () => {
  const page = new Page();
  await page.until(({ link }) => link === "open");
  const { id, folder } = await page.start("scheduled", "wait");
  await page.until((state) => state.server?.watched?.phase === "running");
  await callTool(folder, "cron", {
    action: "create",
    schedule: "0 0 1 1 *",
    command: "true",
    description: "Greet the year",
  });
  const jobs = ({ server }: State) => server?.sessions.get(id)?.jobs ?? [];
  await page.until((state) => jobs(state).length === 1);
  const [job] = jobs(page.model.state);
  expect(job).toMatchObject({
    description: "Greet the year",
    schedule: "0 0 1 1 *",
    running: null,
    last: null,
  });
  await page.model.deleteJob(id, job?.id ?? 0);
  await page.until((state) => jobs(state).length === 0);
  expect(page.model.state.dialog).toBeNull();
  page.stop();
});

test("pages share the workspaces, each at the real path of a folder that exists", async () => {
  const page = new Page();
  const other = new Page();
  await page.until(({ link }) => link === "open");
  await other.until(({ link }) => link === "open");
  const real = join(home, "real");
  mkdirSync(real);
  symlinkSync(real, join(home, "link"));
  await page.model.addWorkspace(`${join(home, "link")}/`, null);
  await page.model.addWorkspace(real, null);
  const at = ({ server }: State) =>
    server?.workspaces.filter(({ path }) => path === real);
  expect(at(page.model.state)).toEqual([{ path: real, name: null }]);
  await page.model.renameWorkspace(real, "Real");
  await other.until((state) => at(state)?.[0]?.name === "Real");
  await page.model.removeWorkspace(real);
  await other.until((state) => at(state)?.length === 0);

  const missing = join(home, "missing");
  await page.model.addWorkspace(missing, null);
  expect(page.model.state.dialog).toMatchObject({
    title: "Can’t Add Workspace",
    message: `${missing} is not a directory`,
  });
  page.stop();
  other.stop();
});

test("another site’s page cannot reach oxd", async () => {
  const refused = socket("http://example.com");
  const opened = await new Promise<boolean>((done) => {
    refused.onopen = () => done(true);
    refused.onclose = () => done(false);
  });
  expect(opened).toBeFalse();
  expect((await image("any", "example.com")).status).toBe(403);
});

test("the page opens at the address shared, by that name alone, until it is not", async () => {
  // A page on another server, so that a restart leaves the other tests alone.
  const start = () => startServer({ state: env.OX_STATE_DIR, page, port: 0 });
  const post = (url: URL, path: string, body: string, host = url.host) =>
    fetch(new URL(path, url), {
      method: "POST",
      headers: { Host: host, Origin: `http://${host}` },
      body,
    });
  const read = async (url: URL) =>
    (await (await fetch(new URL(sharingPath, url))).json()) as Sharing;
  const open = ({ url }: Sharing) => {
    if (url === null) throw new Error("not shared");
    return new URL(url);
  };

  let ox = start();
  expect(await read(ox.url)).toMatchObject({ address: null, url: null });
  await post(ox.url, sharingPath, "::1");
  const shared = open(await read(ox.url));
  expect(await read(shared)).toMatchObject({ address: "::1" });
  const misnamed = await post(shared, sharingPath, "", ox.url.host);
  expect(misnamed.status).toBe(403);
  const other = await fetch(new URL(sharingPath, ox.url), {
    method: "POST",
    headers: { Origin: "http://example.com" },
  });
  expect(other.status).toBe(403);

  await ox.stop();
  ox = start();
  const again = open(await read(ox.url));
  expect(await read(again)).toMatchObject({ address: "::1" });

  // An address this computer lacks, as of a VPN not connected.
  await post(ox.url, sharingPath, "192.0.2.1");
  expect(await read(ox.url)).toMatchObject({ address: "192.0.2.1", url: null });
  await expect(read(again)).rejects.toThrow();
  await post(ox.url, sharingPath, "");
  expect(await read(ox.url)).toMatchObject({ address: null, url: null });
  await ox.stop();
});
