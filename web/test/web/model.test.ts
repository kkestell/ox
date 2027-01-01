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
  type SavedImages,
  sendable,
  type Stored,
} from "../../src/web/model";
import { wraps } from "../../src/web/layout";
import { closeTab, enterChat } from "../../src/web/tabs";
import { folderName } from "../../src/web/groups";
import { picksOf, settingsOf } from "../../src/web/offer";
import type { Images } from "../../src/web/unsent";
import type { Model as Offered, Prompt, Setting } from "../../src/shared/oxd";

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
const ox: Agent = { id: "ox", name: "Ox" };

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
    processes: [],
    jobs: [],
    paused: false,
    settings: defaults,
    pending: {},
    refused: null,
    context: null,
  };
}

function snapshot(...sessions: SessionSummary[]): Snapshot {
  return {
    type: "snapshot",
    agents: [agent],
    chosen: [],
    workspaces: [{ path: work, name: null }],
    sessions,
    usage: [],
  };
}

const unshared = { address: null, url: null, networks: [] };

/** A value in browser storage. */
class Kept implements Stored {
  private value: string | null = null;

  read() {
    return this.value;
  }

  write(value: string) {
    this.value = value;
  }
}

/** Images in browser storage. */
class KeptImages implements SavedImages {
  private images: Images = new Map();

  read() {
    return this.images;
  }

