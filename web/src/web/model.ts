// The page's state and the actions that change it. No DOM here: the browser
// reaches it through a `Host`, so tests drive it with a fake one.
//
// The page keeps no copy of anything it can derive. What it watches follows
// from the route and the listing; what it sends is what the user sees, which
// cannot change while it is on its way.

import type {
  Agent,
  AgentId,
  Command,
  Result,
  SessionEvent,
  SessionId,
  Snapshot,
} from "./session";
import type { Draft } from "./groups";
import { type Layout, parseLayout, serializeLayout } from "./layout";
import { type Notice, Notices } from "./notices";
import { type View, viewOf } from "./pages";
import { lastPicked, type Offer, offerOf, pick, settingsOf } from "./offer";
import { pathOf, type Route, routeKey, routeOf } from "./route";
import { receive, type ServerState } from "./state";
import type { ApprovalMode } from "../shared/urd";

/**
 * `open` once a snapshot has arrived. `stopped` once urd refuses this page's
 * protocol: only reloading the page reconnects.
 */
export type Link = "connecting" | "open" | "stopped";

/** What the user has composed for a session and not yet sent. */
type Composed = {
  text: string;
  images: readonly File[];
  /** The session's folder, where it goes as a draft if the session disappears. */
  cwd: string;
  /**
   * Set while it is on its way as a prompt: "encoding" until its images are
   * ready, when it can still be given back, then "sending" until urd answers.
   * It cannot change meanwhile, so what is sent is what is shown.
   */
  pending: false | "encoding" | "sending";
};

/** One setting on its way to a session. */

export type ConnectionEvents = {
  onMessage: (message: Snapshot | SessionEvent) => void;
  onLink: (link: Link) => void;
  /** urd refuses this page's protocol, for `reason`; the link stops. */
  onIncompatible: (reason: string) => void;
};

/** The link to urd, which reopens itself until closed. */
export type Socket = {
  /**
   * Carries out `command` and resolves with its result, or rejects with
   * urd's error, or at once while the link is not open.
   */
  send<T extends Command>(command: T): Promise<Result<T["type"]>>;
  /** Closes the link for good. */
  close(): void;
};

/** A string kept in the browser under one key. */
export type Stored = {
  /** The value; null if there is none, undefined if storage refuses. */
  read(): string | null | undefined;
  /** Keeps `value`, or removes it for null. Returns whether storage did. */
  write(value: string | null): boolean;
};

/** What the page needs of the browser. */
export type Host = {
  /** The address bar's path. */
  path(): string;
  /** Adds `path` to the browser's history, showing it in the address bar. */
  push(path: string): void;
  /** Calls `listener` when the user moves through history. Returns a stop. */
  onNavigate(listener: () => void): () => void;
  /** Whether the page is what the user's keys go to. */
  focused(): boolean;
  /** Calls `listener` when that changes. Returns a stop. */
  onFocus(listener: () => void): () => void;
  /**
   * Asks the user to let the page notify them, unless they have answered.
   * Browsers allow it only in answer to a click or key.
   */
  askToNotify(): void;
  /**
   * Shows `notice` outside the page if the user lets it, calling `open` once
   * they click it. Returns what withdraws it.
   */
  notify(notice: Notice, open: () => void): () => void;
  /**
   * Joins this browser's other pages. `listener` gets what the user views in
   * them, whenever that changes. Returns how to tell them what the user views
   * here, and how to leave.
   */
  join(listener: (views: readonly View[]) => void): {
    show(view: View | null): void;
    leave(): void;
  };
  connect(events: ConnectionEvents): Socket;
  /** `files` in base64, as urd takes images. Rejects if it wouldn't take them. */
  encode(files: readonly File[]): Promise<readonly string[]>;
  /** The layout, kept across visits. */
  layout: Stored;
  /** The refusal this tab last reloaded to get past. */
  reloadedFor: Stored;
  reload(): void;
};

