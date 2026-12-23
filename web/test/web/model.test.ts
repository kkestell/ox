import { expect, test } from "bun:test";
import {
  type Agent,
  type Command,
  type SessionEvent,
  type SessionPhase,
  type SessionSummary,
  type Snapshot,
} from "../../src/web/session";
import {
  type ConnectionEvents,
  type Host,
  Model,
  sendable,
  type Stored,
} from "../../src/web/model";
import { offerOf, settingsOf } from "../../src/web/offer";
import type { Model as Offered, Setting } from "../../src/web/urd";

const work = "/work/app";

const defaults: readonly Setting[] = [
  {
    id: "model",
    name: "Model",
    value: "small",
    choices: [
      { value: "small", name: "Small" },
      { value: "plain", name: "Plain" },
    ],
  },
];

const agent: Agent = { id: "test", name: "Test" };
const pi: Agent = { id: "pi", name: "Pi" };

const offered = (id: string, ...efforts: string[]): Offered => ({
  id,
  name: id,
  efforts: efforts.map((value) => ({ value, name: value })),
});
const models = [
  offered("small", "low", "high"),
  offered("deep", "medium", "high"),
  offered("plain"),
];

function summary(id: string, phase: SessionPhase = "stored"): SessionSummary {
  return {
    id,
    agent: "test",
    cwd: work,
    title: null,
    updatedAt: 1,
    phase,
    failure: null,
    parent: null,
    label: null,
    archived: false,
    stopped: false,
    mode: "manual",
    asking: false,
    processStarts: [],
    settings: defaults,
  };
}

function snapshot(...sessions: SessionSummary[]): Snapshot {
  return {
    type: "snapshot",
    agents: [agent],
    workspaces: [work],
    sessions,
  };
}

/** A value in browser storage, which can refuse to be read or written. */
class Kept implements Stored {
  constructor(
    public value: string | null = null,
    public readable = true,
    public writable = true,
  ) {}

  read() {
    return this.readable ? this.value : undefined;
  }

  write(value: string | null) {
    if (!this.writable) return false;
    this.value = value;
    return true;
  }
}

/** A command the model sent, which the test answers. */
type Sent = {
  command: Command;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
};

/** A browser page running the model against a server the test plays. */
class Page {
  path: string;
  reloads = 0;
  readonly sent: Sent[] = [];
  readonly model: Model;
  private events: ConnectionEvents | undefined;
  private onNavigate = () => {};

  constructor(
    path = "/",
    readonly reloadedFor = new Kept(),
    readonly layout = new Kept(),
  ) {
    this.path = path;
    const host: Host = {
      path: () => this.path,
      push: (next) => {
        this.path = next;
      },
      onNavigate: (listener) => {
        this.onNavigate = listener;
        return () => {};
      },
      connect: (events) => {
        this.events = events;
        return {
          send: (command) =>
            new Promise((resolve, reject) => {
              this.sent.push({
                command,
                resolve: resolve as (value: unknown) => void,
                reject,
              });
            }),
          close: () => {},
        };
      },
      layout,
      reloadedFor,
      reload: () => {
        this.reloads += 1;
      },
    };
    this.model = new Model(host);
    this.model.start();
  }

  get state() {
    return this.model.state;
  }

  /** Connects, receiving `first` as the snapshot. */
  connect(first: Snapshot) {
    this.link().onLink("open");
    this.link().onMessage(first);
  }

  disconnect() {
    this.link().onLink("connecting");
  }

  emit(event: SessionEvent) {
    this.link().onMessage(event);
  }

  incompatible(reason = "other protocol") {
    this.link().onIncompatible(reason);
  }

  /** Moves through history to `path`, as Back does. */
  back(path: string) {
    this.path = path;
    this.onNavigate();
  }

  /** The commands sent so far, oldest first. */
  commands() {
    return this.sent.map(({ command }) => command);
  }

  /** The latest command of `type`. */
  last(type: Command["type"]) {
    const sent = this.sent.findLast(({ command }) => command.type === type);
    if (!sent) throw new Error(`No ${type} was sent`);
    return sent;
  }

  private link() {
    if (!this.events) throw new Error("The page has not connected");
    return this.events;
  }
}

const watch = (session: string | null): Command => ({
  type: "session.watch",
  session,
});

