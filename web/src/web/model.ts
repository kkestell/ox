// The page's state and the actions that change it. No DOM here: the browser
// reaches it through a `Host`, so tests drive it with a fake one.
//
// The page keeps no copy of anything it can derive. What it watches follows
// from the route and the listing; what it sends is what the user sees, which
// cannot change while it is on its way.

import {
  type AgentId,
  type Command,
  type Contents,
  pageEntries,
  type Passage,
  type Result,
  type SessionEvent,
  type SessionId,
  type Snapshot,
} from "./session";
import {
  type Draft,
  folderName,
  groups,
  sessionTitle,
  workspaceName,
} from "./groups";
import { isImage } from "./files";
import { answered, type Find, type FindAnswer, stepped } from "./find";
import {
  type Layout,
  panelWidths,
  parseLayout,
  serializeLayout,
  wraps,
} from "./layout";
import { type Notice, Notices } from "./notices";
import {
  lastPicked,
  missingModel,
  narrow,
  type Offered,
  picksFrom,
  picksOf,
} from "./offer";
import type { Files, Lines } from "./references";
import { type Panel, pathOf, type Route, routeOf } from "./route";
import {
  type Found,
  isAnswered,
  resultsOf,
  type Search,
  wordsOf,
} from "./search";
import {
  type Chosen,
  opened,
  type Pairing,
  type SearchKey,
  type Servers,
  type Settings,
  type Ticked,
  toggleEffort,
  toggleModel,
} from "./settings";
import type { Listed } from "./skills";
import { receive, type ServerState } from "./state";
import {
  chatOnScreen,
  fileInUse,
  isOpen,
  openFile,
  showSource,
  type Tabs,
  tabsOf,
} from "./tabs";
import {
  blank,
  type Composed,
  type Images,
  parseUnsent,
  serializeUnsent,
  type Unsent,
  unsentImages,
} from "./unsent";
import type { Sharing } from "../shared/api";
import type {
  ApprovalMode,
  ChangedFile,
  Comparison,
  Diff,
  FolderEntry,
  HarnessModel,
  McpServerDraft,
  Prompt,
  Purpose,
} from "../shared/oxd";

/** `open` once a snapshot has arrived. */
export type Link = "connecting" | "open";

export type ConnectionEvents = {
  onMessage: (message: Snapshot | SessionEvent) => void;
  onLink: (link: Link) => void;
};

/** The link to oxd, which reopens itself until closed. */
export type Socket = {
  /**
   * Carries out `command` and resolves with its result, or rejects with
   * oxd's error, or at once while the link is not open.
   */
  send<T extends Command>(command: T): Promise<Result<T["type"]>>;
  /** Closes the link for good. */
  close(): void;
};

/** A string kept in the browser under one key. */
export type Stored = {
  /** The value, or null if there is none. */
  read(): string | null;
  write(value: string): void;
};

/** The images of what the user has not sent, kept in the browser. */
export type SavedImages = {
  read(): Images;
  /** Keeps these alone. Each file list that is the same object is unchanged. */
  write(images: Images): void;
};

/** What the page needs of the browser. */
export type Host = {
  /** The address bar's path. */
  path(): string;
  /** Adds `path` to the browser's history, showing it in the address bar. */
  push(path: string): void;
  /** Changes the current history entry without adding another. */
  replace(path: string): void;
  /** Moves to the history entry before the current one, as the user can. */
  back(): void;
  /** Calls `listener` when the user moves through history. Returns a stop. */
  onNavigate(listener: () => void): () => void;
  /** Whether the page has room for only one pane at a time, as on a phone. */
  onePane(): boolean;
  /** Calls `listener` when that changes. Returns a stop. */
  onPanes(listener: () => void): () => void;
  /** Whether the page is what the user's keys go to. */
  focused(): boolean;
  /** Calls `listener` when that changes. Returns a stop. */
  onFocus(listener: () => void): () => void;
  /**
   * Asks the user to let the page notify them, unless they have answered.
   * Browsers allow it only in answer to a click or key.
   */
  askToNotify(): void;
  copy(text: string): Promise<void>;
  /**
   * Shows `notice` outside the page if the user lets it, calling `open` once
   * they click it. Returns what withdraws it.
   */
  notify(notice: Notice, open: () => void): () => void;
  connect(events: ConnectionEvents): Socket;
  /** `files` in base64, as oxd takes images. Rejects if it wouldn't take them. */
  encode(files: readonly File[]): Promise<readonly string[]>;
  /** The file of a message's image with ID `id`. */
  image(id: string): Promise<File>;
  /** Where other devices can open the page. */
  sharing(): Promise<Sharing>;
  /** Has them open it at `address`, one of this computer's, or nowhere. */
  share(address: string | null): Promise<Sharing>;
  /** The layout, kept across visits. */
  layout: Stored;
  /** What the user has not sent, kept across visits, and its images. */
  unsent: Stored;
  images: SavedImages;
};

export type Dialog =
  /** Asks for a path. A draft that asked gets the workspace once added. */
  | { kind: "addWorkspace"; draft: string | null }
  /** Asks what to call the workspace at `path`. */
  | { kind: "renameWorkspace"; path: string; name: string }
  /** Asks whether to remove the workspace at `path`, which goes by `name`. */
  | { kind: "removeWorkspace"; path: string; name: string }
  | { kind: "removeMcpServer"; name: string }
  /** Asks what to call `session`. */
  | { kind: "renameSession"; session: SessionId; title: string }
  /** Asks whether to delete `session` and its `children`, by their number. */
  | {
      kind: "deleteSession";
      session: SessionId;
      title: string;
      children: number;
    }
  /** Asks whether to unpair every device. */
  | { kind: "unpair" }
  | { kind: "alert"; title: string; message: string };

/** What oxd answered, or why it could not. */
export type Answer<T> = { value: T } | { error: string };

/**
 * A queued prompt the user is changing. oxd has it as it was until they save
 * it, so its turn can begin first.
 */
export type Edit = Composed & {
  /** The prompt's ID. */
  prompt: number;
  /** Set while it is on its way. It cannot change meanwhile. */
  pending: boolean;
  /** Whether the user has changed it. */
  changed: boolean;
};

/**
 * How a prompt goes to a session with a turn under way: `send` steers the
 * turn, `queue` waits for a turn of its own, and `stopAndSend` stops the turn
 * and begins the next.
 */
