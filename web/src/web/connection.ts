// The page's connection to oxd: one WebSocket, reopened whenever it closes. It
// turns oxd's messages into the page's events and the page's commands into
// oxd's requests.

import type { ConnectionEvents, Socket } from "./model";
import {
  type Agent,
  type Approval,
  type Command,
  pageEntries,
  type Result,
  type SessionId,
} from "./session";
import { callKey, type Entry } from "./entries";
import { approvalOf, entryOf, summaryOf } from "./translate";
import {
  type HarnessModel,
  type Output,
  type Prompt,
  type RequestBody,
  type Response,
  type SessionInfo,
  type Usage,
  type Workspace,
} from "../shared/oxd";

const firstRetryMs = 500;
const lastRetryMs = 5000;

type Pending<T> = {
  resolve: (value: T) => void;
  reject: (error: Error) => void;
};

/** Entries in a row, and what their calls did. */
type Rows = { entries: Entry[]; outputs: Map<string, Output> };

type History = Rows & {
  waiting: readonly Prompt[];
  approvals: readonly Approval[];
};

/** The conversation the connection has open. */
type Watch = Pending<null> & {
  /** Its request's ID, which every message about it carries. */
  id: number;
  session: SessionId;
  /** What has arrived of its history, until all of it has. */
  history: History | null;
  /** The request for entries before those the page has, and what has arrived of them. */
  earlier: (Pending<null> & Rows & { id: number }) | null;
};

export class Connection implements Socket {
  private ws: WebSocket | null = null;
  /** Whether `ws` has delivered the list of sessions. */
  private ready = false;
  private nextId = 1;
  private readonly pending = new Map<number, Pending<Response>>();
  private agents: Agent[] = [];
  /** The models the user chose for their sessions when the connection opened. */
  private chosen: readonly HarnessModel[] = [];
  /** The ID of the request for them. */
  private choice = 0;
  private readonly sessions = new Map<SessionId, SessionInfo>();
  /** The latest usage of each subscription. */
  private usage: readonly Usage[] = [];
  private workspaces: readonly Workspace[] = [];
  /** The ID of the request that watches the sessions. */
  private list = 0;
  /** The ID of the request that watches the repositories. */
  private repositories = 0;
  private watch: Watch | null = null;
  private retryMs = firstRetryMs;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private stopped = false;

  constructor(
    private readonly events: ConnectionEvents,
    private readonly open: () => WebSocket,
  ) {
    this.connect();
  }

  async send<T extends Command>(command: T): Promise<Result<T["type"]>> {
    if (!this.ready) throw new Error("Ox is not connected.");
    return (await this.execute(command)) as Result<T["type"]>;
  }

  /** Closes the link for good. */
  close() {
    this.stopped = true;
    clearTimeout(this.timer);
    this.ws?.close();
  }