test("leaving a session releases its watch, even for an address nothing is listed at", () => {
  const page = new Page("/session/a");
  page.connect(snapshot(summary("a", "ready"), summary("b", "ready")));
  page.model.navigate({ kind: "session", id: "b" });
  // A restarted server no longer lists a.
  page.disconnect();
  page.connect(snapshot(summary("b", "ready")));
  page.back("/session/a");
  expect(page.commands()).toEqual([
    watch("a"),
    watch("b"),
    watch("b"),
    watch(null),
  ]);
  // Listed again, it is watched.
  page.emit({ type: "session", session: summary("a") });
  page.emit({ type: "session", session: summary("a") });
  expect(page.commands().slice(4)).toEqual([watch("a")]);
});

test("unsent text for a session a snapshot does not list becomes a draft", () => {
  const page = new Page("/session/b");
  page.connect(
    snapshot(summary("a", "ready"), {
      ...summary("b", "ready"),
      cwd: "/work/b",
    }),
  );
  page.model.compose("b", "Background");
  page.model.navigate({ kind: "session", id: "a" });
  page.model.compose("a", "Shown");
  page.disconnect();

  // The server's data was wiped meanwhile.
  page.connect(snapshot());
  expect(
    [...page.state.drafts.values()].map(({ cwd, text }) => [cwd, text]),
  ).toEqual([
    ["/work/b", "Background"],
    [work, "Shown"],
  ]);
  expect(page.state.composing.size).toBe(0);
  // The page showed a, so it shows a's text.
  const shown = page.state.route;
  expect(shown.kind === "draft" && page.state.drafts.get(shown.id)?.text).toBe(
    "Shown",
  );
});

test("a session listed again keeps its unsent text", () => {
  const page = new Page("/session/a");
  page.connect(snapshot(summary("a", "ready")));
  page.model.compose("a", "Keep");
  page.disconnect();
  page.connect(snapshot(summary("a", "ready")));
  expect(page.state.drafts.size).toBe(0);
  expect(page.state.composing.get("a")?.text).toBe("Keep");
});

test("a mismatch leaves unsent text where it was, to copy", () => {
  const page = new Page("/session/a");
  page.connect(snapshot(summary("a", "ready")));
  page.model.compose("a", "Mine");
  page.disconnect();
  page.incompatible();
  expect(page.reloads).toBe(0);
  expect(page.state.link).toBe("stopped");
  expect(page.state.dialog).toMatchObject({ title: "Ur Changed" });
  expect(page.state.composing.get("a")?.text).toBe("Mine");
});

test("the page watches the session its address shows once listed, and again on a reconnect", () => {
  const page = new Page("/session/s1");
  expect(page.commands()).toEqual([]);
  page.connect(snapshot(summary("s1")));
  page.disconnect();
  expect(page.state.watching).toBeNull();
  page.connect(snapshot(summary("s1")));
  expect(page.commands()).toEqual([watch("s1"), watch("s1")]);
});

/** Shows a new draft saying `text`, and returns its id. Its agent has yet to answer. */
function asking(page: Page, text: string) {
  page.model.newDraft(work);
  const { route } = page.state;
  if (route.kind !== "draft") throw new Error("expected a draft");
  page.model.editDraft(route.id, { text });
  return route.id;
}

/** Has the agent last asked offer `models`. */
async function answer(page: Page) {
  page.last("agent.models").resolve({ models });
  // Past every reaction to it.
  await Bun.sleep(0);
}

/** Shows a new draft saying `text`, whose agent has answered, and returns its id. */
async function draft(page: Page, text: string) {
  const id = asking(page, text);
  await answer(page);
  return id;
}

function shown(page: Page, id: string) {
  const found = page.state.drafts.get(id);
  if (found === undefined) throw new Error("expected the draft");
  return found;
}

/** The value of each setting draft `id` will start on. */
function picks(page: Page, id: string) {
  return settingsOf(shown(page, id).offer).map(({ value }) => value);
}

/** The session.create commands sent so far. */
function creates(page: Page) {
  return page.commands().filter(({ type }) => type === "session.create");
}