  write(images: Images) {
    this.images = images;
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
  readonly previous: string[] = [];
  readonly sent: Sent[] = [];
  readonly model: Model;
  readonly initialRoute;
  private events: ConnectionEvents | undefined;
  private onNavigate = () => {};
  private onFocus = () => {};
  private onPanes = () => {};
  private focused = true;
  private onePane = false;
  /** The notices the page shows, by tag, with what a click on each does. */
  readonly notices = new Map<string, { text: string; open: () => void }>();
  asks = 0;
  clipboard = "";

  constructor(
    path = "/",
    readonly layout = new Kept(),
    readonly unsent = new Kept(),
    readonly images = new KeptImages(),
  ) {
    this.path = path;
    const host: Host = {
      path: () => this.path,
      push: (next) => {
        this.previous.push(this.path);
        this.path = next;
      },
      replace: (next) => {
        this.path = next;
      },
      back: () => this.back(this.previous.pop() ?? this.path),
      onePane: () => this.onePane,
      onPanes: (listener) => {
        this.onPanes = listener;
        return () => {};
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
      copy: (text) => {
        this.clipboard = text;
        return Promise.resolve();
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
      sharing: () => Promise.resolve(unshared),
      share: () => Promise.resolve(unshared),
      layout,
      unsent,
      images,
    };
    this.model = new Model(host);
    this.initialRoute = this.model.state.route;
    this.model.start();
  }

  get state() {
    return this.model.state;
  }

  /** A page opened at the same address, with what this one keeps unsent. */
  reloaded() {
    return new Page(this.path, new Kept(), this.unsent, this.images);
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

  /** Leaves the page room for one pane, as on a phone, or for more. */
  narrow(onePane: boolean) {
    this.onePane = onePane;
    this.onPanes();
  }

  /** The text of each notice shown. */
  told() {
    return [...this.notices.values()].map(({ text }) => text);
  }

  /** The commands sent so far but for those about repositories, oldest first. */
  commands() {
    return this.sent
      .map(({ command }) => command)
      .filter(({ type }) => type !== "repositories.refresh");
  }

  /** The directories of each request to look at repositories so far. */
  surveys() {
    return this.sent.flatMap(({ command }) =>
      command.type === "repositories.refresh" ? [command.directories] : [],
    );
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

test("a reload renders the session before the page starts listening for navigation", () => {
  const page = new Page("/session/a");
  expect(page.initialRoute).toEqual({ kind: "session", id: "a" });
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

test("a session takes the title the user gives it, unless that is blank", async () => {
  const page = new Page();
  page.connect(snapshot({ ...summary("a"), title: "Current status?" }));
  page.model.showRenameSession("a");
  const dialog = { kind: "renameSession", title: "Current status?" };
  expect(page.state.dialog).toMatchObject(dialog);
  const sent = page.commands().length;
  await page.model.renameSession("a", " ");
  expect(page.commands()).toHaveLength(sent);
  void page.model.renameSession("a", " Parser ");
  await settled();
  expect(page.last("session.rename").command).toEqual({
    type: "session.rename",
    session: "a",
    title: "Parser",
  });
});

test("a deleted session takes what was unsent to it, and the page leaves it", () => {
  const page = new Page("/session/a");
  const child = { ...summary("kid"), parent: "a", label: "Kid" };
  page.connect(snapshot(summary("a"), child, summary("b")));
  for (const id of ["a", "kid", "b"]) page.model.compose(id, { text: id });
  page.model.showDeleteSession("a");
  const dialog = { kind: "deleteSession", session: "a", children: 1 };
  expect(page.state.dialog).toMatchObject(dialog);
  void page.model.deleteSession("a");
  expect(page.last("session.delete").command).toMatchObject({ session: "a" });

  page.emit({ type: "sessions.deleted", sessions: ["a", "kid"] });
  expect([...(page.state.server?.sessions.keys() ?? [])]).toEqual(["b"]);
  expect(page.state.route).toEqual({ kind: "none" });
  expect([page.path, ...page.previous]).toEqual(["/"]);
  expect([...page.reloaded().state.composing.keys()]).toEqual(["b"]);
  expect(page.commands().at(-1)).toEqual(watch(null));

  // One deleted while the page was away goes too.
  page.disconnect();
  page.connect(snapshot());
  expect(page.reloaded().state.composing.size).toBe(0);
});

test("a phone opens a session's processes as a page, and leaves it for the transcript", () => {
  const page = new Page();
  page.narrow(true);
  page.connect(snapshot(summary("a", "ready")));
  page.model.navigate({ kind: "session", id: "a" });
  page.model.togglePanel("a", "processes");
  expect(page.state.route).toEqual({
    kind: "session",
    id: "a",
    panel: "processes",
  });
  page.model.leavePanel();
  expect(page.state.route).toEqual({ kind: "session", id: "a" });
  // Going back again leads to the list, not to the processes.
  expect(page.previous).toEqual(["/"]);
  expect(page.state.panel).toBeNull();
  // They are the same session's, which stays watched throughout.
  expect(page.commands()).toEqual([watch("a")]);
});

test("with room for both, a session's processes show beside it at the same address", () => {
  const page = new Page("/session/a");
  page.model.togglePanel("a", "processes");
  expect(page.state.panel).toBe("processes");
  expect(page.path).toBe("/session/a");
  // One shows at a time.
  page.model.togglePanel("a", "changes");
  expect(page.state.panel).toBe("changes");
  page.model.togglePanel("a", "changes");
  expect(page.state.panel).toBeNull();
});

test("oxd looks at the repositories of what the page lists, and again when the user comes back", async () => {
  const page = new Page();
  const moved = { ...summary("a"), cwd: "/work/fix" };
  const archived = { ...summary("b"), cwd: "/work/old", archived: true };
  page.connect(snapshot(moved, archived));
  expect(page.surveys()).toEqual([[work, "/work/fix"]]);
  expect(page.state.server?.surveyed).toBe(false);
  const surveyed = new Promise<void>((done) => {
    page.model.subscribe(() => {
      if (page.state.server?.surveyed) done();
    });
  });
  page.last("repositories.refresh").resolve(null);
  await surveyed;
  // A session that only works changes nothing here: oxd follows that itself.
  page.emit({ type: "session", session: { ...moved, phase: "running" } });
  expect(page.surveys()).toHaveLength(1);
  page.emit({ type: "session", session: { ...moved, cwd: "/work/next" } });
  expect(page.surveys().slice(1)).toEqual([[work, "/work/next"]]);
  page.focus(false);
  expect(page.surveys()).toHaveLength(2);
  page.focus(true);
  expect(page.surveys()).toHaveLength(3);
  page.disconnect();
  page.connect(snapshot(moved));
  expect(page.surveys()).toHaveLength(4);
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

  page.model.newDraft(work);
  const { route } = page.state;
  if (route.kind !== "draft") throw new Error("expected a draft");
  await answer(page);
  page.model.editDraft(route.id, { images: [image] });
  page.model.newDraft(work);
  expect(page.state.route).not.toEqual(route);
  void page.model.submitDraft(route.id);
  await settled();
  expect(page.last("session.create").command).toMatchObject({
    text: "",
    images: ["image.png"],
  });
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
  const { agent, picks } = shown(page, id);
  return settingsOf(page.state.offers.get(agent), picks).map(
    ({ value }) => value,
  );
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
  expect(page.state.errors.get(id)).toBe("The agent is busy");

  const accepted = page.model.submitDraft(id);
  await settled();
  page.emit({ type: "session", session: summary("s9", "opening") });
  // The draft shows until oxd says which session is its own.
  expect(page.state.route).toEqual({ kind: "draft", id });
  page.last("session.create").resolve({ session: "s9" });
  await accepted;
  expect(page.state.drafts.size).toBe(0);
  expect(page.state.route).toEqual({ kind: "session", id: "s9" });
  expect(page.path).toBe("/session/s9");
  expect(page.previous).toEqual(["/"]);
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
  const ready = () => sendable(shown(page, id), page.state);
  const offer = () => page.state.offers.get("test");
  expect(offer()).toEqual({ state: "asking" });
  expect(ready()).toBeFalse();
  void page.model.submitDraft(id);
  await settled();
  expect(creates(page)).toEqual([]);

  page.last("agent.models").reject(new Error("Ox has no model"));
  await Bun.sleep(0);
  const failed = { state: "failed", message: "Ox has no model" } as const;
  expect(offer()).toEqual(failed);
  expect(page.state.dialog).toBeNull();
  expect(ready()).toBeFalse();

  page.model.askModels();
  page.model.askModels();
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
  const ask = () => void page.model.askAgent("test");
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
      ran("d", 4, "small", "low", { agent: "ox" }),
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
    ...snapshot(ran("a", 1, "ox/two", "high", { agent: "ox" })),
    agents: [agent, ox],
  });
  const id = asking(page, "Go");
  expect(asked(page)).toEqual(["test", "ox"]);
  page.model.chooseModel(id, "ox", "ox/one");
  expect(shown(page, id).agent).toBe("test");

  // Another agent's answer leaves what the draft is on alone.
  const own = page.last("agent.models", "test");
  const ofOx = [offered("ox/one", "low", "high"), offered("ox/two", "high")];
  page.last("agent.models", "ox").resolve({ models: ofOx });
  await settled();
  expect(shown(page, id).picks).toEqual({});
  expect(sendable(shown(page, id), page.state)).toBeFalse();
  page.model.chooseModel(id, "ox", "ox/one");
  expect(picks(page, id)).toEqual(["ox/one", "high"]);
  own.resolve({ models });
  await settled();
  expect(shown(page, id).agent).toBe("ox");
  expect(picks(page, id)).toEqual(["ox/one", "high"]);

  page.model.chooseModel(id, "test", "deep");
  expect(picks(page, id)).toEqual(["deep", "medium"]);
  void page.model.submitDraft(id);
  await settled();
  expect(creates(page)).toMatchObject([
    { agent: "test", settings: { model: "deep", effort: "medium" } },
  ]);
  expect(asked(page)).toEqual(["test", "ox"]);
});

test("drafts, pickers and Settings share one request per agent", async () => {
  const page = new Page();
  page.connect({ ...snapshot(), agents: [agent, ox] });
  const first = asking(page, "First");
  const second = asking(page, "Second");
  page.model.showSettings();
  void page.model.askAgent("test");
  expect(asked(page)).toEqual(["test", "ox"]);
  await answer(page);
  expect(page.state.offers.get("ox")).toEqual({ state: "offered", models });
  expect(shown(page, first).picks).toEqual({});
  page.model.closeSettings();
  expect(picks(page, first)).toEqual(["small", "low"]);
  expect(picks(page, second)).toEqual(picks(page, first));
});

test("a new draft can start during a refresh and a failed refresh keeps the list", async () => {
  const page = new Page();
  page.connect(snapshot());
  const first = await draft(page, "First");
  const id = asking(page, "Next");
  expect(picks(page, id)).toEqual(["small", "low"]);
  page.model.askModels();
  expect(asked(page)).toEqual(["test", "test"]);
  void page.model.submitDraft(id);
  await settled();
  expect(creates(page)).toMatchObject([
    { settings: { model: "small", effort: "low" } },
  ]);
  page.last("agent.models").reject(new Error("Unavailable"));
  await settled();
  expect(sendable(shown(page, first), page.state)).toBeTrue();
  expect(page.state.offers.get("test")).toEqual({ state: "offered", models });
});

test("a removed model waits for a replacement without changing another draft", async () => {
  const page = new Page();
  page.connect(snapshot());
  const first = await draft(page, "First");
  page.model.chooseModel(first, "test", "deep");
  const other = asking(page, "Other");
  page.model.chooseEffort(other, "high");
  page
    .last("agent.models")
    .resolve({ models: models.filter(({ id }) => id !== "deep") });
  await settled();
  expect(shown(page, first).picks).toEqual({ model: "deep", effort: "medium" });
  // The picker still names it.
  expect(picks(page, first)).toEqual(["deep"]);
  expect(picks(page, other)).toEqual(["small", "high"]);
  expect(sendable(shown(page, other), page.state)).toBeTrue();
  await page.model.submitDraft(first);
  expect(creates(page)).toEqual([]);
  page.model.chooseModel(first, "test", "plain");
  expect(picks(page, first)).toEqual(["plain"]);
  expect(sendable(shown(page, first), page.state)).toBeTrue();
});

test("a reconnect retries a lost first list once but keeps a list being refreshed", async () => {
  const page = new Page();
  page.connect(snapshot());
  const first = asking(page, "First");
  const second = asking(page, "Second");
  const reconnect = async () => {
    page.disconnect();
    page.last("agent.models").reject(new Error("The connection closed"));
    await settled();
    page.connect(snapshot());
  };
  await reconnect();
  expect(asked(page)).toEqual(["test", "test"]);
  await answer(page);
  expect(picks(page, first)).toEqual(["small", "low"]);
  expect(picks(page, second)).toEqual(picks(page, first));
  asking(page, "Refresh");
  await reconnect();
  expect(asked(page)).toHaveLength(3);
  expect(sendable(shown(page, first), page.state)).toBeTrue();
});

test("an agent that offers no choice of model starts on its own", () => {
  const none = picksOf([], { model: "small", effort: "low" });
  expect(none).toEqual({});
  expect(settingsOf({ state: "offered", models: [] }, none)).toEqual([]);
});

test("New Session moves the empty draft shown, and one left empty ends", async () => {
  const page = new Page();
  page.connect(snapshot());
  const id = await draft(page, "");
  page.model.newDraft("/other");
  expect(page.state.route).toEqual({ kind: "draft", id });
  expect(shown(page, id).cwd).toBe("/other");

  page.model.editDraft(id, { text: "Go" });
  page.model.newDraft(work);
  expect(page.state.drafts.size).toBe(2);
  page.model.navigate({ kind: "none" });
  expect([...page.state.drafts.keys()]).toEqual([id]);
});

test("a workspace's drafts go with it, wherever it was removed", async () => {
  const page = new Page();
  page.connect(snapshot());
  await draft(page, "Go");
  const other = { path: "/other", name: null };
  page.emit({ type: "workspaces", workspaces: [other] });
  expect(page.state.drafts.size).toBe(0);
  expect(page.state.route).toEqual({ kind: "none" });
});

test("a workspace takes the name the user gives it, or its folder's again", async () => {
  const page = new Page();
  page.connect(snapshot());
  const renamed = async (name: string) => {
    void page.model.renameWorkspace(work, name);
    await settled();
    return page.last("workspace.rename").command;
  };
  const command = { type: "workspace.rename", path: work } as const;
  expect(await renamed(" App ")).toEqual({ ...command, name: "App" });
  expect(await renamed(" ")).toEqual({ ...command, name: null });
  expect(await renamed(folderName(work))).toEqual({ ...command, name: null });
});

test("a draft's mode is what it sends", async () => {
  const page = new Page();
  page.connect(snapshot());
  const id = await draft(page, "Go");
  page.model.chooseModel(id, "test", "plain");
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
  const id = asking(page, "Go");
  const added = page.model.addWorkspace("/other", id);
  await answer(page);
  expect(shown(page, id).picks).toEqual({});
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
  expect(picks(page, id)).toEqual(["small", "low"]);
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
  expect(page.state.errors.get("a")).toBe("Plain is gone");
});

test("a prompt clears as it is sent, one at a time, and comes back if refused", async () => {
  const page = new Page("/session/s1");
  page.connect(snapshot(summary("s1", "ready")));
  page.model.compose("s1", { text: "Hello" });
  const refused = page.model.send("s1");
  expect(page.state.composing.get("s1")).toBeUndefined();
  page.model.compose("s1", { text: "And this" });
  void page.model.send("s1");
  await settled();
  expect(page.last("session.prompt").command).toEqual({
    type: "session.prompt",
    session: "s1",
    text: "Hello",
    images: [],
    queued: false,
  });
  expect(page.state.composing.get("s1")?.text).toBe("And this");

  page.last("session.prompt").reject(new Error("Already running a turn"));
  await refused;
  expect(page.state.composing.get("s1")?.text).toBe("Hello\nAnd this");
  expect(page.state.errors.get("s1")).toBe("Already running a turn");

  const accepted = page.model.send("s1");
  expect(page.state.errors.size).toBe(0);
  await settled();
  page.last("session.prompt").resolve(null);
  await accepted;
  expect(page.state.composing.get("s1")).toBeUndefined();
  expect(
    page.commands().filter(({ type }) => type === "session.prompt"),
  ).toHaveLength(2);
});

test("a prompt can stop the turn and take its place", async () => {
  const page = new Page("/session/a");
  page.connect(snapshot(summary("a", "running")));
  page.model.compose("a", { text: "Do this instead" });
  const sent = page.model.send("a", "stopAndSend");
  await settled();
  expect(page.commands().slice(-2)).toMatchObject([
    { type: "session.cancel", session: "a" },
    { type: "session.prompt", text: "Do this instead", queued: false },
  ]);
  // The turn ended first.
  page.last("session.cancel").reject(new Error("No turn to stop"));
  page.last("session.prompt").resolve(null);
  await sent;
  expect(page.state.errors.size + page.state.composing.size).toBe(0);
});

/** A prompt of session `a` that waits for a turn of its own. */
const queued: Prompt = {
  id: 7,
  message: { from: "User", text: "Look", images: [{ id: "one" }] },
  queued: true,
};

/** A page that shows session `a` with a turn under way and one prompt queued. */
function queueing() {
  const page = new Page("/session/a");
  page.connect(snapshot(summary("a", "running")));
  page.emit({
    type: "session.reset",
    session: {
      ...summary("a", "running"),
      entries: [],
      outputs: new Map(),
      approvals: [],
      waiting: [queued],
    },
  });
  return page;
}

test("a queued prompt whose turn begins gives the user's changes to the composer", async () => {
  const page = queueing();
  const taken = () =>
    page.emit({ type: "session.waiting", session: "a", waiting: [] });
  await page.model.editPrompt("a", queued);
  taken();
  expect(page.state.editing.size).toBe(0);
  // Nothing was changed, so nothing is lost.
  expect(page.state.composing.size + page.state.errors.size).toBe(0);

  page.emit({ type: "session.waiting", session: "a", waiting: [queued] });
  page.model.compose("a", { text: "Unfinished" });
  await page.model.editPrompt("a", queued);
  page.model.revise("a", { text: "Look here" });
  const saved = page.model.saveEdit("a");
  await settled();
  taken();
  expect(page.state.editing.get("a")?.text).toBe("Look here");
  page.last("session.editPrompt").reject(new Error("No longer queued"));
  await saved;
  expect(page.state.editing.size).toBe(0);
  expect(page.state.composing.get("a")?.text).toBe("Look here\nUnfinished");
  expect(page.state.errors.get("a")).toStartWith("That prompt is no longer");
});

test("editing a queued prompt leaves the composer alone, and one refused stays open", async () => {
  const page = queueing();
  page.model.compose("a", { text: "Unfinished" });
  await page.model.editPrompt("a", queued);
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
  page.last("session.editPrompt").reject(new Error("No such skill"));
  await refused;
  expect(page.state.errors.get("a")).toBe("No such skill");
  expect(page.state.editing.get("a")?.text).toBe("Look here");

  const saved = page.model.saveEdit("a");
  await settled();
  page.last("session.editPrompt").resolve(null);
  await saved;
  expect(page.state.editing.size).toBe(0);
  expect(page.state.composing.get("a")?.text).toBe("Unfinished");
});

test("what is unsent outlasts a reload", async () => {
  const listing = {
    ...snapshot(listed("a")),
    agents: [agent, ox],
    workspaces: [{ path: "/other", name: null }, ...snapshot().workspaces],
  };
  const page = new Page("/session/a");
  page.connect(listing);
  page.model.compose("a", { text: "Half a thought", images: [image] });
  const id = asking(page, "Fix the bug");
  await answer(page);
  page.model.chooseModel(id, "ox", "deep");
  page.model.chooseEffort(id, "high");
  page.model.editDraft(id, { cwd: "/other", mode: "manual", images: [image] });
  // One of images alone lasts too.
  const pictured = asking(page, "");
  page.model.editDraft(pictured, { images: [image] });
  page.model.navigate({ kind: "draft", id });

  const again = page.reloaded();
  again.connect(listing);
  expect(asked(again)).toEqual(["test", "ox"]);
  await answer(again);
  expect(again.state.route).toEqual({ kind: "draft", id });
  expect(again.state.drafts).toEqual(page.state.drafts);
  expect(again.state.composing.get("a")).toMatchObject({
    text: "Half a thought",
    images: [image],
  });
  again.model.discardDraft(pictured);

  // Once sent, neither comes back.
  const started = again.model.submitDraft(id);
  const sent = again.model.send("a");
  await settled();
  again.last("session.create").resolve({ session: "b" });
  again.last("session.prompt").resolve(null);
  await Promise.all([started, sent]);
  const last = page.reloaded();
  expect(last.state.drafts.size + last.state.composing.size).toBe(0);
  expect(page.images.read().size).toBe(0);
});

test("a draft keeps the settings it showed across a reload, whatever ran since", async () => {
  const page = new Page();
  const before = ran("a", 1, "small", "low");
  page.connect(snapshot(before));
  const id = await draft(page, "Go");
  const again = page.reloaded();
  again.connect(snapshot(before, ran("b", 2, "deep", "high")));
  await answer(again);
  expect(picks(again, id)).toEqual(["small", "low"]);
});

test("the layout persists through storage", () => {
  const layout = new Kept();
  const page = new Page("/", layout);
  page.model.toggleSidebar();
  page.model.setSidebarWidth(300);
  page.model.toggleCollapsed(work);
  const again = new Page("/", layout);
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
  expect(page.state.errors.get("a")).toBe(
    "The call is no longer waiting for approval",
  );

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
  page.connect({ ...snapshot(), agents: [agent, ox] });
  const id = await draft(page, "Go");
  page.disconnect();
  page.connect({ ...snapshot(), agents: [ox] });
  expect(shown(page, id).agent).toBe("test");
  void page.model.submitDraft(id);
  await settled();
  expect(creates(page)).toEqual([]);

  page.model.chooseModel(id, "ox", "small");
  void page.model.submitDraft(id);
  await settled();
  expect(creates(page)).toMatchObject([{ agent: "ox", text: "Go" }]);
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
  },
});

test("copy takes the chosen reply's raw Markdown, including streamed text", async () => {
  const page = new Page("/session/a");
  const session = summary("a", "running");
  page.connect(snapshot(session));
  page.emit(reset(session));
  const entry = { id: 0, kind: "agent", text: "# Title\n\n" } as const;
  page.emit({
    type: "transcript",
    session: "a",
    change: { type: "set", entry },
  });
  page.emit({
    type: "transcript",
    session: "a",
    change: { type: "append", id: 0, text: "**bold**\n" },
  });
  await page.model.copyReply("b", 0);
  expect(page.clipboard).toBe("");
  await page.model.copyReply("a", 0);
  expect(page.clipboard).toBe("# Title\n\n**bold**\n");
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

  // What ends while the page is away from oxd is.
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

test("a file beside the chat hides nothing of it", () => {
  const page = new Page("/session/a");
  page.connect(snapshot(listed("a")));
  page.emit(reset(listed("a")));
  page.model.openFile("a", "/work/app/a.ts");
  page.emit(changed("a", { unread: "one", asking: true }));
  const reads = page.commands().filter(({ type }) => type === "session.read");
  expect(reads).toHaveLength(1);
  expect(page.told()).toEqual([]);
});

test("on a phone a file is a page over the files, and both cover the chat", () => {
  const page = new Page("/session/a");
  page.narrow(true);
  page.connect(snapshot(listed("a")));
  page.model.togglePanel("a", "files");
  page.emit(changed("a", { asking: true }));
  expect(page.told()).toEqual(["a: Waiting for approval"]);
  page.model.openFile("a", "/work/app/a.ts");
  expect(page.previous).toEqual(["/session/a", "/session/a/files"]);
  expect(page.told()).toHaveLength(1);
  page.model.leavePanel();
  expect(page.path).toBe("/session/a/files");
  page.model.leavePanel();
  expect(page.told()).toEqual([]);
  // The other pages count as the chat.
  page.model.togglePanel("a", "changes");
  expect(page.told()).toEqual([]);
  // Nor does a file open in a wider window cover it.
  page.emit(changed("a", {}));
  page.narrow(false);
  page.model.openFile("a", "/work/app/a.ts");
  page.emit(changed("a", { asking: true }));
  expect(page.told()).toEqual([]);
  page.narrow(true);
  expect(page.told()).toEqual([]);
});

test("files asked for at once go in one request, and those found aren't asked for again", async () => {
  const page = new Page("/session/a");
  page.connect(snapshot(listed("a")));
  page.model.findFiles("/work", ["a.ts", "b.ts"]);
  page.model.findFiles("/work", ["b.ts", "c.ts"]);
  await Bun.sleep(0);
  const { command, resolve } = page.last("files.find");
  expect(command).toMatchObject({
    cwd: "/work",
    paths: ["a.ts", "b.ts", "c.ts"],
  });
  resolve({ files: ["/work/src/a.ts", null, null] });
  await Bun.sleep(0);
  expect(page.state.files.get("/work")).toEqual(
    new Map([["a.ts", "/work/src/a.ts"]]),
  );
  // The agent can have written it since.
  page.model.findFiles("/work", ["a.ts", "b.ts"]);
  page.model.findFiles("/work", ["a.ts"]);
  await Bun.sleep(0);
  expect(page.last("files.find").command).toMatchObject({ paths: ["b.ts"] });
  const asked = page.commands().filter(({ type }) => type === "files.find");
  expect(asked).toHaveLength(2);
});

test("on a phone a file opens over the chat at its lines", () => {
  const page = new Page("/session/a");
  page.narrow(true);
  page.connect(snapshot(listed("a")));
  page.model.openFile("a", "/a.ts", { first: 3, last: 5 });
  expect(page.path).toBe("/session/a/files/%2Fa.ts/3-5");
  page.model.leavePanel();
  expect(page.path).toBe("/session/a");
});

test("each session keeps its tabs and open folders until it is deleted", () => {
  const page = new Page("/session/a");
  page.connect(snapshot(summary("a"), summary("b")));
  page.model.openFile("a", "/work/app/a.ts");
  page.model.toggleFolder("a", "/work/app/src");
  const { tabs, openFolders } = page.state;
  page.model.navigate({ kind: "session", id: "b" });
  page.disconnect();
  page.connect(snapshot(summary("a"), summary("b")));
  page.model.navigate({ kind: "session", id: "a" });
  expect(page.state.tabs).toEqual(tabs);
  expect(page.state.openFolders).toEqual(openFolders);
  page.model.toggleFolder("a", "/work/app/src");
  expect(page.state.openFolders.get("a")?.size).toBe(0);
  page.model.arrange("a", (tabs) => closeTab(tabs, "/work/app/a.ts"));
  page.emit({ type: "sessions.deleted", sessions: ["a"] });
  expect([page.state.tabs.size, page.state.openFolders.size]).toEqual([0, 0]);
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

test("a search key is saved once it works, and one refused leaves the old", async () => {
  const page = new Page();
  page.connect(snapshot());
  page.model.showSettings();
  page.last("search.key").resolve({ saved: false });
  await settled();
  const searchKey = () => page.state.settings?.searchKey;
  expect(searchKey()).toEqual({ saved: false, saving: false, error: null });
  const saved = page.model.saveSearchKey("good");
  expect(searchKey()?.saving).toBe(true);
  expect(page.last("search.saveKey").command).toMatchObject({ key: "good" });
  page.last("search.saveKey").resolve({ saved: true });
  expect(await saved).toBe(true);
  expect(searchKey()).toEqual({ saved: true, saving: false, error: null });
  const refused = page.model.saveSearchKey("bad");
  page.last("search.saveKey").reject(new Error("invalid"));
  expect(await refused).toBe(false);
  expect(searchKey()).toEqual({ saved: true, saving: false, error: "invalid" });
  const removed = page.model.removeSearchKey();
  page.last("search.removeKey").resolve({ saved: false });
  await removed;
  expect(searchKey()).toEqual({ saved: false, saving: false, error: null });
});

test("an MCP server that doesn't work isn't saved, and the form hears why", async () => {
  const page = new Page();
  page.connect(snapshot());
  page.model.showSettings();
  page.last("servers.read").resolve({ servers: [] });
  await settled();
  const servers = () => page.state.settings?.servers;
  expect(servers()).toEqual({ saved: [], changing: false, error: null });
  const draft = { name: "probe", command: "probe", args: [], env: {} };
  const refused = page.model.saveMcpServer(null, draft);
  expect(servers()?.changing).toBe(true);
  page.last("servers.save").reject(new Error("no luck"));
  expect(await refused).toBe("no luck");
  expect(servers()).toEqual({ saved: [], changing: false, error: null });
  const saved = page.model.saveMcpServer(null, draft);
  const server = { ...draft, env: [], on: true };
  page.last("servers.save").resolve({ servers: [server] });
  expect(await saved).toBeNull();
  expect(servers()?.saved).toEqual([server]);
  const kept = page.model.switchMcpServer("probe", false);
  page.last("servers.switch").reject(new Error("disk full"));
  await kept;
  expect(servers()).toMatchObject({ saved: [server], error: "disk full" });
  const removed = page.model.removeMcpServer("probe");
  page.last("servers.remove").resolve({ servers: [] });
  await removed;
  expect(servers()).toEqual({ saved: [], changing: false, error: null });
});

test("a tick in the settings saves at once, one at a time, and is undone if refused", async () => {
  const page = new Page();
  page.connect(snapshot());
  page.model.showSettings();
  const model = { harness: "test", ...offered("small", "low", "high") };
  const saves = () =>
    page.commands().filter(({ type }) => type === "models.choose");
  // Until oxd says what is saved, a tick could replace it.
  void page.model.toggleModel("children", model);
  expect(page.state.settings?.chosen.children.ticked.size).toBe(0);
  page.last("models.chosen").resolve({ models: [] });
  await settled();

  const refused = page.model.toggleModel("children", model);
  expect(page.state.settings?.chosen.children.ticked.size).toBe(1);
  void page.model.toggleModel("children", model);
  expect(saves()).toEqual([
    { type: "models.choose", purpose: "children", models: [model] },
  ]);
  page.last("models.choose").reject(new Error("disk full"));
  await refused;
  expect(page.state.settings?.chosen.children).toMatchObject({
    ticked: new Map(),
    error: "disk full",
  });

  const saved = page.model.toggleModel("children", model);
  page.last("models.choose").resolve(null);
  await saved;
  expect(page.state.settings?.chosen.children.error).toBeNull();
  void page.model.toggleEffort("children", model, "low");
  expect(saves().at(-1)).toMatchObject({
    models: [{ id: "small", efforts: [{ value: "high" }] }],
  });

  page.model.closeSettings();
  page.model.showSettings();
  // A save belongs to the first opening, but the model list is shared.
  page.last("models.choose").reject(new Error("disk full"));
  expect(asked(page)).toEqual(["test"]);
  await answer(page);
  expect(page.state.settings?.chosen.children.error).toBeNull();
  expect(page.state.offers.get("test")).toEqual({ state: "offered", models });
});

/** The models chosen of an agent, as oxd has them. */
const chosenOf = (harness: string, ...models: Offered[]) =>
  models.map((model) => ({ harness, ...model }));

test("drafts keep to the models chosen in the settings once those close", async () => {
  const page = new Page();
  const last = ran("a", 1, "deep", "high");
  page.connect({ ...snapshot(last), agents: [agent, ox] });
  const id = await draft(page, "Go");
  expect(picks(page, id)).toEqual(["deep", "high"]);

  page.model.showSettings();
  for (const { command, resolve } of page.sent) {
    if (command.type === "models.chosen") resolve({ models: [] });
  }
  await settled();
  const tick = async (harness: string, model: Offered) => {
    const [own] = chosenOf(harness, model);
    if (own === undefined) throw new Error("expected a model");
    const saved = page.model.toggleModel("sessions", own);
    page.last("models.choose").resolve(null);
    await saved;
  };
  await tick("test", offered("small", "low"));
  // The user may be about to turn on the one it is on.
  expect(picks(page, id)).toEqual(["deep", "high"]);
  page.model.closeSettings();
  expect(picks(page, id)).toEqual(["small", "low"]);
  page.model.chooseModel(id, "test", "deep");
  expect(picks(page, id)).toEqual(["small", "low"]);

  // With none of its agent's, it moves to another, as does a new one.
  const chosen = chosenOf("ox", offered("deep", "high"));
  page.disconnect();
  page.connect({ ...snapshot(last), agents: [agent, ox], chosen });
  expect(shown(page, id).agent).toBe("ox");
  expect(picks(page, id)).toEqual(["deep", "high"]);
  const next = await draft(page, "More");
  expect(shown(page, next).agent).toBe("ox");
  expect(picks(page, next)).toEqual(["deep", "high"]);

  // One whose agent dropped every model chosen still shows what it starts on.
  const gone = chosenOf("ox", offered("gone", "max"));
  page.disconnect();
  page.connect({ ...snapshot(last), agents: [agent, ox], chosen: gone });
  expect(picks(page, await draft(page, "Again"))).toEqual(["small", "low"]);
});

test("a session switched to a model takes an effort chosen there, unless it is on one", async () => {
  const page = new Page("/session/a");
  const chosen = chosenOf(
    "test",
    offered("small", "low", "high"),
    offered("deep", "high"),
    offered("plain"),
  );
  page.connect({ ...snapshot(ran("a", 1, "small", "low")), chosen });
  const switched = async (model: string) => {
    const before = page.sent.length;
    const done = page.model.switchModel("a", model);
    // At once, so nothing the user sends next comes between them.
    const sent = page.sent.slice(before);
    for (const { resolve } of sent) resolve(null);
    await done;
    expect(page.sent.slice(before)).toEqual(sent);
    return sent.map(({ command }) =>
      command.type === "session.configure" ? command.value : command.type,
    );
  };
  expect(await switched("deep")).toEqual(["deep", "high"]);
  expect(await switched("plain")).toEqual(["plain"]);
  const pending = { effort: "high" };
  const session = ran("a", 1, "small", "low", { pending });
  page.emit({ type: "session", session });
  expect(await switched("deep")).toEqual(["deep"]);
});

const passage = (session: string, entry: number) => ({
  session,
  entry,
  user: false,
  excerpt: "found",
});

test("a search asks one question at a time, for the latest text", async () => {
  const page = new Page();
  page.connect(snapshot(summary("a")));
  for (const text of ["f", "fo", "found "]) page.model.searchFor(text);
  const asked = () =>
    page
      .commands()
      .flatMap((command) =>
        command.type === "sessions.search" ? [command.text] : [],
      );
  expect(asked()).toEqual(["f"]);
  page.last("sessions.search").resolve({ passages: [] });
  await Bun.sleep(0);
  expect(asked()).toEqual(["f", "found"]);
  page.last("sessions.search").reject(new Error("no link"));
  await Bun.sleep(0);
  expect(page.state.search?.answer).toMatchObject({ error: "no link" });
  // A new connection can answer what the last could not.
  page.disconnect();
  page.connect(snapshot(summary("a")));
  page.last("sessions.search").resolve({ passages: [passage("a", 1)] });
  await Bun.sleep(0);
  expect(page.state.search?.answer?.passages).toEqual([passage("a", 1)]);
  expect(asked()).toEqual(["f", "found", "found"]);
  // Clearing the field ends the search, but not on a phone.
  page.model.searchFor("");
  expect(page.state.search).toBeNull();
  page.narrow(true);
  page.model.searchFor("");
  expect(page.state.search).toMatchObject({ text: "" });
});

test("Return opens a conversation once the answer is for the latest text", async () => {
  const page = new Page();
  page.connect(snapshot(summary("a"), summary("b")));
  const before = page.path;
  page.model.searchFor("f");
  page.model.searchFor("found");
  page.model.openFirst();
  page.last("sessions.search").resolve({ passages: [passage("a", 0)] });
  await Bun.sleep(0);
  expect(page.path).toBe(before);
  page.last("sessions.search").resolve({ passages: [passage("b", 0)] });
  await Bun.sleep(0);
  expect(page.path).toBe("/session/b");
});

test("a passage reads its session back to the entry, until the page leaves it", async () => {
  const page = new Page();
  page.connect(snapshot(summary("a"), summary("b")));
  page.model.searchFor("found it");
  page.model.openPassage(passage("a", 40));
  expect(page.path).toBe("/session/a");
  const entry = (id: number) => ({ kind: "agent" as const, id, text: "found" });
  const shown = { outputs: new Map(), approvals: [], waiting: [] };
  page.emit({
    type: "session.reset",
    session: { ...summary("a"), ...shown, entries: [entry(100)] },
  });
  const { command, resolve } = page.last("session.readEarlier");
  expect(command).toMatchObject({ session: "a", before: 100, count: 92 });
  page.emit({
    type: "session.earlier",
    session: "a",
    entries: Array.from({ length: 92 }, (_, index) => entry(8 + index)),
    outputs: new Map(),
  });
  resolve(null);
  await Bun.sleep(0);
  const asked = page.commands().filter(({ type }) => /Earlier/.test(type));
  expect(asked).toHaveLength(1);
  const found = { session: "a", entry: 40, words: ["found", "it"] };
  expect(page.state.found).toEqual(found);
  page.model.navigate({ kind: "session", id: "b" });
  expect(page.state.found).toBeNull();
  expect(page.state.search?.text).toBe("found it");
});

test("an entry that can't be read back to is asked for once", async () => {
  const page = new Page();
  page.connect(snapshot(summary("a")));
  page.model.openPassage(passage("a", 0));
  const shown = { outputs: new Map(), approvals: [], waiting: [] };
  const entries = [{ kind: "agent" as const, id: 100, text: "end" }];
  page.emit({
    type: "session.reset",
    session: { ...summary("a"), ...shown, entries },
  });
  page.last("session.readEarlier").reject(new Error("no link"));
  await Bun.sleep(0);
  expect(page.state.found).toBeNull();
  const asked = page.commands().filter(({ type }) => /Earlier/.test(type));
  expect(asked).toHaveLength(1);
});

const entryOf = (id: number) => ({ kind: "agent" as const, id, text: "fox" });

/** A page at the session "a", whose transcript starts at the entry 100. */
function reading() {
  const page = new Page("/session/a");
  page.connect(snapshot(summary("a"), summary("b")));
  const shown = { outputs: new Map(), approvals: [], waiting: [] };
  page.emit({
    type: "session.reset",
    session: { ...summary("a"), ...shown, entries: [entryOf(100)] },
  });
  const asked = () =>
    page
      .commands()
      .flatMap((command) =>
        command.type === "session.find" ? [command.text] : [],
      );
  /** Opens the bar, which has nothing to find yet. */
  const open = async () => {
    expect(page.model.findInUse()).toBe(true);
    await Bun.sleep(0);
  };
  const answer = async (...entries: number[]) => {
    const hits = entries.map((entry) => ({ entry, count: 1 }));
    page.last("session.find").resolve({ hits });
    await Bun.sleep(0);
  };
  return { page, open, asked, answer };
}

test("a find asks one question at a time, for the latest text", async () => {
  const { page, open, asked, answer } = reading();
  await open();
  for (const text of ["f", "fo", "fox"]) page.model.findFor(text);
  expect(asked()).toEqual(["f"]);
  await answer(100, 99);
  expect(asked()).toEqual(["f", "fox"]);
  await answer(100);
  expect(page.state.find?.answer).toMatchObject({ text: "fox" });
  expect(page.state.find?.current).toEqual({ entry: 100, nth: 0 });
  // Closed and opened again, it has the same text.
  page.model.endFind();
  page.model.findInUse(1);
  expect(asked()).toEqual(["f", "fox", "fox"]);
  page.model.navigate({ kind: "session", id: "b" });
  expect(page.state.find).toBeNull();
});

test("a find asks again as the conversation grows, and keeps its match", async () => {
  const { page, open, asked, answer } = reading();
  await open();
  page.model.findFor("fox");
  await answer(100);
  const at = page.state.find?.current;
  page.emit({
    type: "transcript",
    session: "a",
    change: { type: "set", entry: entryOf(101) },
  });
  expect(asked()).toEqual(["fox", "fox"]);
  await answer(101, 100);
  expect(page.state.find?.current).toBe(at);
});

test("going to a match reads the conversation back to it", async () => {
  const { page, open, answer } = reading();
  await open();
  page.model.findFor("fox");
  await answer(100, 40);
  page.model.findInUse(1);
  const { command } = page.last("session.readEarlier");
  expect(command).toMatchObject({ session: "a", before: 100 });
});

test("a find is in the file last used, in its source, until its tab closes", () => {
  const { page } = reading();
  page.model.openFile("a", "/b.md");
  page.model.findInUse();
  expect(page.state.find?.path).toBe("/b.md");
  expect(page.state.tabs.get("a")?.asSource.has("/b.md")).toBe(true);
  page.model.arrange("a", enterChat);
  page.model.findInUse();
  expect(page.state.find?.path).toBeNull();
  page.model.startFind("a", "/b.md");
  page.model.arrange("a", (tabs) => closeTab(tabs, "/b.md"));
  expect(page.state.find).toBeNull();
  page.model.openFile("a", "/c.png");
  expect(page.model.findInUse()).toBe(false);
});

test("lines wrap on a phone and not elsewhere, until the user chooses", () => {
  const page = new Page();
  expect(wraps(page.state)).toBe(false);
  page.narrow(true);
  expect(wraps(page.state)).toBe(true);
  page.model.toggleWrap();
  expect(wraps(page.state)).toBe(false);
  expect(wraps(new Page("/", page.layout).state)).toBe(false);
});