  private async execute(command: Command): Promise<Result<Command["type"]>> {
    switch (command.type) {
      case "workspace.add": {
        const { path } = command;
        const reply = await this.request({
          type: "workspace",
          request: "add",
          path,
        });
        if (reply.type !== "workspace") throw new Error(reply.type);
        return { path: reply.path };
      }
      case "workspace.rename": {
        const { path, name } = command;
        await this.request({
          type: "workspace",
          request: "rename",
          path,
          name,
        });
        return null;
      }
      case "workspace.remove": {
        const { path } = command;
        await this.request({ type: "workspace", request: "remove", path });
        return null;
      }
      case "agent.models": {
        const harness = command.agent;
        const reply = await this.request({ type: "list_models", harness });
        if (reply.type !== "models") throw new Error(reply.type);
        return { models: reply.models };
      }
      case "skills.list": {
        const directory = command.cwd;
        const reply = await this.request({ type: "list_skills", directory });
        if (reply.type !== "skills") throw new Error(reply.type);
        return { skills: reply.skills };
      }
      case "repositories.refresh": {
        const { directories } = command;
        await this.request({ type: "git", request: "refresh", directories });
        return null;
      }
      case "changes.list": {
        const { cwd: directory, comparison } = command;
        const reply = await this.request({
          type: "git",
          request: "list_changes",
          directory,
          comparison,
        });
        if (reply.type !== "changes") throw new Error(reply.type);
        return { files: reply.files };
      }
      case "changes.diff": {
        const { cwd: directory, comparison, file } = command;
        const { path, from } = file;
        const reply = await this.request({
          type: "git",
          request: "read_diff",
          directory,
          comparison,
          path,
          from,
        });
        if (reply.type !== "diff") throw new Error(reply.type);
        return { diff: reply.diff };
      }
      case "folder.list": {
        const { path } = command;
        const reply = await this.request({
          type: "files",
          request: "list",
          path,
        });
        if (reply.type !== "folder") throw new Error(reply.type);
        return { entries: reply.entries };
      }
      case "file.read": {
        const { path } = command;
        const reply = await this.request({
          type: "files",
          request: "read",
          path,
        });
        if (reply.type === "text") return { contents: { text: reply.text } };
        if (reply.type !== "image") throw new Error(reply.type);
        return { contents: { image: reply.data } };
      }
      case "files.find": {
        const { cwd: directory, paths } = command;
        const reply = await this.request({
          type: "files",
          request: "find",
          directory,
          paths,
        });
        if (reply.type !== "found_files") throw new Error(reply.type);
        return { files: reply.files };
      }
      case "models.chosen": {
        const { purpose } = command;
        const reply = await this.request({
          type: "read_chosen_models",
          purpose,
        });
        if (reply.type !== "harness_models") throw new Error(reply.type);
        return { models: reply.models };
      }
      case "models.choose": {
        const { purpose, models } = command;
        await this.request({ type: "choose_models", purpose, models });
        return null;
      }
      case "devices.pairing":
      case "devices.unpair": {
        const reply = await this.request({
          type:
            command.type === "devices.unpair"
              ? "unpair_devices"
              : "read_pairing",
        });
        if (reply.type !== "pairing") throw new Error(reply.type);
        return { code: reply.code };
      }
      case "sessions.search": {
        const { text } = command;
        const reply = await this.request({ type: "search", text });
        if (reply.type !== "passages") throw new Error(reply.type);
        return {
          passages: reply.passages.map(({ session, position, ...rest }) => ({
            session: String(session),
            entry: position,
            ...rest,
          })),
        };
      }
      case "session.find": {
        const { session, text } = command;
        const reply = await this.request({
          type: "find",
          session: Number(session),
          text,
        });
        if (reply.type !== "found") throw new Error(reply.type);
        return {
          hits: reply.items.map(({ position, count }) => ({
            entry: position,
            count,
          })),
        };
      }
      case "search.key":
        return this.searchKey({ type: "read_search_key" });
      case "search.saveKey":
        return this.searchKey({ type: "save_search_key", key: command.key });
      case "search.removeKey":
        return this.searchKey({ type: "remove_search_key" });
      case "servers.read":
        return this.servers({ type: "mcp_servers", request: "read" });
      case "servers.save": {
        const { replaces, server } = command;
        return this.servers({
          type: "mcp_servers",
          request: "save",
          replaces,
          server,
        });
      }
      case "servers.switch": {
        const { name, on } = command;
        return this.servers({
          type: "mcp_servers",
          request: "switch",
          name,
          on,
        });
      }
      case "servers.remove": {
        const { name } = command;
        return this.servers({ type: "mcp_servers", request: "remove", name });
      }
      case "session.create": {
        const reply = await this.request({
          type: "start_session",
          directory: command.cwd,
          harness: command.agent,
          settings: command.settings,
          mode: command.mode,
          text: command.text,
          images: command.images,
        });
        if (reply.type !== "session_started") throw new Error(reply.type);
        return { session: String(reply.session) };
      }
      case "session.watch":
        return this.openConversation(command.session);
      case "session.readEarlier":
        return this.readEarlier(command.session, command.before, command.count);
      case "session.prompt": {
        const session = Number(command.session);
        const { text, images, queued } = command;
        await this.request({ type: "send", session, text, images, queued });
        return null;
      }
      case "session.editPrompt": {
        const session = Number(command.session);
        const { prompt, text, images } = command;
        await this.request({
          type: "edit_prompt",
          session,
          prompt,
          text,
          images,
        });
        return null;
      }
      case "session.removePrompt": {
        const session = Number(command.session);
        const { prompt } = command;
        await this.request({ type: "remove_prompt", session, prompt });
        return null;
      }
      case "session.configure": {
        const { setting, value } = command;
        const session = Number(command.session);
        await this.request({ type: "configure", session, setting, value });
        return null;
      }
      case "session.cancel": {
        const session = Number(command.session);
        const state = this.sessions.get(command.session)?.state;
        // Otherwise it ended, or is ending, already.
        if (typeof state === "object" && "Working" in state) {
          const { work } = state.Working;
          await this.request({ type: "interrupt", session, work });
        }
        return null;
      }
      case "session.archive":
      case "session.unarchive":
        await this.request({
          type: "archive_session",
          session: Number(command.session),
          archived: command.type === "session.archive",
        });
        return null;
      case "session.delete":
        await this.request({
          type: "delete_session",
          session: Number(command.session),
        });
        return null;
      case "session.rename": {
        const { title } = command;
        const session = Number(command.session);
        await this.request({ type: "set_title", session, title });
        return null;
      }
      case "session.mode":
        await this.request({
          type: "set_approval_mode",
          session: Number(command.session),
          mode: command.mode,
        });
        return null;
      case "session.allow":
      case "session.deny":
        await this.request({
          type: "answer_approval",
          session: Number(command.session),
          approval: command.approval,
          decision:
            command.type === "session.allow"
              ? "allow"
              : { deny: { reason: command.reason.trim() } },
        });
        return null;
      case "session.read":
        await this.request({
          type: "mark_read",
          session: Number(command.session),
          unread: command.unread,
        });
        return null;
      case "session.stopProcess":
        await this.request({
          type: "stop_process",
          session: Number(command.session),
          process: command.process,
        });
        return null;
      case "session.deleteJob":
        await this.request({
          type: "delete_job",
          session: Number(command.session),
          job: command.job,
        });
        return null;
    }
  }