test("a draft starts a session with its first prompt, and a refused one keeps it", async () => {
  const page = new Page();
  page.connect(snapshot());
  const id = await draft(page, "Fix the bug");
  const refused = page.model.submitDraft(id);
  expect(page.last("session.create").command).toEqual({
    type: "session.create",
    agent: "test",
    cwd: work,
    settings: { model: "small", effort: "low" },
    mode: "yolo",
    text: "Fix the bug",
  });

  // While on its way it cannot change, be discarded, or be sent again.
  page.model.editDraft(id, { text: "Something else" });
  page.model.discardDraft(id);
  void page.model.submitDraft(id);
  expect(creates(page)).toHaveLength(1);

  page.last("session.create").reject(new Error("The agent is busy"));
  await refused;
  expect(page.state.drafts.get(id)).toMatchObject({
    text: "Fix the bug",
    pending: false,
  });
  expect(page.state.dialog).toMatchObject({ message: "The agent is busy" });

  const accepted = page.model.submitDraft(id);
  page.emit({ type: "session", session: summary("s9", "opening") });
  // The draft shows until urd says which session is its own.
  expect(page.state.route).toEqual({ kind: "draft", id });
  page.last("session.create").resolve({ session: "s9" });
  await accepted;
  expect(page.state.drafts.size).toBe(0);
  expect(page.state.route).toEqual({ kind: "session", id: "s9" });
  expect(page.path).toBe("/session/s9");
  expect(page.commands().at(-1)).toEqual(watch("s9"));
});

/** The agents asked what they offer so far. */
function asked(page: Page) {
  return page
    .commands()
    .flatMap((command) =>
      command.type === "agent.models" ? [command.agent] : [],
    );
}

test("a draft waits for its agent to say what it offers, and asks again on request", async () => {
  const page = new Page();
  page.connect(snapshot());
  const id = asking(page, "Go");
  const ready = () => sendable(shown(page, id), page.state.server?.agents);
  expect(shown(page, id).offer).toEqual({ state: "asking" });
  expect(ready()).toBeFalse();
  void page.model.submitDraft(id);
  expect(creates(page)).toEqual([]);

  page.last("agent.models").reject(new Error("Pi has no model"));
  await Bun.sleep(0);
  const failed = { state: "failed", message: "Pi has no model" } as const;
  expect(shown(page, id).offer).toEqual(failed);
  expect(page.state.dialog).toBeNull();
  expect(ready()).toBeFalse();

  page.model.retryModels(id);
  page.model.retryModels(id);
  expect(asked(page)).toEqual(["test", "test"]);
  page.model.editDraft(id, { text: "Go on" });
  await answer(page);
  expect(shown(page, id).text).toBe("Go on");
  expect(picks(page, id)).toEqual(["small", "low"]);
  expect(ready()).toBeTrue();
});

/** A session last run with `model` and `effort`. */
function ran(
  id: string,
  updatedAt: number,
  model: string,
  effort: string,
  change: Partial<SessionSummary> = {},
): SessionSummary {
  const settings = [
    { id: "model", name: "Model", value: model, choices: [] },
    { id: "effort", name: "Effort", value: effort, choices: [] },
  ];
  return { ...summary(id), updatedAt, settings, ...change };
}

test("a draft starts on what the user last ran its agent on, and keeps an effort a model takes", async () => {
  const page = new Page();
  page.connect(
    snapshot(
      ran("a", 2, "deep", "high"),
      ran("b", 1, "small", "low"),
      ran("c", 3, "small", "low", { parent: "a" }),
      ran("d", 4, "small", "low", { agent: "pi" }),
    ),
  );
  const id = await draft(page, "Go");
  expect(picks(page, id)).toEqual(["deep", "high"]);
  page.model.pickSetting(id, "model", "small");
  expect(picks(page, id)).toEqual(["small", "high"]);
  page.model.pickSetting(id, "effort", "low");
  page.model.pickSetting(id, "model", "deep");
  expect(picks(page, id)).toEqual(["deep", "medium"]);
  // One that takes no effort is sent none.
  page.model.pickSetting(id, "model", "plain");
  void page.model.submitDraft(id);
  expect(page.last("session.create").command).toMatchObject({
    settings: { model: "plain" },
  });

  // A model its agent no longer offers gives way to the first.
  page.emit({ type: "session", session: ran("e", 5, "gone", "high") });
  expect(picks(page, await draft(page, "Next"))).toEqual(["small", "high"]);
});