export type Submit = "send" | "queue" | "stopAndSend";

export type State = Layout &
  Unsent & {
    link: Link;
    /** Null until the first snapshot. */
    server: ServerState | null;
    route: Route;
    /** Whether the page is what the user's keys go to. */
    focused: boolean;
    /** Whether the page has room for only one pane at a time, as on a phone. */
    onePane: boolean;
    /** The tabs of each session that has had a file open. */
    tabs: ReadonlyMap<SessionId, Tabs>;
    /** The folders open in each session's files, by absolute path. */
    openFolders: ReadonlyMap<SessionId, ReadonlySet<string>>;
    /** What agents called the files they named, by the directory each was in. */
    files: ReadonlyMap<string, Files>;
    /**
     * What the user searches the sessions for, in place of the session list.
     * It has text, except on a phone, which opens it first.
     */
    search: Search | null;
    /** The entry the route's session opened at, from a search. */
    found: Found | null;
    /** What the user finds in the route's session, while the bar for it shows. */
    find: Find | null;
    /** The session this page's connection watches, as last asked. */
    watching: SessionId | null;
    /** The approvals whose answers are on their way, by ID. */
    answering: ReadonlySet<string>;
    /** What each agent offers drafts, sessions and Settings. */
    offers: ReadonlyMap<AgentId, Offered>;
    /** The queued prompt being changed in each session. */
    editing: ReadonlyMap<SessionId, Edit>;
    /** The sessions with a prompt on its way. They take one at a time. */
    sending: ReadonlySet<SessionId>;
    /**
     * What went wrong with the last thing the user did in the composer of each
     * session or draft, by ID.
     */
    errors: ReadonlyMap<string, string>;
    dialog: Dialog | null;
    /** The settings while they are open. An alert can show over them. */
    settings: Settings | null;
  };

