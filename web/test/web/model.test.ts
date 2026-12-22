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
  draftAgent,
  sendable,
  type Stored,
} from "../../src/web/model";
import type { Setting } from "../../src/web/urd";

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
const plain = defaults.map((setting) => ({ ...setting, value: "plain" }));

const ready: Agent = {
  id: "test",
  name: "Test",
  status: {
    state: "ready",
    settings: defaults,
  },
};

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
    agents: [ready],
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

/** A snapshot from a server whose agent is still starting. */
function starting(...sessions: SessionSummary[]): Snapshot {
  return {
    ...snapshot(...sessions),
    agents: [{ ...ready, status: { state: "starting" } }],
  };
}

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
  page.connect(starting());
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

/** Shows a new draft saying `text`, and returns its id. */
function draft(page: Page, text: string) {
  page.model.newDraft(work);
  const { route } = page.state;
  if (route.kind !== "draft") throw new Error("expected a draft");
  page.model.editDraft(route.id, { text });
  return route.id;
}

/** The session.create commands sent so far. */
function creates(page: Page) {
  return page.commands().filter(({ type }) => type === "session.create");
}

test("a draft starts a session with its first prompt, and a refused one keeps it", async () => {
  const page = new Page();
  page.connect(snapshot());
  const id = draft(page, "Fix the bug");
  const refused = page.model.submitDraft(id);
  expect(page.last("session.create").command).toEqual({
    type: "session.create",
    agent: "test",
    cwd: work,
    mode: "yolo",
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
  page.last("session.create").resolve({ session: "s9" });
  await Promise.resolve();
  await Promise.resolve();
  // The draft shows until its prompt is taken.
  expect(page.state.route).toEqual({ kind: "draft", id });
  expect(page.last("session.prompt").command).toEqual({
    type: "session.prompt",
    session: "s9",
    text: "Fix the bug",
  });
  page.last("session.prompt").resolve(null);
  await accepted;
  expect(page.state.drafts.size).toBe(0);
  expect(page.state.route).toEqual({ kind: "session", id: "s9" });
  expect(page.path).toBe("/session/s9");
  expect(page.commands().at(-1)).toEqual(watch("s9"));
});

test("a draft whose session's agent fails to start leaves its text in that session's composer", async () => {
  const page = new Page();
  page.connect(snapshot());
  const id = draft(page, "Fix the bug");
  const submitted = page.model.submitDraft(id);
  page.emit({ type: "session", session: summary("s9") });
  page.last("session.create").resolve({ session: "s9" });
  await Promise.resolve();
  await Promise.resolve();
  page.last("session.prompt").reject(new Error("exited during startup"));
  await submitted;
  expect(page.state.drafts.size).toBe(0);
  expect(page.state.route).toEqual({ kind: "session", id: "s9" });
  expect(page.state.composing.get("s9")).toMatchObject({
    text: "Fix the bug",
    pending: false,
  });
  expect(page.state.dialog).toMatchObject({ message: "exited during startup" });
});

test("a draft on the agent's defaults waits for the agent to say what they are", () => {
  const page = new Page();
  page.connect(starting());
  const id = draft(page, "Go");
  const shown = page.state.drafts.get(id);
  if (shown === undefined) throw new Error("expected the draft");
  expect(sendable(shown, page.state.server?.agents[0])).toBeFalse();
  void page.model.submitDraft(id);
  expect(creates(page)).toEqual([]);
  page.emit({ type: "agent", agent: ready });
  expect(sendable(shown, page.state.server?.agents[0])).toBeTrue();
});

test("a draft's mode is what it sends, and New Session reuses only an untouched draft", () => {
  const page = new Page();
  page.connect(snapshot());
  const id = draft(page, "");
  page.model.newDraft(work);
  expect(page.state.route).toEqual({ kind: "draft", id });

  page.model.editDraft(id, { settings: plain });
  page.model.newDraft(work);
  expect(page.state.route).not.toEqual({ kind: "draft", id });
  const manual = draft(page, "");
  page.model.editDraft(manual, { mode: "manual" });
  page.model.newDraft(work);
  expect(page.state.route).not.toEqual({ kind: "draft", id: manual });
  expect(page.state.drafts.size).toBe(3);

  page.model.editDraft(id, { text: "Go" });
  void page.model.submitDraft(id);
  expect(page.last("session.create").command).toMatchObject({ mode: "yolo" });
  // What is on its way cannot change.
  page.model.editDraft(id, { mode: "manual", settings: null });
  expect(page.state.drafts.get(id)).toMatchObject({
    mode: "yolo",
    settings: plain,
  });
});

test("a draft waits for the workspace it asked for, and keeps its own if refused", async () => {
  const page = new Page();
  page.connect(snapshot());
  const id = draft(page, "Go");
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
    pending: true,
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
  const first = draft(page, "First");
  const second = draft(page, "Second");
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
    await Promise.resolve();
    await Promise.resolve();
    page.last("session.prompt").resolve(null);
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

test("a page holding unsent text never reloads by itself", () => {
  const drafting = new Page();
  drafting.connect(snapshot());
  const id = draft(drafting, "Half a thought");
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
  const waiting = { id: "x", tool: "write", directory: work, input: "{}" };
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

test("a draft whose agent the server no longer offers waits until the user picks another", () => {
  const page = new Page();
  const pi: Agent = { ...ready, id: "pi", name: "Pi" };
  page.connect({ ...snapshot(), agents: [ready, pi] });
  const id = draft(page, "Go");
  page.model.editDraft(id, { settings: plain });
  page.model.chooseAgent(id, "pi");
  // Picks belong to the agent they were made on.
  expect(page.state.drafts.get(id)).toMatchObject({
    agent: "pi",
    settings: null,
  });
  page.model.editDraft(id, { settings: plain });
  // Choosing the agent it is already on keeps them.
  page.model.chooseAgent(id, "pi");
  expect(page.state.drafts.get(id)?.settings).not.toBeNull();

  // A restarted server offers only the first.
  page.disconnect();
  page.connect(snapshot());
  const shown = () => {
    const found = page.state.drafts.get(id);
    if (found === undefined) throw new Error("expected the draft");
    return found;
  };
  const agents = () => page.state.server?.agents;
  expect(draftAgent(shown(), agents())).toBeUndefined();
  expect(sendable(shown(), draftAgent(shown(), agents()))).toBeFalse();
  void page.model.submitDraft(id);
  expect(creates(page)).toEqual([]);

  page.model.chooseAgent(id, "test");
  expect(shown()).toMatchObject({ agent: "test", text: "Go", settings: null });
  expect(sendable(shown(), draftAgent(shown(), agents()))).toBeTrue();
});

test("a draft's picks pin the agent they were made on, so a new first agent does not take them", () => {
  const page = new Page();
  const pi: Agent = { ...ready, id: "pi", name: "Pi" };
  page.connect({ ...snapshot(), agents: [ready, pi] });
  const id = draft(page, "Go");
  page.model.editDraft(id, { text: "Go on" });
  expect(page.state.drafts.get(id)?.agent).toBeNull();
  page.model.editDraft(id, { settings: plain });
  expect(page.state.drafts.get(id)?.agent).toBe("test");

  // A restarted server lists Pi first.
  page.disconnect();
  page.connect({ ...snapshot(), agents: [pi, ready] });
  void page.model.submitDraft(id);
  expect(page.last("session.create").command).toMatchObject({ agent: "test" });
});