test("a draft takes only the answer of the agent it is on", async () => {
  const page = new Page();
  page.connect({ ...snapshot(), agents: [agent, pi] });
  const id = asking(page, "Go");
  const late = page.last("agent.models");
  page.model.chooseAgent(id, "pi");
  expect(asked(page)).toEqual(["test", "pi"]);
  late.resolve({ models });
  await Bun.sleep(0);
  expect(shown(page, id)).toMatchObject({
    agent: "pi",
    offer: { state: "asking" },
  });
  page.last("agent.models").resolve({ models: [offered("pi/one", "off")] });
  await Bun.sleep(0);
  expect(picks(page, id)).toEqual(["pi/one", "off"]);

  // Picking the agent it is on changes nothing, and going back asks again.
  page.model.chooseAgent(id, "pi");
  expect(picks(page, id)).toEqual(["pi/one", "off"]);
  page.model.chooseAgent(id, "test");
  expect(asked(page)).toEqual(["test", "pi", "test"]);
  page.model.discardDraft(id);
  await answer(page);
  expect(page.state.drafts.size).toBe(0);
});

test("a new connection asks what the last one left unanswered", async () => {
  const page = new Page();
  page.connect(snapshot());
  const kept = await draft(page, "Answered");
  const id = asking(page, "Unanswered");
  page.disconnect();
  page.last("agent.models").reject(new Error("The connection closed"));
  await Bun.sleep(0);
  page.connect(snapshot());
  expect(asked(page)).toHaveLength(3);
  await answer(page);
  expect(picks(page, id)).toEqual(picks(page, kept));
});

test("an agent that offers no choice of model starts on its own", () => {
  const none = offerOf([], "small", "low");
  expect(none).toEqual({ state: "offered", models: [], picked: null });
  expect(settingsOf(none)).toEqual([]);
});

test("a draft's mode is what it sends, and New Session reuses only an untouched draft", async () => {
  const page = new Page();
  page.connect(snapshot());
  const id = await draft(page, "");
  page.model.newDraft(work);
  expect(page.state.route).toEqual({ kind: "draft", id });

  page.model.pickSetting(id, "model", "plain");
  page.model.newDraft(work);
  expect(page.state.route).not.toEqual({ kind: "draft", id });
  const manual = await draft(page, "");
  page.model.editDraft(manual, { mode: "manual" });
  page.model.newDraft(work);
  expect(page.state.route).not.toEqual({ kind: "draft", id: manual });
  expect(page.state.drafts.size).toBe(3);

  page.model.editDraft(id, { text: "Go" });
  void page.model.submitDraft(id);
  expect(page.last("session.create").command).toMatchObject({ mode: "yolo" });
  // What is on its way cannot change.
  page.model.editDraft(id, { mode: "manual" });
  page.model.pickSetting(id, "model", "small");
  page.model.chooseAgent(id, "pi");
  expect(shown(page, id)).toMatchObject({ mode: "yolo", agent: "test" });
  expect(picks(page, id)).toEqual(["plain"]);
});

test("a draft waits for the workspace it asked for, and keeps its own if refused", async () => {
  const page = new Page();
  page.connect(snapshot());
  const id = await draft(page, "Go");
  const added = page.model.addWorkspace("/other", id);
  expect(page.last("workspace.add").command).toEqual({
    type: "workspace.add",
    path: "/other",
  });

  // Meanwhile it cannot change, be sent from the old folder, or go.
  page.model.editDraft(id, { text: "Changed", cwd: "/elsewhere" });
  void page.model.submitDraft(id);
  page.model.discardDraft(id);
  expect(page.state.drafts.get(id)).toMatchObject({
    cwd: work,
    text: "Go",
    pending: "moving",
  });
  expect(creates(page)).toEqual([]);

  page.last("workspace.add").resolve({ path: "/other" });
  await added;
  expect(page.state.drafts.get(id)).toMatchObject({
    cwd: "/other",
    pending: false,
  });

  const missing = page.model.addWorkspace("/missing", id);
  page.last("workspace.add").reject(new Error("/missing is not a directory"));
  await missing;
  expect(page.state.drafts.get(id)).toMatchObject({
    cwd: "/other",
    pending: false,
  });
  void page.model.submitDraft(id);
  expect(page.last("session.create").command).toMatchObject({
    cwd: "/other",
  });
});