function messageOf(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

/** A draft waits for its agent and for a new pick if its model disappeared. */
export function sendable(draft: Draft, { server, offers }: State) {
  const offer = offers.get(draft.agent);
  return (
    !blank(draft) &&
    !draft.pending &&
    offer?.state === "offered" &&
    missingModel(offer, draft.picks) === undefined &&
    server?.agents.some(({ id }) => id === draft.agent) === true
  );
}

export class Model {
  state: State;
  private readonly listeners = new Set<() => void>();
  private socket: Socket | null = null;
  /** The `unread` on its way to oxd as read. */
  private reading: string | null = null;
  /** The directories whose repositories oxd was last asked to look at. */
  private surveying = "";
  /** Whether earlier entries of the watched session are on their way. */
  private extending = false;
  /** Whether oxd is searching. */
  private searching = false;
  /** Whether oxd is finding matches in a conversation. */
  private matching = false;
  /** What the user found last, which the bar has as it opens again. */
  private lastFind = "";
  /** The paths to ask oxd for next, by the directory of the agents' sessions. */
  private readonly finding = new Map<string, Set<string>>();
  /** How often the settings have opened. */
  private openings = 0;
  private readonly notices: Notices;

  constructor(private readonly host: Host) {
    this.state = {
      link: "connecting",
      server: null,
      route: routeOf(host.path()),
      focused: host.focused(),
      onePane: host.onePane(),
      tabs: new Map(),
      openFolders: new Map(),
      files: new Map(),
      search: null,
      found: null,
      find: null,
      watching: null,
      answering: new Set(),
      offers: new Map(),
      editing: new Map(),
      sending: new Set(),
      errors: new Map(),
      dialog: null,
      settings: null,
      ...parseLayout(host.layout.read()),
      ...parseUnsent(host.unsent.read(), host.images.read()),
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
    const stopNavigating = this.host.onNavigate(() =>
      this.arrive(routeOf(this.host.path())),
    );
    const stopFocusing = this.host.onFocus(() => {
      this.set({ focused: this.host.focused() });
      // The user may have changed files elsewhere.
      if (this.state.focused) this.surveying = "";
      this.reconcile();
    });
    const stopFitting = this.host.onPanes(() => {
      this.set({ onePane: this.host.onePane() });
      this.reconcile();
    });
    this.socket = this.host.connect({
      onMessage: (message) => this.onMessage(message),
      // A watch belongs to a connection: a new one has none yet.
      onLink: (link) => this.set({ link, watching: null }),
    });
    return () => {
      stopNavigating();
      stopFocusing();
      stopFitting();
      this.socket?.close();
      this.socket = null;
    };
  }

  private onMessage(message: Snapshot | SessionEvent) {
    const server = receive(this.state.server, message, this.state.watching);
    this.set({ server });
    if (message.type === "snapshot") {
      this.surveying = "";
      // What the last connection left unanswered.
      if (this.state.drafts.size > 0) this.askModels();
      this.settleDrafts();
      const { search } = this.state;
      if (search) this.set({ search: { ...search, answer: null } });
      void this.findPassages();
      const { find } = this.state;
      // The last connection can have left it unanswered.
      if (find?.path === null && find.answer) {
        const answer = { ...find.answer, newest: null };
        this.set({ find: { ...find, answer } });
      }
    }
    if (message.type === "snapshot" || message.type === "workspaces") {
      const listed = new Set(message.workspaces.map(({ path }) => path));
      for (const { id, cwd } of this.state.drafts.values()) {
        if (!listed.has(cwd)) this.discardDraft(id);
      }
    }
    if (message.type === "snapshot" || message.type === "sessions.deleted") {
      this.dropUnlisted();
    }
    if (message.type === "sessions.deleted") {
      const { route } = this.state;
      if (route.kind === "session" && message.sessions.includes(route.id)) {
        // Back should not return to it.
        this.host.replace(pathOf({ kind: "none" }));
        this.arrive({ kind: "none" });
      }
    }
    if (server?.watched) this.recoverEdit(server.watched.id);
    void this.findMatches();
    this.reconcile();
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

  /**
   * Shows `route`, which the address bar already holds. A draft left with
   * nothing in it ends.
   */
  private arrive(route: Route) {
    const left = this.state.route;
    const { found } = this.state;
    if (found && !(route.kind === "session" && route.id === found.session)) {
      this.set({ found: null });
    }
    if (pathOf(route) !== pathOf(left)) {
      this.set({ route, find: null });
      const draft = left.kind === "draft" && this.state.drafts.get(left.id);
      if (draft && blank(draft)) this.discardDraft(draft.id);
    }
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
    void this.survey(server);
    const target =
      route.kind === "session" && server.sessions.has(route.id)
        ? route.id
        : null;
    if (target !== watching) {
      const watched = server.watched?.id === target ? server.watched : null;
      this.set({ watching: target, server: { ...server, watched } });
      void this.run("Can’t Show Session", {
        type: "session.watch",
        session: target,
      });
      return;
    }
    const { watched } = server;
    if (
      this.state.focused &&
      watched !== null &&
      watched.unread !== null &&
      chatOnScreen(this.state) === watched.id
    ) {
      void this.markRead(watched.id, watched.unread);
    }
    void this.reachFound();
  }

  /**
   * Has oxd look at the repositories of the directories the page shows, once
   * for each set of them. It looks again itself after agents work there.
   */
  private async survey({ workspaces, sessions }: ServerState) {
    const directories = new Set(workspaces.map(({ path }) => path));
    for (const { archived, origin, cwd } of sessions.values()) {
      directories.add(origin);
      if (!archived) directories.add(cwd);
    }
    const key = JSON.stringify([...directories].sort());
    if (key === this.surveying) return;
    this.surveying = key;
    try {
      await this.request({
        type: "repositories.refresh",
        directories: [...directories],
      });
    } catch {
      // The link is down, and the next one asks again.
      return;
    }
    const { server } = this.state;
    if (server !== null) this.set({ server: { ...server, surveyed: true } });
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

  /**
   * Reads more of the watched session's transcript, before what the page has
   * of it, unless that is all, more is on its way or the link is down.
   */
  async readEarlier(count = pageEntries) {
    const { link, server } = this.state;
    const watched = server?.watched;
    const before = watched?.entries[0]?.id ?? 0;
    if (link !== "open" || !watched || before === 0 || this.extending) return;
    this.extending = true;
    const read = await this.run("Can’t Show Earlier Messages", {
      type: "session.readEarlier",
      session: watched.id,
      before,
      count,
    });
    this.extending = false;
    // Asked for once: where it can't be reached, the transcript shows its end.
    if (read === undefined) {
      const { find } = this.state;
      this.set({ found: null, find: find && { ...find, current: null } });
    }
    await this.reachFound();
  }

  /** Reads back to the entry a find or a search led to, and some before it. */
  private async reachFound() {
    const { find, found, server } = this.state;
    const watched = server?.watched;
    const match = find?.path === null ? find.current : null;
    const to = find && match ? { ...match, session: find.session } : found;
    if (!to || watched?.id !== to.session) return;
    const missing = (watched.entries[0]?.id ?? 0) - to.entry;
    if (missing > 0) await this.readEarlier(missing + pageEntries);
  }

  // Search

  /** Searches the sessions for `text`. None ends the search but on a phone. */
  searchFor(text: string) {
    if (text === "" && !this.state.onePane) {
      this.endSearch();
      return;
    }
    const answer = this.state.search?.answer ?? null;
    this.set({ search: { text, answer, entered: false } });
    void this.findPassages();
  }

  endSearch() {
    this.set({ search: null, found: null });
  }

  /**
   * Opens the first result. Until oxd answers for what the user typed, which
   * conversation is first isn't known, so it opens then.
   */
  openFirst() {
    const { server, search, drafts } = this.state;
    if (!server || !search) return;
    const listed = groups(
      server.workspaces,
      server.sessions.values(),
      drafts.values(),
    );
    const results = resultsOf(listed, search);
    const [draft] = results.drafts;
    const [title] = results.titles;
    const [said] = results.conversations;
    if (draft) this.navigate({ kind: "draft", id: draft.draft.id });
    else if (title) this.navigate({ kind: "session", id: title.session.id });
    else if (!isAnswered(search))
      this.set({ search: { ...search, entered: true } });
    else if (said) this.openPassage(said.passage);
  }

  /** Shows `passage` in its session's transcript. */
  openPassage({ session, entry }: Passage) {
    const words = wordsOf(this.state.search?.text ?? "");
    this.set({ found: { session, entry, words } });
    this.navigate({ kind: "session", id: session });
  }

  /** Has oxd search for the latest text, one search at a time. */
  private async findPassages() {
    if (this.searching) return;
    this.searching = true;
    for (;;) {
      const asked = this.state.search;
      const text = asked?.text.trim();
      if (!asked || !text || isAnswered(asked)) break;
      const answer = await this.passages(text);
      const { search } = this.state;
      if (!search) continue;
      this.set({ search: { ...search, answer, entered: false } });
      if (search.entered) this.openFirst();
    }
    this.searching = false;
  }

  private async passages(text: string) {
    try {
      const { passages } = await this.request({
        type: "sessions.search",
        text,
      });
      return { text, passages, error: null };
    } catch (error) {
      return { text, passages: [], error: messageOf(error) };
    }
  }

  // Find

  /**
   * Has the user find text in `session`'s conversation, or in its file at
   * `path`, for which Markdown shows its source.
   */
  startFind(session: SessionId, path: string | null) {
    const { find } = this.state;
    if (path !== null) this.arrange(session, (tabs) => showSource(tabs, path));
    if (find?.session === session && find.path === path) {
      this.set({ find: { ...find, asked: find.asked + 1 } });
      return;
    }
    const text = this.lastFind;
    this.set({
      find: { session, path, text, answer: null, current: null, asked: 1 },
    });
    void this.findMatches();
  }

  /**
   * Has the user find text in what they last used, the chat or a file, or with
   * `by`, goes to the match after or before the one they are at. Returns
   * whether either is on the screen and has text.
   */
  findInUse(by?: 1 | -1) {
    const { route, onePane, find } = this.state;
    if (route.kind !== "session") return false;
    const file = onePane
      ? "file" in route
        ? route.file
        : undefined
      : fileInUse(tabsOf(this.state, route.id));
    if (file === undefined && chatOnScreen(this.state) === null) return false;
    if (file !== undefined && isImage(file)) return false;
    const path = file ?? null;
    if (by !== undefined && find?.path === path) this.stepFind(by);
    else this.startFind(route.id, path);
    return true;
  }

  findFor(text: string) {
    const { find } = this.state;
    if (!find) return;
    this.lastFind = text;
    this.set({ find: { ...find, text } });
    void this.findMatches();
  }

  /** Goes to the match `by` after the one the user is at. */
  stepFind(by: 1 | -1) {
    const { find } = this.state;
    if (!find) return;
    this.set({ find: stepped(find, by) });
    void this.reachFound();
  }

  /** Takes what is found in the file of the find, which the user is at `from`. */
  settleFind(answer: FindAnswer, from?: number) {
    const { find } = this.state;
    if (find) this.set({ find: answered(find, answer, from) });
  }

  endFind() {
    this.set({ find: null });
  }

  /**
   * Has oxd find the latest text in the conversation, and again as it gets
   * entries, one time at a time.
   */
  private async findMatches() {
    if (this.matching) return;
    this.matching = true;
    for (;;) {
      const { find: asked, server } = this.state;
      const watched = server?.watched;
      if (asked?.path !== null || watched?.id !== asked.session) break;
      const { session, text, answer: last } = asked;
      const newest = watched.entries.at(-1)?.id ?? null;
      if (last?.text === text && last.newest === newest) break;
      const answer = { text, newest, ...(await this.matches(session, text)) };
      const { find } = this.state;
      if (find?.session !== session || find.path !== null) continue;
      this.settleFind(answer);
      void this.reachFound();
    }
    this.matching = false;
  }

  private async matches(session: SessionId, text: string) {
    if (text.trim() === "") return { hits: [], error: null };
    try {
      const { hits } = await this.request({
        type: "session.find",
        session,
        text,
      });
      return { hits, error: null };
    } catch (error) {
      return { hits: [], error: messageOf(error) };
    }
  }

  /** Read the reply when Copy is chosen, since it can grow with the menu open. */
  async copyReply(session: SessionId, id: number) {
    const watched = this.state.server?.watched;
    if (watched?.id !== session) return;
    const entry = watched.entries.find((each) => each.id === id);
    if (entry?.kind !== "agent") return;
    await this.attempt("Can’t Copy as Markdown", () =>
      this.host.copy(entry.text),
    );
  }

  // Settings

  /** Opens the settings, asking oxd for them and each agent what it offers. */
  showSettings() {
    const settings = opened(++this.openings);
    this.set({ settings });
    void this.readChosen(settings.id, "sessions");
    void this.readChosen(settings.id, "children");
    void this.askSearchKey({ type: "search.key" });
    void this.askServers({ type: "servers.read" });
    void this.readPairing(settings.id);
    void this.putSharing(() => this.host.sharing());
    this.askModels(true);
  }

  /** Closes the settings, which drafts then follow. */
  closeSettings() {
    this.set({ settings: null });
    this.settleDrafts();
  }

  private async readChosen(id: number, purpose: Purpose) {
    try {
      const { models: saved } = await this.request({
        type: "models.chosen",
        purpose,
      });
      const ticked = saved.reduce(toggleModel, new Map() as Ticked);
      this.putChosen(id, purpose, { saved, ticked });
      this.follow(purpose, saved);
    } catch (error) {
      this.putChosen(id, purpose, { error: messageOf(error) });
    }
  }

  /** Has the page offer `models`, which oxd has, if those are for the user's sessions. */
  private follow(purpose: Purpose, chosen: readonly HarnessModel[]) {
    const { server } = this.state;
    if (purpose !== "sessions" || server === null) return;
    this.set({ server: { ...server, chosen } });
    this.settleDrafts();
  }

  /** Has agents search the web with `key` if it works. Resolves whether it does. */
  saveSearchKey(key: string) {
    return this.askSearchKey({ type: "search.saveKey", key });
  }

  /** Forgets the key agents search the web with. */
  async removeSearchKey() {
    await this.askSearchKey({ type: "search.removeKey" });
  }

  private async askSearchKey(
    command: Extract<Command, { type: `search.${string}` }>,
  ) {
    const { settings } = this.state;
    if (settings === null) return false;
    const { id } = settings;
    const put = (change: Partial<SearchKey>) =>
      this.putSettings(id, ({ searchKey }) => ({
        searchKey: { ...searchKey, ...change },
      }));
    put({ saving: command.type !== "search.key", error: null });
    try {
      const { saved } = await this.request(command);
      put({ saved, saving: false });
      return true;
    } catch (error) {
      put({ saving: false, error: messageOf(error) });
      return false;
    }
  }

  /**
   * Gives agents the tools of `server`, in place of the one called `replaces`
   * if given, if it works. Resolves why it wasn't saved, or null once it is.
   */
  saveMcpServer(replaces: string | null, server: McpServerDraft) {
    return this.askServers({ type: "servers.save", replaces, server });
  }

  async switchMcpServer(name: string, on: boolean) {
    await this.askServers({ type: "servers.switch", name, on });
  }

  /** Asks the user before forgetting an MCP server. */
  showRemoveMcpServer(name: string) {
    this.set({ dialog: { kind: "removeMcpServer", name } });
  }

  async removeMcpServer(name: string) {
    await this.askServers({ type: "servers.remove", name });
  }

  private async askServers(
    command: Extract<Command, { type: `servers.${string}` }>,
  ) {
    const { settings } = this.state;
    if (settings === null) return null;
    const { id } = settings;
    const put = (change: Partial<Servers>) =>
      this.putSettings(id, ({ servers }) => ({
        servers: { ...servers, ...change },
      }));
    put({ changing: command.type !== "servers.read", error: null });
    try {
      const { servers } = await this.request(command);
      put({ saved: servers, changing: false });
      return null;
    } catch (error) {
      const message = messageOf(error);
      // The form shows why one wasn't saved.
      const shown = command.type === "servers.save" ? null : message;
      put({ changing: false, error: shown });
      return message;
    }
  }

  private async readPairing(id: number) {
    let pairing: Pairing;
    try {
      const { code } = await this.request({ type: "devices.pairing" });
      pairing = { state: "read", code };
    } catch (error) {
      pairing = { state: "failed", message: messageOf(error) };
    }
    this.putSettings(id, () => ({ pairing }));
  }

  /** Asks the user before unpairing every device. */
  showUnpair() {
    this.set({ dialog: { kind: "unpair" } });
  }

  /** Disconnects every device, and shows the code that lets them return. */
  async unpairDevices() {
    const id = this.state.settings?.id;
    const unpaired = await this.run("Can’t Unpair Devices", {
      type: "devices.unpair",
    });
    if (unpaired === undefined || id === undefined) return;
    const pairing: Pairing = { state: "read", code: unpaired.code };
    this.putSettings(id, () => ({ pairing }));
  }

  /** Has other devices open the page at `address`, or nowhere. */
  async share(address: string | null) {
    await this.putSharing(() => this.host.share(address));
  }

  private async putSharing(work: () => Promise<Sharing>) {
    const id = this.state.settings?.id;
    const sharing = await this.attempt("Can’t Open Ox to Other Devices", work);
    if (sharing === undefined || id === undefined) return;
    this.putSettings(id, () => ({ sharing }));
  }

  /** Chooses `model` for `purpose` at every effort it takes, or no longer. */
  async toggleModel(purpose: Purpose, model: HarnessModel) {
    await this.chooseModels(purpose, (ticked) => toggleModel(ticked, model));
  }

  /** Chooses an effort of `model`, which is chosen for `purpose`, or no longer. */
  async toggleEffort(purpose: Purpose, model: HarnessModel, effort: string) {
    await this.chooseModels(purpose, (ticked) =>
      toggleEffort(ticked, model, effort),
    );
  }

  /** Saves a change of the models chosen, one at a time. One refused is undone. */
  private async chooseModels(
    purpose: Purpose,
    change: (ticked: Ticked) => Ticked,
  ) {
    const { settings } = this.state;
    if (settings === null) return;
    const { saved, saving, ticked: before } = settings.chosen[purpose];
    if (saved === null || saving) return;
    const { id } = settings;
    const ticked = change(before);
    this.putChosen(id, purpose, { ticked, saving: true, error: null });
    try {
      const models = [...ticked.values()];
      await this.request({ type: "models.choose", purpose, models });
      this.putChosen(id, purpose, { saving: false });
      this.follow(purpose, models);
    } catch (error) {
      const failed = { ticked: before, saving: false, error: messageOf(error) };
      this.putChosen(id, purpose, failed);
    }
  }

  private putChosen(id: number, purpose: Purpose, change: Partial<Chosen>) {
    this.putSettings(id, ({ chosen }) => ({
      chosen: { ...chosen, [purpose]: { ...chosen[purpose], ...change } },
    }));
  }

  /** Changes the settings opened as `id`, if they are still open. */
  private putSettings(
    id: number,
    change: (settings: Settings) => Partial<Settings>,
  ) {
    const { settings } = this.state;
    if (settings?.id !== id) return;
    this.set({ settings: { ...settings, ...change(settings) } });
  }

  /** Asks which skills the user can run in `cwd`. */
  async listSkills(cwd: string): Promise<Listed> {
    try {
      const { skills } = await this.request({ type: "skills.list", cwd });
      return { state: "listed", skills };
    } catch (error) {
      return { state: "failed", message: messageOf(error) };
    }
  }

  // Changes

  /** Asks which files differ in the checkout that `cwd` is in. */
  async listChanges(
    cwd: string,
    comparison: Comparison,
  ): Promise<Answer<readonly ChangedFile[]>> {
    return this.answered(async () => {
      const command = { type: "changes.list", cwd, comparison } as const;
      return (await this.request(command)).files;
    });
  }

  /** Asks how `file`, one of those, does. */
  async readDiff(
    cwd: string,
    comparison: Comparison,
    file: ChangedFile,
  ): Promise<Answer<Diff>> {
    return this.answered(async () => {
      const command = { type: "changes.diff", cwd, comparison, file } as const;
      return (await this.request(command)).diff;
    });
  }

  // Files

  /** Asks what is in the folder at `path`, in no order. */
  async listFolder(path: string): Promise<Answer<readonly FolderEntry[]>> {
    return this.answered(async () => {
      return (await this.request({ type: "folder.list", path })).entries;
    });
  }

  /** Asks what the file at `path` holds. */
  async readFile(path: string): Promise<Answer<Contents>> {
    return this.answered(async () => {
      return (await this.request({ type: "file.read", path })).contents;
    });
  }

  /**
   * Finds the files that `paths`, which agents in `cwd` wrote, name, but for
   * those found before. A file can come later, so each time asks for the rest.
   * What is asked for at once goes in one request, as oxd may look through the
   * whole directory for each.
   */
  findFiles(cwd: string, paths: readonly string[]) {
    const found = this.state.files.get(cwd);
    const missing = paths.filter((path) => !found?.has(path));
    if (missing.length === 0) return;
    const waiting = this.finding.get(cwd);
    if (waiting) {
      for (const path of missing) waiting.add(path);
      return;
    }
    this.finding.set(cwd, new Set(missing));
    queueMicrotask(() => void this.findWaiting(cwd));
  }

  private async findWaiting(cwd: string) {
    const paths = [...(this.finding.get(cwd) ?? [])];
    this.finding.delete(cwd);
    const answer = await this.answered(() =>
      this.request({ type: "files.find", cwd, paths }),
    );
    // Without an answer they stay text.
    if ("error" in answer) return;
    const found = paths.flatMap((path, index) => {
      const file = answer.value.files[index];
      return file ? [[path, file] as const] : [];
    });
    if (found.length === 0) return;
    const files = new Map([...(this.state.files.get(cwd) ?? []), ...found]);
    this.set({ files: new Map(this.state.files).set(cwd, files) });
  }

  /** Opens or closes the folder at `path` in `session`'s files. */
  toggleFolder(session: SessionId, path: string) {
    const open = new Set(this.state.openFolders.get(session));
    if (!open.delete(path)) open.add(path);
    const openFolders = new Map(this.state.openFolders).set(session, open);
    this.set({ openFolders });
  }

  /**
   * Shows the file at `path` in a tab of `session`'s, at `lines` if there are
   * some. With room for one pane, it opens the file's page instead.
   */
  openFile(session: SessionId, path: string, lines: Lines | null = null) {
    if (this.state.onePane) {
      this.navigate({
        kind: "session",
        id: session,
        panel: "files",
        file: path,
        ...(lines && { lines }),
      });
    } else {
      this.arrange(session, (tabs) => openFile(tabs, path, lines));
    }
  }

  /** Has `change`, one of those in `tabs.ts`, change `session`'s tabs. */
  arrange(session: SessionId, change: (tabs: Tabs) => Tabs) {
    const tabs = tabsOf(this.state, session);
    const changed = change(tabs);
    if (changed === tabs) return;
    this.set({ tabs: new Map(this.state.tabs).set(session, changed) });
    const { find } = this.state;
    if (find && find.path !== null && !isOpen(changed, find.path)) {
      this.endFind();
    }
  }

  private async answered<T>(ask: () => Promise<T>): Promise<Answer<T>> {
    try {
      return { value: await ask() };
    } catch (error) {
      return { error: messageOf(error) };
    }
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
    const from = pathOf(this.state.route);
    if (draft !== null && !this.hold(draft, "moving")) return;
    const result = await this.run("Can’t Add Workspace", {
      type: "workspace.add",
      path,
    });
    if (draft !== null) {
      this.release(draft, result?.path);
    } else if (result && pathOf(this.state.route) === from) {
      this.newDraft(result.path);
    }
  }

  /** Asks what to call the workspace at `path`. */
  showRenameWorkspace(path: string) {
    const name = this.nameOf(path);
    this.set({ dialog: { kind: "renameWorkspace", path, name } });
  }

  /** Calls the workspace at `path` by `name`, or by its folder's if that is blank. */
  async renameWorkspace(path: string, name: string) {
    const given = name.trim();
    await this.run("Can’t Rename Workspace", {
      type: "workspace.rename",
      path,
      name: given === "" || given === folderName(path) ? null : given,
    });
  }

  /** Asks the user before removing the workspace at `path`. */
  showRemoveWorkspace(path: string) {
    const name = this.nameOf(path);
    this.set({ dialog: { kind: "removeWorkspace", path, name } });
  }

  private nameOf(path: string) {
    const listed = this.state.server?.workspaces ?? [];
    const workspace = listed.find((each) => each.path === path);
    return workspace ? workspaceName(workspace) : folderName(path);
  }

  async removeWorkspace(path: string) {
    await this.run("Can’t Remove Workspace", {
      type: "workspace.remove",
      path,
    });
  }

  /** Opens or closes the group with the key `key`. */
  toggleCollapsed(key: string) {
    const collapsed = new Set(this.state.collapsed);
    if (!collapsed.delete(key)) collapsed.add(key);
    this.setLayout({ collapsed });
  }

  // Drafts

  /** Shows an empty draft in `cwd`: the one shown, if it is, or else a new one. */
  newDraft(cwd: string) {
    const { route, drafts } = this.state;
    const shown = route.kind === "draft" ? drafts.get(route.id) : undefined;
    if (shown && blank(shown)) this.editDraft(shown.id, { cwd });
    else this.navigate({ kind: "draft", id: this.addDraft(cwd).id });
  }

  private addDraft(cwd: string) {
    const agent = this.state.server?.agents[0];
    if (agent === undefined) throw new Error("oxd runs no agents");
    const draft: Draft = {
      // Not randomUUID, which a page from another computer lacks without TLS.
      id: crypto.getRandomValues(new Uint8Array(16)).toHex(),
      cwd,
      agent: agent.id,
      picks: {},
      text: "",
      images: [],
      mode: "yolo",
      pending: false,
    };
    this.putDraft(this.settle(draft));
    this.askModels(true);
    return draft;
  }

  /** New drafts and Settings refresh even known lists. Pickers need only missing ones. */
  askModels(refresh = false) {
    for (const { id } of this.state.server?.agents ?? []) {
      void this.askAgent(id, refresh);
    }
  }

  /** Share one request per agent. A refresh never takes a usable list away. */
  async askAgent(agent: AgentId, refresh = false) {
    const previous = this.state.offers.get(agent);
    if (previous?.state === "asking") return;
    const known = previous?.state === "offered" ? previous : undefined;
    if (known && (!refresh || known.refreshing)) return;
    const withOffer = (offer: Offered) =>
      new Map(this.state.offers).set(agent, offer);
    this.set({
      offers: withOffer(
        known ? { ...known, refreshing: true } : { state: "asking" },
      ),
    });
    let answer;
    try {
      answer = await this.request({ type: "agent.models", agent });
    } catch (error) {
      this.set({
        offers: withOffer(
          known ?? { state: "failed", message: messageOf(error) },
        ),
      });
      return;
    }
    this.settleDrafts(withOffer({ state: "offered", models: answer.models }));
  }

  /**
   * `draft` on models the user picks from. It stays on what it showed before,
   * or else takes what the user last ran its agent on, where that is among
   * them. One on an agent with none of them moves to the first with some.
   */
  private settle(draft: Draft, offers = this.state.offers): Draft {
    if (draft.pending || this.state.settings !== null) return draft;
    if (missingModel(offers.get(draft.agent), draft.picks) !== undefined)
      return draft;
    const { agents = [], chosen = [] } = this.state.server ?? {};
    const agent = picksFrom(chosen, draft.agent)
      ? draft.agent
      : (agents.find(({ id }) => picksFrom(chosen, id))?.id ?? draft.agent);
    const shown = agent === draft.agent ? draft.picks : {};
    const offer = offers.get(agent);
    if (offer?.state !== "offered") return { ...draft, agent, picks: shown };
    const models = narrow(offer.models, agent, chosen);
    const picks = picksOf(models, { ...this.lastPicked(agent), ...shown });
    return { ...draft, agent, picks };
  }

  /**
   * Settles every draft but those pending, unless the settings are open, where
   * the user may have yet to choose the models the drafts are on.
   */
  private settleDrafts(offers = this.state.offers) {
    if (this.state.settings !== null || this.state.drafts.size === 0) {
      if (offers !== this.state.offers) this.set({ offers });
      return;
    }
    const drafts = new Map(
      [...this.state.drafts].map(([id, draft]) => [
        id,
        this.settle(draft, offers),
      ]),
    );
    this.set({ offers, drafts });
  }

  private lastPicked(agent: AgentId) {
    return lastPicked(this.state.server?.sessions.values() ?? [], agent);
  }

  /** Changes a draft, unless it is pending. */
  editDraft(
    id: string,
    change: Partial<Pick<Draft, "cwd" | "text" | "images" | "mode">>,
  ) {
    const draft = this.state.drafts.get(id);
    if (!draft || draft.pending) return;
    this.putDraft({ ...draft, ...change });
  }

  /**
   * Picks `model`, one `agent` offers, for a draft, unless it is pending. It
   * keeps its effort on another model of its agent, and takes the one the user
   * last ran another agent on, where the model takes it.
   */
  chooseModel(id: string, agent: AgentId, model: string) {
    const draft = this.state.drafts.get(id);
    const offer = this.state.offers.get(agent);
    if (!draft || draft.pending || offer?.state !== "offered") return;
    const kept = agent === draft.agent ? draft.picks : this.lastPicked(agent);
    const models = narrow(offer.models, agent, this.state.server?.chosen ?? []);
    const picks = picksOf(models, { ...kept, model });
    this.putDraft({ ...draft, agent, picks });
  }

  /** Picks `effort`, one its model takes, for a draft, unless it is pending. */
  chooseEffort(id: string, effort: string) {
    const draft = this.state.drafts.get(id);
    if (!draft || draft.pending) return;
    this.putDraft({ ...draft, picks: { ...draft.picks, effort } });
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
   * if the draft is still what the page shows. The draft stays until oxd has
   * a session for it, so a refused one keeps its prompt.
   */
  async submitDraft(id: string) {
    const draft = this.state.drafts.get(id);
    if (!draft || !sendable(draft, this.state)) return;
    this.host.askToNotify();
    this.hold(id, "starting");
    const { agent, cwd, picks, text, images, mode } = draft;
    const started = await this.attemptIn(id, async () =>
      this.request({
        type: "session.create",
        agent,
        cwd,
        settings: picks,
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
      // Back should skip the draft that just became this session.
      const session: Route = { kind: "session", id: started.session };
      this.host.replace(pathOf(session));
      this.arrive(session);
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
    this.putDraft(
      this.settle({ ...draft, cwd: cwd ?? draft.cwd, pending: false }),
    );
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

  /** Changes what is composed for `session`, a listed session. */
  compose(session: SessionId, change: Partial<Composed>) {
    if (!this.state.server?.sessions.has(session)) return;
    const composed = this.state.composing.get(session);
    this.putComposed(session, {
      text: "",
      images: [],
      ...composed,
      ...change,
    });
  }

  /**
   * Sends what is composed for `session` as a prompt, unless one is on its
   * way. The composer clears at once, and gets back one refused.
   */
  async send(session: SessionId, submit: Submit = "send") {
    const composed = this.state.composing.get(session);
    if (!composed || blank(composed) || this.state.sending.has(session)) return;
    this.host.askToNotify();
    this.putComposed(session, null);
    this.set({ sending: new Set(this.state.sending).add(session) });
    const sent = await this.attemptIn(session, async () => {
      const images = await this.host.encode(composed.images);
      // oxd carries out requests in order. A turn that ends before it can be
      // stopped leaves the prompt to begin the next.
      if (submit === "stopAndSend") {
        this.request({ type: "session.cancel", session }).catch(() => {});
      }
      return this.request({
        type: "session.prompt",
        session,
        text: composed.text,
        images,
        queued: submit === "queue",
      });
    });
    const sending = new Set(this.state.sending);
    sending.delete(session);
    this.set({ sending });
    if (sent === undefined) this.restore(session, composed);
  }

  /** Returns a prompt to the composer, ahead of anything written since. */
  private restore(session: SessionId, { text, images }: Composed) {
    const since = this.state.composing.get(session);
    this.putComposed(session, {
      text: [text, since?.text].filter(Boolean).join("\n"),
      images: [...images, ...(since?.images ?? [])],
    });
  }

  /** Keeps what is composed for `session`; nothing for null or an empty prompt. */
  private putComposed(session: SessionId, composed: Composed | null) {
    const composing = new Map(this.state.composing);
    const empty = !composed?.text && !composed?.images.length;
    if (composed && !empty) composing.set(session, composed);
    else composing.delete(session);
    this.set({ composing });
  }

  /** Has the user change the queued prompt `id`, with all its images. */
  async editPrompt(session: SessionId, { id: prompt, message }: Prompt) {
    const images = await this.attemptIn(session, () =>
      Promise.all(message.images.map(({ id }) => this.host.image(id))),
    );
    if (images === undefined) return;
    this.putEdit(session, {
      prompt,
      text: message.text,
      images,
      pending: false,
      changed: false,
    });
    this.recoverEdit(session);
  }

  /** Changes the edit under way in `session`, unless it is being saved. */
  revise(session: SessionId, change: Partial<Composed>) {
    const edit = this.state.editing.get(session);
    if (!edit || edit.pending) return;
    this.putEdit(session, { ...edit, ...change, changed: true });
  }

  /**
   * Ends the edit under way in `session`, the watched one, once oxd no longer
   * holds its prompt, as when its turn began. What the user changed goes to
   * the composer, unless it is on its way.
   */
  private recoverEdit(session: SessionId) {
    const edit = this.state.editing.get(session);
    const watched = this.state.server?.watched;
    if (!edit || edit.pending || watched?.id !== session) return;
    if (watched.waiting.some(({ id }) => id === edit.prompt)) return;
    this.putEdit(session, null);
    if (!edit.changed) return;
    this.restore(session, edit);
    this.putError(
      session,
      "That prompt is no longer queued. Your changes are in the composer.",
    );
  }

  /** Saves the edit under way in `session`. One refused stays open. */
  async saveEdit(session: SessionId) {
    const edit = this.state.editing.get(session);
    if (!edit || blank(edit) || edit.pending) return;
    const { prompt, text, images } = edit;
    this.putEdit(session, { ...edit, pending: true });
    const saved = await this.attemptIn(session, async () =>
      this.request({
        type: "session.editPrompt",
        session,
        prompt,
        text,
        images: await this.host.encode(images),
      }),
    );
    this.putEdit(session, saved === undefined ? edit : null);
    this.recoverEdit(session);
  }

  /** Leaves the queued prompt being changed in `session` as it was. */
  cancelEdit(session: SessionId) {
    this.putEdit(session, null);
  }

  private putEdit(session: SessionId, edit: Edit | null) {
    const editing = new Map(this.state.editing);
    if (edit) editing.set(session, edit);
    else editing.delete(session);
    this.set({ editing });
  }

  /** Drops a queued prompt. */
  async removePrompt(session: SessionId, prompt: number) {
    await this.runIn(session, {
      type: "session.removePrompt",
      session,
      prompt,
    });
  }

  /**
   * Chooses `model`, one its agent offers, for a session, with an effort if
   * the user doesn't pick from the one it is on there. Both go at once, so no
   * prompt can come between them.
   */
  async switchModel(session: SessionId, model: string) {
    const { sessions, chosen = [] } = this.state.server ?? {};
    const found = sessions?.get(session);
    if (!found) return;
    const { agent, settings, pending } = found;
    const on =
      pending["effort"] ?? settings.find(({ id }) => id === "effort")?.value;
    const kept = chosen.filter(
      ({ harness, id }) => harness === agent && id === model,
    );
    const { effort } = picksOf(kept, { model, ...(on && { effort: on }) });
    const changes = [this.configure(session, "model", model)];
    if (effort !== undefined && effort !== on) {
      changes.push(this.configure(session, "effort", effort));
    }
    await Promise.all(changes);
  }

  /** Chooses `value` for a session's `setting`, which its agent applies once idle. */
  async configure(session: SessionId, setting: string, value: string) {
    await this.runIn(session, {
      type: "session.configure",
      session,
      setting,
      value,
    });
  }

  async setMode(session: SessionId, mode: ApprovalMode) {
    await this.runIn(session, {
      type: "session.mode",
      session,
      mode,
    });
  }

  /** Runs a call waiting for approval, unless an answer to it is on its way. */
  async allow(session: SessionId, approval: string) {
    await this.answer({
      type: "session.allow",
      session,
      approval,
    });
  }

  /** Refuses a call waiting for approval, unless an answer to it is on its way. */
  async deny(session: SessionId, approval: string, reason: string) {
    await this.answer({
      type: "session.deny",
      session,
      approval,
      reason,
    });
  }

  /** Sends one answer to an approval at a time. */
  private async answer(
    command: Extract<Command, { type: "session.allow" | "session.deny" }>,
  ) {
    const { session, approval } = command;
    if (this.state.answering.has(approval)) return;
    this.set({ answering: new Set(this.state.answering).add(approval) });
    await this.runIn(session, command);
    const answering = new Set(this.state.answering);
    answering.delete(approval);
    this.set({ answering });
  }

  async cancel(session: SessionId) {
    await this.runIn(session, { type: "session.cancel", session });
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

  /** Asks what to call `session`. */
  showRenameSession(session: SessionId) {
    const found = this.state.server?.sessions.get(session);
    if (!found) return;
    const title = found.title ?? "";
    this.set({ dialog: { kind: "renameSession", session, title } });
  }

  /** Calls `session` by `title`, or leaves its title if that is blank. */
  async renameSession(session: SessionId, title: string) {
    const given = title.trim();
    if (given === "") return;
    await this.run("Can’t Rename Session", {
      type: "session.rename",
      session,
      title: given,
    });
  }

  /** Asks the user before deleting `session` and its children. */
  showDeleteSession(session: SessionId) {
    const sessions = this.state.server?.sessions;
    const found = sessions?.get(session);
    if (!sessions || !found) return;
    const children = [...sessions.values()].filter(
      ({ parent }) => parent === session,
    ).length;
    const title = sessionTitle(found);
    this.set({ dialog: { kind: "deleteSession", session, title, children } });
  }

  async deleteSession(session: SessionId) {
    await this.run("Can’t Delete Session", {
      type: "session.delete",
      session,
    });
  }

  /** Drops what the page keeps of sessions that were deleted. */
  private dropUnlisted() {
    const { server, composing, editing, tabs, openFolders } = this.state;
    const listed = <T>(all: ReadonlyMap<SessionId, T>) =>
      new Map([...all].filter(([id]) => server?.sessions.has(id)));
    this.set({
      composing: listed(composing),
      editing: listed(editing),
      tabs: listed(tabs),
      openFolders: listed(openFolders),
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

  /** Deletes one of `session`'s scheduled jobs. */
  async deleteJob(session: SessionId, job: number) {
    await this.run("Can’t Delete the Job", {
      type: "session.deleteJob",
      session,
      job,
    });
  }

  // Layout

  toggleSidebar() {
    this.setLayout({ sidebarShown: !this.state.sidebarShown });
  }

  setSidebarWidth(sidebarWidth: number) {
    this.setLayout({ sidebarWidth });
  }

  /**
   * Shows `panel` of session `id` beside its transcript, or hides it. With
   * room for one pane, it opens the panel's page instead.
   */
  togglePanel(id: SessionId, panel: Panel) {
    if (this.state.onePane) {
      this.navigate({ kind: "session", id, panel });
    } else {
      this.setLayout({ panel: this.state.panel === panel ? null : panel });
    }
  }

  /** Leaves the page of a panel or a file for the one it opened from. */
  leavePanel() {
    this.host.back();
  }

  /** Has the lines of files wrap, or no longer. */
  toggleWrap() {
    this.setLayout({ wrap: !wraps(this.state) });
  }

  setPanelWidth(panel: Panel, width: number) {
    this.setLayout({ [panelWidths[panel]]: width });
  }

  // Plumbing

  private async request<T extends Command>(command: T) {
    if (!this.socket) throw new Error("Ox is not connected.");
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

  /** Sends `command`, as `attemptIn` does. */
  private runIn<T extends Command>(id: string, command: T) {
    return this.attemptIn(id, () => this.request(command));
  }

  /**
   * Does `work` that the user asked for in the composer of session or draft
   * `id`; on failure shows why there and resolves undefined.
   */
  private async attemptIn<T>(id: string, work: () => Promise<T>) {
    this.putError(id, null);
    try {
      return await work();
    } catch (error) {
      this.putError(id, messageOf(error));
      return undefined;
    }
  }

  private putError(id: string, message: string | null) {
    const errors = new Map(this.state.errors);
    if (message !== null) errors.set(id, message);
    else if (!errors.delete(id)) return;
    this.set({ errors });
  }

  private setLayout(change: Partial<Layout>) {
    this.set(change);
    // A browser that keeps nothing still lays out this visit.
    this.host.layout.write(serializeLayout(this.state));
  }

  private set(change: Partial<State>) {
    const before = this.state;
    this.state = { ...before, ...change };
    if (change.drafts || change.composing) {
      this.host.images.write(unsentImages(this.state));
      this.host.unsent.write(serializeUnsent(this.state));
    }
    this.notices.follow(before, this.state);
    for (const listener of this.listeners) listener();
  }
}