export type Dialog =
  /** Asks for a path. A draft that asked gets the workspace once added. */
  | { kind: "addWorkspace"; draft: string | null }
  | { kind: "alert"; title: string; message: string };

export type State = Layout & {
  link: Link;
  /** Null until the first snapshot. */
  server: ServerState | null;
  route: Route;
  /** Whether the page is what the user's keys go to. */
  focused: boolean;
  /** What the user views in this browser's other pages. */
  elsewhere: readonly View[];
  /** The session this page's connection watches, as last asked. */
  watching: SessionId | null;
  drafts: ReadonlyMap<string, Draft>;
  composing: ReadonlyMap<SessionId, Composed>;
  /** The approvals whose answers are on their way, by ID. */
  answering: ReadonlySet<string>;
  dialog: Dialog | null;
};

function messageOf(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

/** Whether there is nothing in a prompt to send. */
export function blank({ text, images }: Pick<Composed, "text" | "images">) {
  return text.trim() === "" && images.length === 0;
}

/**
 * Whether a draft can be sent: it has text or an image, its agent is one of
 * `agents` and has said what it offers, and nothing of it is on its way.
 */
export function sendable(draft: Draft, agents: readonly Agent[] | undefined) {
  return (
    !blank(draft) &&
    !draft.pending &&
    draft.offer.state === "offered" &&
    agents?.some(({ id }) => id === draft.agent) === true
  );
}

export class Model {
  state: State;
  private readonly listeners = new Set<() => void>();
  private socket: Socket | null = null;
  private drafted = 0;
  /** The `unread` on its way to urd as read. */
  private reading: string | null = null;
  private readonly notices: Notices;
  private pages: ReturnType<Host["join"]> | null = null;

  constructor(private readonly host: Host) {
    this.state = {
      link: "connecting",
      server: null,
      route: { kind: "none" },
      focused: host.focused(),
      elsewhere: [],
      watching: null,
      drafts: new Map(),
      composing: new Map(),
      answering: new Set(),
      dialog: null,
      ...parseLayout(host.layout.read()),
    };
    this.notices = new Notices((notice, id) =>
      host.notify(notice, () => this.navigate({ kind: "session", id })),
    );
  }

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Connects and follows the address bar. Returns a function that stops. */
  start(): () => void {
    this.arrive(routeOf(this.host.path()));
    const stopNavigating = this.host.onNavigate(() =>
      this.arrive(routeOf(this.host.path())),
    );
    const stopFocusing = this.host.onFocus(() => {
      this.set({ focused: this.host.focused() });
      this.reconcile();
    });
    this.pages = this.host.join((elsewhere) => this.set({ elsewhere }));
    this.pages.show(viewOf(this.state));
    this.socket = this.host.connect({
      onMessage: (message) => this.onMessage(message),
      // A watch belongs to a connection: a new one has none yet.
      onLink: (link) => this.set({ link, watching: null }),
      onIncompatible: (reason) => this.catchUp(reason),
    });
    return () => {
      stopNavigating();
      stopFocusing();
      this.pages?.leave();
      this.pages = null;
      this.socket?.close();
      this.socket = null;
    };
  }

  private onMessage(message: Snapshot | SessionEvent) {
    // Caught up, so a later refusal may reload again.
    if (message.type === "snapshot") this.host.reloadedFor.write(null);
    const server = receive(this.state.server, message, this.state.watching);
    this.set({ server });
    if (message.type === "snapshot") {
      // What the last connection left unanswered.
      for (const draft of this.state.drafts.values()) {
        if (draft.offer.state !== "offered") void this.askModels(draft);
      }
      // A snapshot lists every session urd has.
      this.adoptOrphans();
    }
    this.reconcile();
  }

  /**
   * Turns what is composed for sessions urd does not list, as after its data
   * was wiped, into drafts in their folders, so it stays
   * somewhere the user can find it.
   */
  private adoptOrphans() {
    const { server, composing, route } = this.state;
    if (server === null) return;
    const orphans = [...composing].filter(
      ([session, composed]) =>
        !server.sessions.has(session) && !blank(composed),
    );
    if (orphans.length === 0) return;
    const left = new Map(composing);
    for (const [session, { text, images, cwd }] of orphans) {
      left.delete(session);
      const draft = this.addDraft(cwd, text, images);
      if (route.kind === "session" && route.id === session) {
        this.navigate({ kind: "draft", id: draft.id });
      }
    }
    this.set({ composing: left });
  }

  /**
   * urd refuses this page's protocol. A page holding nothing unsent reloads
   * to get the current one, once per refusal. A page holding unsent text, or
   * one that has reloaded for this refusal already or cannot remember doing
   * so, says so instead, leaving the text to copy.
   */
  private catchUp(reason: string) {
    const unsent = this.unsent();
    // Only a tab that can read the marker back knows it has not looped.
    const previous = this.host.reloadedFor.read();
    if (
      !unsent &&
      previous !== undefined &&
      previous !== reason &&
      this.host.reloadedFor.write(reason)
    ) {
      this.host.reload();
      return;
    }
    this.set({
      link: "stopped",
      watching: null,
      dialog: {
        kind: "alert",
        title: "Ur Changed",
        message: unsent
          ? "Ur has been updated and this page can no longer reach it. Copy what you haven’t sent, then reload the page."
          : `This page and urd are from different builds: ${reason}. Reload once they match.`,
      },
    });
  }

  /** Whether a draft or a composer holds anything the user has not sent. */
  private unsent() {
    const { drafts, composing } = this.state;
    return [...drafts.values(), ...composing.values()].some(
      (prompt) => !blank(prompt),
    );
  }

  // Navigation

  /**
   * Shows `route`, recording it in the browser's history.
   */
  navigate(route: Route) {
    const path = pathOf(route);
    if (path !== this.host.path()) this.host.push(path);
    this.arrive(route);
  }

  /** Shows `route`, which the address bar already holds. */
  private arrive(route: Route) {
    if (routeKey(route) !== routeKey(this.state.route)) this.set({ route });
    this.reconcile();
  }

  /**
   * Brings the connection in line with the page: it watches the session the
   * route shows while it is listed, and nothing otherwise. What the user sees
   * of that session is read.
   */
  private reconcile() {
    const { link, server, route, watching } = this.state;
    if (link !== "open" || server === null) return;
    const target =
      route.kind === "session" && server.sessions.has(route.id)
        ? route.id
        : null;
    if (target !== watching) {
      this.set({ watching: target, server: { ...server, watched: null } });
      void this.run("Can’t Show Session", {
        type: "session.watch",
        session: target,
      });
      return;
    }
    const { watched } = server;
    if (this.state.focused && watched !== null && watched.unread !== null) {
      void this.markRead(watched.id, watched.unread);
    }
  }

  private async markRead(session: SessionId, unread: string) {
    if (this.reading === unread) return;
    this.reading = unread;
    try {
      await this.request({ type: "session.read", session, unread });
    } catch {
      // Still unread, so the next message or focus tries again.
    }
    if (this.reading === unread) this.reading = null;
  }

  // Workspaces

  showAddWorkspace(draft: string | null = null) {
    this.set({ dialog: { kind: "addWorkspace", draft } });
  }

  closeDialog = () => {
    this.set({ dialog: null });
  };

  /**
   * Adds the workspace at `path`. A draft that asked for it moves there; one
   * asked for from the sidebar gets a new draft there, unless the user has
   * moved on meanwhile.
   */
  async addWorkspace(path: string, draft: string | null) {
    const from = routeKey(this.state.route);
    if (draft !== null && !this.hold(draft, "moving")) return;
    const result = await this.run("Can’t Add Workspace", {
      type: "workspace.add",
      path,
    });
    if (draft !== null) {
      this.release(draft, result?.path);
    } else if (result && routeKey(this.state.route) === from) {
      this.newDraft(result.path);
    }
  }

  /** Unlists a workspace. Its sessions keep their group while they last. */
  async removeWorkspace(path: string) {
    await this.run("Can’t Remove Workspace", {
      type: "workspace.remove",
      path,
    });
  }

  toggleCollapsed(path: string) {
    const collapsed = new Set(this.state.collapsed);
    if (!collapsed.delete(path)) collapsed.add(path);
    this.setLayout({ collapsed });
  }

  // Drafts

  /** Shows a draft in `cwd`, reusing an untouched one there. */
  newDraft(cwd: string) {
    const unused = [...this.state.drafts.values()].find(
      (draft) =>
        draft.cwd === cwd &&
        blank(draft) &&
        !draft.customized &&
        !draft.pending,
    );
    const draft = unused ?? this.addDraft(cwd, "", []);
    this.navigate({ kind: "draft", id: draft.id });
  }

  private addDraft(cwd: string, text: string, images: readonly File[]) {
    const agent = this.state.server?.agents[0];
    if (agent === undefined) throw new Error("urd runs no agents");
    const draft: Draft = {
      // Drafts live only in this page. (crypto.randomUUID needs a secure
      // context, which plain HTTP to a LAN address is not.)
      id: `draft-${++this.drafted}`,
      cwd,
      agent: agent.id,
      offer: { state: "asking" },
      text,
      images,
      mode: "yolo",
      customized: false,
      pending: false,
    };
    void this.askModels(draft);
    return draft;
  }

  /**
   * Keeps `draft`, asking its agent what it offers. The answer applies only
   * while the draft waits for it, not once it has moved to another agent or
   * asked again. The draft starts on what the user last ran the agent on.
   */
  private async askModels(draft: Draft) {
    const { id, agent } = draft;
    const asking: Offer = { state: "asking" };
    this.putDraft({ ...draft, offer: asking });
    let offer: Offer;
    try {
      const { models } = await this.request({ type: "agent.models", agent });
      const sessions = this.state.server?.sessions.values() ?? [];
      const last = lastPicked(sessions, agent);
      offer = offerOf(models, last["model"], last["effort"]);
    } catch (error) {
      offer = { state: "failed", message: messageOf(error) };
    }
    const waiting = this.state.drafts.get(id);
    if (waiting?.offer === asking) this.putDraft({ ...waiting, offer });
  }

  /** Changes a draft, unless it is pending. */
  editDraft(
    id: string,
    change: Partial<Pick<Draft, "cwd" | "text" | "images" | "mode">>,
  ) {
    const draft = this.state.drafts.get(id);
    if (!draft || draft.pending) return;
    const customized = draft.customized || change.mode !== undefined;
    this.putDraft({ ...draft, ...change, customized });
  }

  /** Moves a draft to `agent`, unless it is pending or on it already. */
  chooseAgent(id: string, agent: AgentId) {
    const draft = this.state.drafts.get(id);
    if (!draft || draft.pending || draft.agent === agent) return;
    void this.askModels({ ...draft, agent, customized: true });
  }

  /** Picks `value` for a draft's `setting`, one its agent offers, unless it is pending. */
  pickSetting(id: string, setting: string, value: string) {
    const draft = this.state.drafts.get(id);
    if (!draft || draft.pending) return;
    const offer = pick(draft.offer, setting, value);
    this.putDraft({ ...draft, offer, customized: true });
  }

  /** Asks a draft's agent again what it offers, once it has failed to say. */
  retryModels(id: string) {
    const draft = this.state.drafts.get(id);
    if (draft?.offer.state === "failed") void this.askModels(draft);
  }

  /** Discards a draft, unless it is pending. */
  discardDraft(id: string) {
    const draft = this.state.drafts.get(id);
    if (!draft || draft.pending) return;
    this.dropDraft(id);
    const { route } = this.state;
    if (route.kind === "draft" && route.id === id) {
      this.navigate({ kind: "none" });
    }
  }

  /**
   * Starts a session with the draft as its first prompt, showing the session
   * if the draft is still what the page shows. The draft stays until urd has
   * a session for it, so a refused one keeps its prompt.
   */
  async submitDraft(id: string) {
    const draft = this.state.drafts.get(id);
    if (!draft || !sendable(draft, this.state.server?.agents)) return;
    this.host.askToNotify();
    this.hold(id, "starting");
    const { agent, cwd, text, images, mode } = draft;
    const picked = settingsOf(draft.offer).map(({ id, value }) => [id, value]);
    const started = await this.attempt("Can’t Start Session", async () =>
      this.request({
        type: "session.create",
        agent,
        cwd,
        settings: Object.fromEntries(picked) as Record<string, string>,
        mode,
        text,
        images: await this.host.encode(images),
      }),
    );
    if (started === undefined) {
      this.release(id);
      return;
    }
    this.dropDraft(id);
    const { route } = this.state;
    if (route.kind === "draft" && route.id === id) {
      this.navigate({ kind: "session", id: started.session });
    }
  }

  /** Marks a draft pending. Returns false if it is gone or pending already. */
  private hold(id: string, pending: "moving" | "starting") {
    const draft = this.state.drafts.get(id);
    if (!draft || draft.pending) return false;
    this.putDraft({ ...draft, pending });
    return true;
  }

  /** Ends a draft's pending command, moving it to `cwd` if given. */
  private release(id: string, cwd?: string) {
    const draft = this.state.drafts.get(id);
    if (!draft) return;
    this.putDraft({ ...draft, cwd: cwd ?? draft.cwd, pending: false });
  }

  private putDraft(draft: Draft) {
    this.set({ drafts: new Map(this.state.drafts).set(draft.id, draft) });
  }

  private dropDraft(id: string) {
    const drafts = new Map(this.state.drafts);
    drafts.delete(id);
    this.set({ drafts });
  }

  // Sessions

  /**
   * Changes what is composed for `session`, a listed session, unless it is
   * being sent.
   */
  compose(
    session: SessionId,
    change: Partial<Pick<Composed, "text" | "images">>,
  ) {
    const listed = this.state.server?.sessions.get(session);
    const composed = this.state.composing.get(session);
    if (!listed || composed?.pending) return;
    this.putComposed(session, {
      text: "",
      images: [],
      ...composed,
      ...change,
      cwd: listed.origin,
      pending: false,
    });
  }

  /**
   * Sends what is composed for `session` as a prompt, which starts a turn
   * or steers the one running. It clears once urd takes it, and one refused,
   * or given back before it went to urd, stays in the composer.
   */
  async send(session: SessionId) {
    const composed = this.state.composing.get(session);
    if (!composed || blank(composed) || composed.pending) return;
    this.host.askToNotify();
    const encoding: Composed = { ...composed, pending: "encoding" };
    this.putComposed(session, encoding);
    const images = await this.attempt("Can’t Send", () =>
      this.host.encode(composed.images),
    );
    // It was given back meanwhile.
    if (this.state.composing.get(session) !== encoding) return;
    if (images === undefined) {
      this.giveBack(session);
      return;
    }
    this.putComposed(session, { ...composed, pending: "sending" });
    const sent = await this.run("Can’t Send", {
      type: "session.prompt",
      session,
      text: composed.text,
      images,
    });
    this.putComposed(session, sent === undefined ? composed : null);
  }

  /** Gives back the prompt for `session` if it has yet to go to urd. */
  private giveBack(session: SessionId) {
    const composed = this.state.composing.get(session);
    if (composed?.pending !== "encoding") return;
    this.putComposed(session, { ...composed, pending: false });
  }

  /** Keeps what is composed for `session`; nothing for null or an empty prompt. */
  private putComposed(session: SessionId, composed: Composed | null) {
    const composing = new Map(this.state.composing);
    const empty = !composed?.text && !composed?.images.length;
    if (composed && !empty) composing.set(session, composed);
    else composing.delete(session);
    this.set({ composing });
  }

  /** Chooses `value` for a session's `setting`, which its agent applies once idle. */
  async configure(session: SessionId, setting: string, value: string) {
    await this.run("Can’t Change Settings", {
      type: "session.configure",
      session,
      setting,
      value,
    });
  }

  async setMode(session: SessionId, mode: ApprovalMode) {
    await this.run("Can’t Change Approvals", {
      type: "session.mode",
      session,
      mode,
    });
  }

  /** Runs a call waiting for approval, unless an answer to it is on its way. */
  async allow(session: SessionId, approval: string) {
    await this.answer(approval, "Can’t Allow the Call", {
      type: "session.allow",
      session,
      approval,
    });
  }

  /** Refuses a call waiting for approval, unless an answer to it is on its way. */
  async deny(session: SessionId, approval: string, reason: string) {
    await this.answer(approval, "Can’t Deny the Call", {
      type: "session.deny",
      session,
      approval,
      reason,
    });
  }

  /** Sends one answer to `approval` at a time. */
  private async answer(
    approval: string,
    title: string,
    command: Extract<Command, { type: "session.allow" | "session.deny" }>,
  ) {
    if (this.state.answering.has(approval)) return;
    this.set({ answering: new Set(this.state.answering).add(approval) });
    await this.run(title, command);
    const answering = new Set(this.state.answering);
    answering.delete(approval);
    this.set({ answering });
  }

  /** Ends the turn, and gives back a prompt that would follow it. */
  async cancel(session: SessionId) {
    this.giveBack(session);
    await this.run("Can’t Stop the Turn", { type: "session.cancel", session });
  }

  /** Closes the session, and gives back a prompt that would open it again. */
  async stop(session: SessionId) {
    this.giveBack(session);
    await this.run("Can’t Close Session", { type: "session.stop", session });
  }

  async archive(session: SessionId) {
    await this.run("Can’t Archive Session", {
      type: "session.archive",
      session,
    });
  }

  async unarchive(session: SessionId) {
    await this.run("Can’t Unarchive Session", {
      type: "session.unarchive",
      session,
    });
  }

  /** Asks one of `session`'s shell commands to end. */
  async stopProcess(session: SessionId, process: string) {
    await this.run("Can’t Stop the Process", {
      type: "session.stopProcess",
      session,
      process,
    });
  }

  // Layout

  toggleSidebar() {
    this.setLayout({ sidebarShown: !this.state.sidebarShown });
  }

  setSidebarWidth(sidebarWidth: number) {
    this.setLayout({ sidebarWidth });
  }

  toggleProcesses() {
    this.setLayout({ processesShown: !this.state.processesShown });
  }

  setProcessesWidth(processesWidth: number) {
    this.setLayout({ processesWidth });
  }

  // Plumbing

  private async request<T extends Command>(command: T) {
    if (!this.socket) throw new Error("Ur is not connected.");
    return this.socket.send(command);
  }

  /** Sends `command`, as `attempt` does. */
  private run<T extends Command>(title: string, command: T) {
    return this.attempt(title, () => this.request(command));
  }

  /** Does `work`; on failure shows an alert titled `title` and resolves undefined. */
  private async attempt<T>(title: string, work: () => Promise<T>) {
    try {
      return await work();
    } catch (error) {
      this.set({ dialog: { kind: "alert", title, message: messageOf(error) } });
      return undefined;
    }
  }

  private setLayout(change: Partial<Layout>) {
    this.set(change);
    // A browser that keeps nothing still lays out this visit.
    this.host.layout.write(serializeLayout(this.state));
  }

  private set(change: Partial<State>) {
    const before = this.state;
    this.state = { ...before, ...change };
    this.notices.follow(before, this.state);
    if (
      before.focused !== this.state.focused ||
      before.route !== this.state.route
    ) {
      this.pages?.show(viewOf(this.state));
    }
    for (const listener of this.listeners) listener();
  }
}