test("replies in reverse order settle each draft, and only the shown one routes", async () => {
  const page = new Page();
  page.connect(snapshot());
  const first = await draft(page, "First");
  const second = await draft(page, "Second");
  const firstDone = page.model.submitDraft(first);
  const secondDone = page.model.submitDraft(second);
  const [one, two] = page.sent.filter(
    ({ command }) => command.type === "session.create",
  );
  const settle = async (
    sent: Sent | undefined,
    session: string,
    done: Promise<void>,
  ) => {
    sent?.resolve({ session });
    await done;
  };

  await settle(two, "s2", secondDone);
  expect(page.state.route).toEqual({ kind: "session", id: "s2" });
  expect([...page.state.drafts.keys()]).toEqual([first]);

  await settle(one, "s1", firstDone);
  expect(page.state.route).toEqual({ kind: "session", id: "s2" });
  expect(page.state.drafts.size).toBe(0);
});

test("a setting change shows until the server answers, one at a time, and a refused one returns", async () => {
  const page = new Page("/session/a");
  page.connect(snapshot(summary("a", "ready")));
  const refused = page.model.configure("a", "model", "plain");
  const change = { setting: "model", value: "plain" };
  expect(page.state.configuring.get("a")).toEqual(change);
  void page.model.configure("a", "model", "small");
  expect(
    page.commands().filter(({ type }) => type === "session.configure"),
  ).toEqual([{ type: "session.configure", session: "a", ...change }]);
  // No prompt until the change is answered; the text stays and can change.
  page.model.compose("a", "Next");
  void page.model.send("a");
  expect(page.commands().some(({ type }) => type === "session.prompt")).toBe(
    false,
  );
  page.model.compose("a", "Next, then");
  page.last("session.configure").reject(new Error("Plain is gone"));
  await refused;
  expect(page.state.composing.get("a")?.text).toBe("Next, then");
  expect(page.state.configuring.size).toBe(0);
  expect(page.state.dialog).toMatchObject({
    title: "Can’t Change Settings",
    message: "Plain is gone",
  });
});

test("a prompt cannot change on its way, clears once sent, and stays if refused", async () => {
  const page = new Page("/session/s1");
  page.connect(snapshot(summary("s1", "ready")));
  page.model.compose("s1", "Hello");
  const refused = page.model.send("s1");
  page.model.compose("s1", "Changed");
  void page.model.send("s1");
  expect(page.last("session.prompt").command).toEqual({
    type: "session.prompt",
    session: "s1",
    text: "Hello",
  });
  expect(page.state.composing.get("s1")?.text).toBe("Hello");

  page.last("session.prompt").reject(new Error("Already running a turn"));
  await refused;
  expect(page.state.composing.get("s1")).toMatchObject({
    text: "Hello",
    pending: false,
  });

  const accepted = page.model.send("s1");
  page.last("session.prompt").resolve(null);
  await accepted;
  expect(page.state.composing.get("s1")).toBeUndefined();
  expect(
    page.commands().filter(({ type }) => type === "session.prompt"),
  ).toHaveLength(2);
});

test("a clean page reloads once for a refusal, and says so after that", () => {
  const reloadedFor = new Kept();
  const first = new Page("/", reloadedFor);
  first.connect(snapshot());
  first.incompatible("9");
  expect(first.reloads).toBe(1);
  expect(reloadedFor.value).toBe("9");

  // The reloaded page is still behind.
  const second = new Page("/", reloadedFor);
  second.incompatible("9");
  expect(second.reloads).toBe(0);
  expect(second.state.link).toBe("stopped");
  expect(second.state.dialog).toMatchObject({ title: "Ur Changed" });

  // Caught up, a later refusal may reload again.
  const third = new Page("/", reloadedFor);
  third.connect(snapshot());
  expect(reloadedFor.value).toBeNull();
});

