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
import { picksOf, settingsOf } from "../../src/web/offer";
import type { Model as Offered, Setting } from "../../src/shared/urd";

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
    origin: work,
    cwd: work,
    title: null,
    updatedAt: 1,
    phase,
    failure: null,
    parent: null,
    label: null,
    archived: false,
    mode: "manual",
    asking: false,
    unread: null,
    processStarts: [],
    settings: defaults,
    pending: {},
    refused: null,
  };
}

function snapshot(...sessions: SessionSummary[]): Snapshot {
  return {
    type: "snapshot",
    agents: [agent],
    workspaces: [work],
    sessions,
    usage: [],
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
  private onFocus = () => {};
  private focused = true;
  /** The notices the page shows, by tag, with what a click on each does. */
  readonly notices = new Map<string, { text: string; open: () => void }>();
  asks = 0;

  constructor(
    path = "/",
    readonly reloadedFor = new Kept(),
    readonly layout = new Kept(),
    readonly unsent = new Kept(),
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
      focused: () => this.focused,
      onFocus: (listener) => {
        this.onFocus = listener;
        return () => {};
      },
      askToNotify: () => {
        this.asks += 1;
      },
      notify: ({ tag, title, body }, open) => {
        this.notices.set(tag, { text: `${title}: ${body}`, open });
        return () => this.notices.delete(tag);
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
      encode: (files) => Promise.resolve(files.map(({ name }) => name)),
      image: (id) => Promise.resolve(new File([], id)),
      layout,
      unsent,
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

  /** Gives the page the user's keys, or takes them away. */
  focus(focused: boolean) {
    this.focused = focused;
    this.onFocus();
  }

  /** The text of each notice shown. */
  told() {
    return [...this.notices.values()].map(({ text }) => text);
  }

  /** The commands sent so far, oldest first. */
  commands() {
    return this.sent.map(({ command }) => command);
  }

  /** The latest command of `type`, to `agent` if given. */
  last(type: Command["type"], agent?: string) {
    const sent = this.sent.findLast(
      ({ command }) =>
        command.type === type &&
        (agent === undefined ||
          ("agent" in command && command.agent === agent)),
    );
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
      origin: "/work/b",
      cwd: "/work/checkout",
    }),
  );
  page.model.compose("b", { text: "Background" });
  page.model.navigate({ kind: "session", id: "a" });
  page.model.compose("a", { text: "Shown" });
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

const image = new File(["image"], "image.png");

test("an image alone is a prompt, and is kept like text", async () => {
  const page = new Page("/session/a");
  page.connect(snapshot(summary("a", "ready")));
  page.model.compose("a", { images: [image] });
  const refused = page.model.send("a");
  await settled();
  expect(page.last("session.prompt").command).toEqual({
    type: "session.prompt",
    session: "a",
    text: "",
    images: ["image.png"],
    queued: false,
  });
  page.last("session.prompt").reject(new Error("Too large"));
  await refused;
  page.model.compose("a", { text: "With words" });
  expect(page.state.composing.get("a")?.images).toEqual([image]);
  page.model.compose("a", { text: "" });
  page.disconnect();

  // The server's data was wiped meanwhile.
  page.connect(snapshot());
  const { route } = page.state;
  if (route.kind !== "draft") throw new Error("expected a draft");
  await answer(page);
  expect(shown(page, route.id).images).toEqual([image]);
  page.model.newDraft(work);
  expect(page.state.route).not.toEqual(route);
  void page.model.submitDraft(route.id);
  await settled();
  expect(page.last("session.create").command).toMatchObject({
    text: "",
    images: ["image.png"],
  });

  page.disconnect();
  page.incompatible();
  expect(page.reloads).toBe(0);
});

test("a session listed again keeps its unsent text", () => {
  const page = new Page("/session/a");
  page.connect(snapshot(summary("a", "ready")));
  page.model.compose("a", { text: "Keep" });
  page.disconnect();
  page.connect(snapshot(summary("a", "ready")));
  expect(page.state.drafts.size).toBe(0);
  expect(page.state.composing.get("a")?.text).toBe("Keep");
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

/** Shows a new draft saying `text`, and returns its id. The agents have yet to answer. */
function asking(page: Page, text: string) {
  page.model.newDraft(work);
  const { route } = page.state;
  if (route.kind !== "draft") throw new Error("expected a draft");
  page.model.editDraft(route.id, { text });
  return route.id;
}

/** Waits until every reaction to what has happened is over, as to encoded images. */
const settled = () => Bun.sleep(0);

/** Has each agent asked offer `models`. */
async function answer(page: Page) {
  for (const { command, resolve } of page.sent) {
    if (command.type === "agent.models") resolve({ models });
  }
  await settled();
}

/** Shows a new draft saying `text`, which the agents have answered, and returns its id. */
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
  const { agent, offers, picks } = shown(page, id);
  return settingsOf(offers.get(agent), picks).map(({ value }) => value);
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
  await settled();
  expect(page.last("session.create").command).toEqual({
    type: "session.create",
    agent: "test",
    cwd: work,
    settings: { model: "small", effort: "low" },
    mode: "yolo",
    text: "Fix the bug",
    images: [],
  });

  // While on its way it cannot change, be discarded, or be sent again.
  page.model.editDraft(id, { text: "Something else" });
  page.model.discardDraft(id);
  void page.model.submitDraft(id);
  await settled();
  expect(creates(page)).toHaveLength(1);

  page.last("session.create").reject(new Error("The agent is busy"));
  await refused;
  expect(page.state.drafts.get(id)).toMatchObject({
    text: "Fix the bug",
    pending: false,
  });
  expect(page.state.dialog).toMatchObject({ message: "The agent is busy" });

  const accepted = page.model.submitDraft(id);
  await settled();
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
  const offer = () => shown(page, id).offers.get("test");
  expect(offer()).toEqual({ state: "asking" });
  expect(ready()).toBeFalse();
  void page.model.submitDraft(id);
  await settled();
  expect(creates(page)).toEqual([]);

  page.last("agent.models").reject(new Error("Pi has no model"));
  await Bun.sleep(0);
  const failed = { state: "failed", message: "Pi has no model" } as const;
  expect(offer()).toEqual(failed);
  expect(page.state.dialog).toBeNull();
  expect(ready()).toBeFalse();

  page.model.askModels(id);
  page.model.askModels(id);
  expect(asked(page)).toEqual(["test", "test"]);
  page.model.editDraft(id, { text: "Go on" });
  await answer(page);
  expect(shown(page, id).text).toBe("Go on");
  expect(picks(page, id)).toEqual(["small", "low"]);
  expect(ready()).toBeTrue();
});

test("a session's agent is asked for its efforts once, and again after a failure", async () => {
  const page = new Page("/session/a");
  page.connect(snapshot(summary("a", "ready")));
  const ask = () => void page.model.askEfforts("test");
  ask();
  ask();
  expect(asked(page)).toEqual(["test"]);
  page.last("agent.models").reject(new Error("Not logged in"));
  await settled();
  ask();
  await answer(page);
  ask();
  expect(asked(page)).toEqual(["test", "test"]);
  expect(page.state.offers.get("test")).toEqual({ state: "offered", models });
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
  page.model.chooseModel(id, "test", "small");
  expect(picks(page, id)).toEqual(["small", "high"]);
  page.model.chooseEffort(id, "low");
  page.model.chooseModel(id, "test", "deep");
  expect(picks(page, id)).toEqual(["deep", "medium"]);
  // One that takes no effort is sent none.
  page.model.chooseModel(id, "test", "plain");
  void page.model.submitDraft(id);
  await settled();
  expect(page.last("session.create").command).toMatchObject({
    settings: { model: "plain" },
  });

  // What the user chose since counts, applied or not.
  const pending = { model: "deep" };
  const chosen = ran("f", 5, "small", "high", { pending });
  page.emit({ type: "session", session: chosen });
  expect(picks(page, await draft(page, "More"))).toEqual(["deep", "high"]);

  // A model its agent no longer offers gives way to the first.
  page.emit({ type: "session", session: ran("e", 6, "gone", "high") });
  expect(picks(page, await draft(page, "Next"))).toEqual(["small", "high"]);
});

test("a draft can take a model of any agent that has answered, on the effort last used there", async () => {
  const page = new Page();
  page.connect({
    ...snapshot(ran("a", 1, "pi/two", "high", { agent: "pi" })),
    agents: [agent, pi],
  });
  const id = asking(page, "Go");
  expect(asked(page)).toEqual(["test", "pi"]);
  page.model.chooseModel(id, "pi", "pi/one");
  expect(shown(page, id).agent).toBe("test");

  // Another agent's answer leaves what the draft is on alone.
  const own = page.last("agent.models", "test");
  const ofPi = [offered("pi/one", "low", "high"), offered("pi/two", "high")];
  page.last("agent.models", "pi").resolve({ models: ofPi });
  await settled();
  expect(shown(page, id).picks).toEqual({});
  expect(sendable(shown(page, id), page.state.server?.agents)).toBeFalse();
  page.model.chooseModel(id, "pi", "pi/one");
  expect(picks(page, id)).toEqual(["pi/one", "high"]);
  own.resolve({ models });
  await settled();
  expect(shown(page, id).agent).toBe("pi");
  expect(picks(page, id)).toEqual(["pi/one", "high"]);

  page.model.chooseModel(id, "test", "deep");
  expect(picks(page, id)).toEqual(["deep", "medium"]);
  void page.model.submitDraft(id);
  await settled();
  expect(creates(page)).toMatchObject([
    { agent: "test", settings: { model: "deep", effort: "medium" } },
  ]);
  expect(asked(page)).toEqual(["test", "pi"]);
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
  const none = picksOf([], { model: "small", effort: "low" });
  expect(none).toEqual({});
  expect(settingsOf({ state: "offered", models: [] }, none)).toEqual([]);
});

test("a draft's mode is what it sends, and New Session reuses only an untouched draft", async () => {
  const page = new Page();
  page.connect(snapshot());
  const id = await draft(page, "");
  page.model.newDraft(work);
  expect(page.state.route).toEqual({ kind: "draft", id });

  page.model.chooseModel(id, "test", "plain");
  page.model.newDraft(work);
  expect(page.state.route).not.toEqual({ kind: "draft", id });
  const manual = await draft(page, "");
  page.model.editDraft(manual, { mode: "manual" });
  page.model.newDraft(work);
  expect(page.state.route).not.toEqual({ kind: "draft", id: manual });
  expect(page.state.drafts.size).toBe(3);

  page.model.editDraft(id, { text: "Go" });
  void page.model.submitDraft(id);
  await settled();
  expect(page.last("session.create").command).toMatchObject({ mode: "yolo" });
  // What is on its way cannot change.
  page.model.editDraft(id, { mode: "manual" });
  page.model.chooseModel(id, "test", "small");
  expect(shown(page, id).mode).toBe("yolo");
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
  await settled();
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
  await settled();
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

test("a prompt can follow a setting change at once, and a change the server refuses shows why", async () => {
  const page = new Page("/session/a");
  page.connect(snapshot(summary("a", "running")));
  const refused = page.model.configure("a", "model", "plain");
  page.model.compose("a", { text: "Next" });
  void page.model.send("a");
  await settled();
  // In order, so the server holds the prompt until the change applies.
  expect(page.commands().slice(-2)).toEqual([
    {
      type: "session.configure",
      session: "a",
      setting: "model",
      value: "plain",
    },
    {
      type: "session.prompt",
      session: "a",
      text: "Next",
      images: [],
      queued: false,
    },
  ]);
  page.last("session.configure").reject(new Error("Plain is gone"));
  await refused;
  expect(page.state.dialog).toMatchObject({
    title: "Can’t Change Settings",
    message: "Plain is gone",
  });
});

test("a prompt cannot change on its way, clears once sent, and stays if refused", async () => {
  const page = new Page("/session/s1");
  page.connect(snapshot(summary("s1", "ready")));
  page.model.compose("s1", { text: "Hello" });
  const refused = page.model.send("s1");
  page.model.compose("s1", { text: "Changed" });
  void page.model.send("s1");
  await settled();
  expect(page.last("session.prompt").command).toEqual({
    type: "session.prompt",
    session: "s1",
    text: "Hello",
    images: [],
    queued: false,
  });
  expect(page.state.composing.get("s1")?.text).toBe("Hello");

  page.last("session.prompt").reject(new Error("Already running a turn"));
  await refused;
  expect(page.state.composing.get("s1")).toMatchObject({
    text: "Hello",
    pending: false,
  });

  const accepted = page.model.send("s1");
  await settled();
  page.last("session.prompt").resolve(null);
  await accepted;
  expect(page.state.composing.get("s1")).toBeUndefined();
  expect(
    page.commands().filter(({ type }) => type === "session.prompt"),
  ).toHaveLength(2);
});

test("editing a queued prompt leaves the composer alone, and one refused stays to be copied", async () => {
  const page = new Page("/session/a");
  page.connect(snapshot(summary("a", "running")));
  page.model.compose("a", { text: "Unfinished" });
  await page.model.editPrompt("a", {
    id: 7,
    message: { from: "User", text: "Look", images: [{ id: "one" }] },
    queued: true,
  });
  page.model.revise("a", { text: "Look here" });
  page.model.revise("a", {
    images: [...(page.state.editing.get("a")?.images ?? []), image],
  });
  const refused = page.model.saveEdit("a");
  page.model.revise("a", { text: "Changed" });
  await settled();
  expect(page.last("session.editPrompt").command).toEqual({
    type: "session.editPrompt",
    session: "a",
    prompt: 7,
    text: "Look here",
    images: ["one", "image.png"],
  });
  page.last("session.editPrompt").reject(new Error("No longer queued"));
  await refused;
  expect(page.state.dialog).toMatchObject({ message: "No longer queued" });
  expect(page.state.editing.get("a")?.text).toBe("Look here");

  const saved = page.model.saveEdit("a");
  await settled();
  page.last("session.editPrompt").resolve(null);
  await saved;
  expect(page.state.editing.size).toBe(0);
  expect(page.state.composing.get("a")?.text).toBe("Unfinished");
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

test("what is unsent outlasts a reload, but for its images", async () => {
  const listing = { ...snapshot(listed("a")), agents: [agent, pi] };
  const page = new Page("/session/a");
  page.connect(listing);
  page.model.compose("a", { text: "Half a thought", images: [image] });
  const id = asking(page, "Fix the bug");
  await answer(page);
  page.model.chooseModel(id, "pi", "deep");
  page.model.chooseEffort(id, "high");
  page.model.editDraft(id, { cwd: "/other", mode: "manual" });

  const again = new Page(page.path, new Kept(), new Kept(), page.unsent);
  again.connect(listing);
  expect(asked(again)).toEqual(["test", "pi"]);
  await answer(again);
  expect(again.state.route).toEqual({ kind: "draft", id });
  expect(again.state.drafts).toEqual(page.state.drafts);
  expect(again.state.composing.get("a")).toMatchObject({
    text: "Half a thought",
    images: [],
  });

  // Once sent, neither comes back.
  const started = again.model.submitDraft(id);
  const sent = again.model.send("a");
  await settled();
  again.last("session.create").resolve({ session: "b" });
  again.last("session.prompt").resolve(null);
  await Promise.all([started, sent]);
  const last = new Page("/", new Kept(), new Kept(), page.unsent);
  expect(last.state.drafts.size + last.state.composing.size).toBe(0);
});

test("a draft keeps the settings it showed across a reload, whatever ran since", async () => {
  const page = new Page();
  const before = ran("a", 1, "small", "low");
  page.connect(snapshot(before));
  const id = await draft(page, "Go");
  const again = new Page(page.path, new Kept(), new Kept(), page.unsent);
  again.connect(snapshot(before, ran("b", 2, "deep", "high")));
  await answer(again);
  expect(picks(again, id)).toEqual(["small", "low"]);
});

test("a page holding unsent text reloads for a refusal, but not one holding images", () => {
  const page = new Page("/session/a");
  page.connect(snapshot(listed("a")));
  page.model.compose("a", { text: "Unsent", images: [image] });
  page.incompatible("9");
  expect(page.reloads).toBe(0);
  expect(page.state.dialog).toMatchObject({ title: "Ur Changed" });
  page.model.compose("a", { images: [] });
  page.incompatible("9");
  expect(page.reloads).toBe(1);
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
  const waiting = { id: "x", call: "a", tool: "write", path: work, input: {} };
  page.emit({
    type: "session.reset",
    session: {
      ...summary("a", "running"),
      entries: [],
      outputs: new Map(),
      approvals: [],
      waiting: [],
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
  await settled();
  expect(creates(page)).toEqual([]);

  page.model.chooseModel(id, "pi", "small");
  void page.model.submitDraft(id);
  await settled();
  expect(creates(page)).toMatchObject([{ agent: "pi", text: "Go" }]);
});

/** Session `id`, called after it, with what `change` says. */
const listed = (id: string, change: Partial<SessionSummary> = {}) => ({
  ...summary(id, "ready"),
  title: id,
  ...change,
});

const changed = (
  id: string,
  change: Partial<SessionSummary>,
): SessionEvent => ({
  type: "session",
  session: listed(id, change),
});

const reset = (session: SessionSummary): SessionEvent => ({
  type: "session.reset",
  session: {
    ...session,
    entries: [],
    outputs: new Map(),
    approvals: [],
    waiting: [],
    processes: [],
  },
});

test("a session is read once the user sees its transcript, one read at a time", async () => {
  const page = new Page("/session/a");
  const read = (unread: string): Command => ({
    type: "session.read",
    session: "a",
    unread,
  });
  const reads = () =>
    page.commands().filter(({ type }) => type === "session.read");
  const unread = listed("a", { unread: "one" });
  page.focus(false);
  page.connect(snapshot(unread, listed("b", { unread: "other" })));
  page.emit(reset(unread));
  expect(reads()).toEqual([]);
  page.focus(true);
  page.emit(changed("b", { unread: "other" }));
  expect(reads()).toEqual([read("one")]);

  // Refused, it waits for the next message or focus.
  page.last("session.read").reject(new Error("the agent stopped"));
  await Bun.sleep(0);
  expect(page.state.dialog).toBeNull();
  page.focus(true);
  expect(reads()).toEqual([read("one"), read("one")]);
  page.emit(changed("a", { unread: "two" }));
  expect(reads()).toEqual([read("one"), read("one"), read("two")]);
});

test("a session not yet shown stays unread", () => {
  const page = new Page("/session/a");
  page.connect(snapshot(listed("a", { unread: "one" })));
  expect(page.commands()).toEqual([watch("a")]);
});

test("a turn that ends while the page is in the background shows a notice until it is read", () => {
  const page = new Page("/session/a");
  // What was unread before the page opened is no news.
  page.focus(false);
  page.connect(snapshot(listed("a"), listed("b", { unread: "old" })));
  expect(page.told()).toEqual([]);
  page.emit(changed("a", { unread: "one" }));
  page.emit(changed("a", { unread: "one", phase: "running" }));
  expect(page.told()).toEqual(["a: Turn ended"]);
  page.emit(changed("a", { unread: "two", failure: "Not logged in" }));
  expect(page.told()).toEqual(["a: Not logged in"]);

  // What ends while the page is away from urd is.
  page.disconnect();
  page.connect(snapshot(listed("a"), listed("b", { unread: "new" })));
  expect(page.told()).toEqual(["b: Turn ended"]);
  page.notices.get("unread:new")?.open();
  expect(page.path).toBe("/session/b");
  page.emit(changed("b", {}));
  expect(page.told()).toEqual([]);

  // Nor does leaving the page make news of what the sidebar shows.
  page.focus(true);
  page.emit(changed("a", { unread: "three" }));
  page.focus(false);
  expect(page.told()).toEqual([]);
});

test("a call waiting for approval shows a notice unless the user views its session", () => {
  const page = new Page("/session/a");
  page.connect(snapshot(listed("a"), listed("b")));
  page.emit(changed("a", { asking: true }));
  expect(page.told()).toEqual([]);
  page.emit(changed("b", { asking: true }));
  expect(page.told()).toEqual(["b: Waiting for approval"]);
  page.model.navigate({ kind: "session", id: "b" });
  expect(page.told()).toEqual([]);

  page.emit(changed("b", {}));
  page.focus(false);
  page.emit(changed("b", { asking: true }));
  expect(page.told()).toEqual(["b: Waiting for approval"]);
  page.emit(changed("b", {}));
  expect(page.told()).toEqual([]);
});

test("the page asks to notify the user when they send a prompt", () => {
  const page = new Page("/session/a");
  page.connect(snapshot(listed("a")));
  expect(page.asks).toBe(0);
  page.model.compose("a", { text: "Go" });
  void page.model.send("a");
  expect(page.asks).toBe(1);
});

test("unpairing devices shows the new code, and a refused one keeps the old", async () => {
  const page = new Page();
  page.connect(snapshot());
  page.model.showSettings();
  page.last("devices.pairing").resolve({ code: "old" });
  await settled();
  const code = (value: string) => ({
    pairing: { state: "read", code: value },
  });
  expect(page.state.settings).toMatchObject(code("old"));
  const refused = page.model.unpairDevices();
  page.last("devices.unpair").reject(new Error("disk full"));
  await refused;
  expect(page.state.settings).toMatchObject(code("old"));
  expect(page.state.dialog).toMatchObject({ message: "disk full" });
  const unpaired = page.model.unpairDevices();
  page.last("devices.unpair").resolve({ code: "new" });
  await unpaired;
  expect(page.state.settings).toMatchObject(code("new"));
});

test("a tick in the settings saves at once, one at a time, and is undone if refused", async () => {
  const page = new Page();
  page.connect(snapshot());
  page.model.showSettings();
  const model = { harness: "test", ...offered("small", "low", "high") };
  const saves = () =>
    page.commands().filter(({ type }) => type === "children.allow");
  // Until urd says what is saved, a tick could replace it.
  void page.model.toggleModel(model);
  expect(page.state.settings?.ticked.size).toBe(0);
  page.last("children.models").resolve({ models: [] });
  await settled();

  const refused = page.model.toggleModel(model);
  expect(page.state.settings?.ticked.size).toBe(1);
  void page.model.toggleModel(model);
  expect(saves()).toEqual([{ type: "children.allow", models: [model] }]);
  page.last("children.allow").reject(new Error("disk full"));
  await refused;
  expect(page.state.settings).toMatchObject({
    ticked: new Map(),
    error: "disk full",
  });

  const saved = page.model.toggleModel(model);
  page.last("children.allow").resolve(null);
  await saved;
  expect(page.state.settings?.error).toBeNull();
  void page.model.toggleEffort(model, "low");
  expect(saves().at(-1)).toMatchObject({
    models: [{ id: "small", efforts: [{ value: "high" }] }],
  });

  page.model.closeSettings();
  page.model.showSettings();
  // An answer to the first opening is not this one's.
  page.sent
    .find(({ command }) => command.type === "agent.models")
    ?.resolve({ models });
  await settled();
  expect(page.state.settings?.offers.get("test")).toEqual({ state: "asking" });
});