  private async openConversation(session: SessionId | null) {
    // A page watches one conversation, and oxd sends one per connection.
    this.watch?.resolve(null);
    this.watch?.earlier?.resolve(null);
    this.watch = null;
    if (session === null) return null;
    return new Promise<null>((resolve, reject) => {
      const id = this.post({
        type: "open_conversation",
        session: Number(session),
        span: { newest: pageEntries },
      });
      const history = {
        entries: [],
        outputs: new Map(),
        waiting: [],
        approvals: [],
      };
      this.watch = { id, session, history, earlier: null, resolve, reject };
    });
  }

  private async readEarlier(session: SessionId, before: number, count: number) {
    const { watch } = this;
    if (watch?.session !== session) return null;
    return new Promise<null>((resolve, reject) => {
      const id = this.post({
        type: "open_conversation",
        session: Number(session),
        span: { earlier: { before, count } },
      });
      const rows = { entries: [], outputs: new Map() };
      watch.earlier = { id, ...rows, resolve, reject };
    });
  }

  /** Sends `body` and returns the ID its responses carry. */
  private post(body: RequestBody) {
    const id = this.nextId++;
    this.ws?.send(JSON.stringify({ id, ...body }));
    return id;
  }

  /** Sends `body` and resolves with its one response, or rejects with oxd's reason. */
  private request(body: RequestBody) {
    return new Promise<Response>((resolve, reject) => {
      this.pending.set(this.post(body), { resolve, reject });
    });
  }

  /** Sends `body`, which is about the key for Brave Search. */
  private async searchKey(body: RequestBody) {
    const reply = await this.request(body);
    if (reply.type !== "search_key") throw new Error(reply.type);
    return { saved: reply.saved };
  }

  /** Sends `body`, which is about the MCP servers. */
  private async servers(body: RequestBody) {
    const reply = await this.request(body);
    if (reply.type !== "mcp_servers") throw new Error(reply.type);
    return { servers: reply.servers };
  }

  private connect() {
    const ws = this.open();
    this.ws = ws;
    ws.onopen = () => {
      this.post({ type: "list_harnesses" });
      this.choice = this.post({
        type: "read_chosen_models",
        purpose: "sessions",
      });
      this.list = this.post({ type: "watch_sessions" });
      // After the sessions, whose snapshot starts the page's state.
      this.repositories = this.post({ type: "git", request: "watch" });
    };
    ws.onmessage = (event) => {
      this.onResponse(JSON.parse(String(event.data)) as Response);
    };
    ws.onclose = () => {
      this.ws = null;
      this.ready = false;
      const lost: Pick<Pending<never>, "reject">[] = [
        ...this.pending.values(),
        ...(this.watch === null ? [] : [this.watch]),
      ];
      this.pending.clear();
      // The next connection's watch starts the transcript over.
      this.watch?.earlier?.resolve(null);
      this.watch = null;
      this.sessions.clear();
      this.usage = [];
      for (const { reject } of lost) {
        reject(new Error("The connection to oxd closed."));
      }
      if (this.stopped) return;
      this.events.onLink("connecting");
      this.timer = setTimeout(() => this.connect(), this.retryMs);
      this.retryMs = Math.min(this.retryMs * 2, lastRetryMs);
    };
  }