test("a page holding unsent text never reloads by itself", async () => {
  const drafting = new Page();
  drafting.connect(snapshot());
  const id = await draft(drafting, "Half a thought");
  drafting.disconnect();
  drafting.incompatible();
  expect(drafting.reloads).toBe(0);
  expect(drafting.state.dialog).toMatchObject({ title: "Ur Changed" });
  expect(drafting.state.drafts.get(id)?.text).toBe("Half a thought");

  const composing = new Page("/session/s1");
  composing.connect(snapshot(summary("s1", "ready")));
  composing.model.compose("s1", "Unsent");
  composing.incompatible();
  expect(composing.reloads).toBe(0);
  expect(composing.state.composing.get("s1")?.text).toBe("Unsent");
});

test("storage that refuses still connects, and never lets the page reload", () => {
  const refused = new Kept(null, false, false);
  const page = new Page("/session/s1", refused, new Kept(null, false, false));
  page.connect(snapshot(summary("s1", "ready")));
  expect(page.commands()).toEqual([watch("s1")]);
  expect(page.state.sidebarShown).toBeTrue();
  page.model.toggleSidebar();
  expect(page.state.sidebarShown).toBeFalse();
  page.incompatible();
  expect(page.reloads).toBe(0);
  expect(page.state.dialog).toMatchObject({ title: "Ur Changed" });

  // Writable but unreadable, it cannot tell whether it has reloaded.
  const blind = new Page("/", new Kept(null, false, true));
  blind.incompatible();
  expect(blind.reloads).toBe(0);
});

test("the layout persists through storage", () => {
  const layout = new Kept();
  const page = new Page("/", new Kept(), layout);
  page.model.toggleSidebar();
  page.model.setSidebarWidth(300);
  page.model.toggleCollapsed(work);
  const again = new Page("/", new Kept(), layout);
  expect(again.state).toMatchObject({
    sidebarShown: false,
    sidebarWidth: 300,
    collapsed: new Set([work]),
  });
});

test("a call waiting for approval shows until answered, takes one answer at a time, and a refused answer says why", async () => {
  const page = new Page("/session/a");
  page.connect(snapshot(summary("a", "running")));
  const waiting = { id: "x", tool: "write", path: work, fields: [] };
  page.emit({
    type: "session.reset",
    session: {
      ...summary("a", "running"),
      entries: [],
      approvals: [],
      steers: [],
      processes: [],
    },
  });
  page.emit({ type: "session.approvals", session: "a", approvals: [waiting] });
  expect(page.state.server?.watched?.approvals).toEqual([waiting]);
  // Another session's approvals are not this one's.
  page.emit({ type: "session.approvals", session: "b", approvals: [] });
  expect(page.state.server?.watched?.approvals).toEqual([waiting]);

  const refused = page.model.allow("a", "x");
  expect(page.state.answering).toEqual(new Set(["x"]));
  void page.model.deny("a", "x", "No");
  void page.model.allow("a", "x");
  expect(
    page
      .commands()
      .filter(
        ({ type }) => type === "session.allow" || type === "session.deny",
      ),
  ).toEqual([{ type: "session.allow", session: "a", approval: "x" }]);
  page
    .last("session.allow")
    .reject(new Error("The call is no longer waiting for approval"));
  await refused;
  expect(page.state.answering.size).toBe(0);
  expect(page.state.dialog).toMatchObject({
    title: "Can’t Allow the Call",
    message: "The call is no longer waiting for approval",
  });

  const denied = page.model.deny("a", "x", "Not that file");
  expect(page.last("session.deny").command).toEqual({
    type: "session.deny",
    session: "a",
    approval: "x",
    reason: "Not that file",
  });
  page.last("session.deny").resolve(null);
  await denied;
  page.emit({ type: "session.approvals", session: "a", approvals: [] });
  expect(page.state.server?.watched?.approvals).toEqual([]);
  expect(page.state.answering.size).toBe(0);
});

test("a draft keeps its agent, and waits for another pick if a restarted server lacks it", async () => {
  const page = new Page();
  page.connect({ ...snapshot(), agents: [agent, pi] });
  const id = await draft(page, "Go");
  page.disconnect();
  page.connect({ ...snapshot(), agents: [pi] });
  expect(shown(page, id).agent).toBe("test");
  void page.model.submitDraft(id);
  expect(creates(page)).toEqual([]);

  page.model.chooseAgent(id, "pi");
  await answer(page);
  void page.model.submitDraft(id);
  expect(creates(page)).toMatchObject([{ agent: "pi", text: "Go" }]);
});