  private onResponse(response: Response) {
    const { id } = response;
    if (response.type === "harnesses") {
      this.agents = response.harnesses;
    } else if (id === this.choice && response.type === "harness_models") {
      this.chosen = response.models;
    } else if (id === this.list) {
      this.onList(response);
    } else if (id === this.repositories) {
      if (response.type !== "repository") return;
      const { repository, scan } = response;
      this.events.onMessage({
        type: "repository",
        repository: { ...repository, scan },
      });
    } else if (id === this.watch?.id) {
      this.onConversation(this.watch, response);
    } else if (id === this.watch?.earlier?.id) {
      this.onEarlier(this.watch, this.watch.earlier, response);
    } else {
      // None waits on a conversation left behind.
      const pending = this.pending.get(id);
      this.pending.delete(id);
      if (response.type === "error") {
        pending?.reject(new Error(response.message));
      } else {
        pending?.resolve(response);
      }
    }
  }

  private onList(response: Response) {
    if (response.type === "session") {
      const info = response.session;
      const id = String(info.id);
      this.sessions.set(id, info);
      if (!this.ready) return;
      this.events.onMessage({ type: "session", session: summaryOf(info) });
    } else if (response.type === "sessions_deleted") {
      const sessions = response.sessions.map(String);
      for (const id of sessions) this.sessions.delete(id);
      this.events.onMessage({ type: "sessions.deleted", sessions });
    } else if (response.type === "workspaces") {
      const { workspaces } = response;
      this.workspaces = workspaces;
      if (!this.ready) return;
      this.events.onMessage({ type: "workspaces", workspaces });
    } else if (response.type === "usage") {
      const { usage } = response;
      const others = this.usage.filter(
        ({ harness, models }) =>
          harness !== usage.harness || models !== usage.models,
      );
      this.usage = [...others, usage];
      if (!this.ready) return;
      this.events.onMessage({ type: "usage", usage: this.usage });
    } else if (response.type === "snapshot_end") {
      this.ready = true;
      this.retryMs = firstRetryMs;
      this.events.onLink("open");
      this.events.onMessage({
        type: "snapshot",
        agents: this.agents,
        chosen: this.chosen,
        workspaces: this.workspaces,
        sessions: [...this.sessions.values()].map(summaryOf),
        usage: this.usage,
      });
    }
  }

  private onEarlier(
    watch: Watch,
    { entries, outputs, resolve, reject }: NonNullable<Watch["earlier"]>,
    response: Response,
  ) {
    if (response.type === "item") entries.push(entryOf(response));
    else if (response.type === "called") {
      outputs.set(callKey(response), response.output);
    } else {
      watch.earlier = null;
      if (response.type === "error") {
        reject(new Error(response.message));
        return;
      }
      const { session } = watch;
      this.events.onMessage({
        type: "session.earlier",
        session,
        entries,
        outputs,
      });
      resolve(null);
    }
  }

  private onConversation(watch: Watch, response: Response) {
    const { session, history } = watch;
    switch (response.type) {
      case "item": {
        const entry = entryOf(response);
        if (history !== null) history.entries.push(entry);
        else {
          const change = { type: "set", entry } as const;
          this.events.onMessage({ type: "transcript", session, change });
        }
        break;
      }
      case "append": {
        const { position: id, text } = response;
        const change = { type: "append", id, text } as const;
        this.events.onMessage({ type: "transcript", session, change });
        break;
      }
      case "called": {
        const { output } = response;
        const key = callKey(response);
        if (history !== null) history.outputs.set(key, output);
        else {
          this.events.onMessage({
            type: "session.output",
            session,
            key,
            output,
          });
        }
        break;
      }
      case "waiting": {
        const waiting = response.prompts;
        if (history !== null) history.waiting = waiting;
        else {
          this.events.onMessage({ type: "session.waiting", session, waiting });
        }
        break;
      }
      case "approvals": {
        const approvals = response.approvals.map(approvalOf);
        if (history !== null) history.approvals = approvals;
        else {
          this.events.onMessage({
            type: "session.approvals",
            session,
            approvals,
          });
        }
        break;
      }
      case "snapshot_end": {
        const info = this.sessions.get(session);
        if (history === null || info === undefined) break;
        watch.history = null;
        const snapshot = { ...summaryOf(info), ...history };
        this.events.onMessage({ type: "session.reset", session: snapshot });
        watch.resolve(null);
        break;
      }
      case "error":
        this.watch = null;
        watch.reject(new Error(response.message));
        break;
      case "harnesses":
      case "models":
      case "skills":
      case "harness_models":
      case "pairing":
      case "passages":
      case "found":
      case "search_key":
      case "mcp_servers":
      case "image":
      case "folder":
      case "found_files":
      case "text":
      case "session":
      case "sessions_deleted":
      case "workspaces":
      case "workspace":
      case "usage":
      case "repository":
      case "changes":
      case "diff":
      case "session_started":
      case "accepted":
        // Never about a conversation.
        break;
    }
  }
}
