// The page's connection to urd: one WebSocket, reopened whenever it closes. It
// turns urd's messages into the page's events and the page's commands into
// urd's requests.

import type { ConnectionEvents, Socket, Stored } from "./model";
import { Samples, sampleSettings } from "./samples";
import type {
  Agent,
  Approval,
  Command,
  Result,
  SessionEvent,
  SessionId,
  SessionSummary,
} from "./session";
import type { Entry } from "./entries";
import { approvalOf, entryOf, summaryOf } from "./translate";
import {
  type Hello,
  type HelloReply,
  type Message,
  protocol,
  type RequestBody,
  type Response,
  type SessionInfo,
} from "./urd";

const firstRetryMs = 500;
const lastRetryMs = 5000;

type Pending<T> = {
  resolve: (value: T) => void;
  reject: (error: Error) => void;
};

type History = {
  entries: Entry[];
  steers: readonly Message[];
  approvals: readonly Approval[];
};

/** The conversation the connection has open. */
type Watch = Pending<null> & {
  /** Its request's ID, which every message about it carries. */
  id: number;
  session: SessionId;
  /** What has arrived of its history, until all of it has. */
  history: History | null;
};

export class Connection implements Socket {
  private ws: WebSocket | null = null;
  private welcomed = false;
  /** Whether `ws` has delivered the list of sessions. */
  private ready = false;
  private nextId = 1;
  private readonly pending = new Map<number, Pending<Response>>();
  private agents: Agent[] = [];
  private readonly sessions = new Map<SessionId, SessionInfo>();
  private readonly samples = new Samples();
  private workspaces: string[];
  /** The ID of the request that watches the sessions. */
  private list = 0;
  private watch: Watch | null = null;
  private retryMs = firstRetryMs;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private stopped = false;

  constructor(
    private readonly events: ConnectionEvents,
    private readonly open: () => WebSocket,
    /** Posts a path to `folderPath`. */
    private readonly folder: (path: string) => Promise<globalThis.Response>,
    /** The workspaces, which this browser keeps: urd has no list of them. */
    private readonly kept: Stored,
  ) {
    this.workspaces = JSON.parse(kept.read() ?? "[]") as string[];
    this.connect();
  }

  async send<T extends Command>(command: T): Promise<Result<T["type"]>> {
    if (!this.ready) throw new Error("Ur is not connected.");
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
        const found = await this.folder(command.path);
        const path = await found.text();
        if (!found.ok) throw new Error(path);
        this.setWorkspaces([...new Set([...this.workspaces, path])]);
        return { path };
      }
      case "workspace.remove":
        this.setWorkspaces(this.workspaces.filter((p) => p !== command.path));
        return null;
      case "agent.restart":
        throw new Error("urd can’t restart an agent by itself yet.");
      case "session.create": {
        const reply = await this.request({
          type: "start_session",
          directory: command.cwd,
          harness: command.agent,
          mode: command.mode,
        });
        if (reply.type !== "session_started") throw new Error(reply.type);
        return { session: String(reply.session) };
      }
      case "session.watch":
        return this.openConversation(command.session);
      case "session.prompt": {
        const session = Number(command.session);
        await this.request({ type: "send", session, text: command.text });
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
      case "session.stop":
        await this.request({
          type: "stop_session",
          session: Number(command.session),
        });
        return null;
      case "session.archive":
      case "session.unarchive":
        await this.request({
          type: "archive_session",
          session: Number(command.session),
          archived: command.type === "session.archive",
        });
        return null;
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
      case "session.stopProcess":
        this.samples.stopProcess(command.session);
        this.publish(command.session);
        return null;
    }
  }

  private setWorkspaces(workspaces: string[]) {
    this.workspaces = workspaces;
    this.kept.write(JSON.stringify(workspaces));
    this.events.onMessage({ type: "workspaces", workspaces });
  }

  /** Session `session` as the page shows it, if there is one. */
  private summary(session: SessionId): SessionSummary | null {
    const info = this.sessions.get(session);
    if (info === undefined) return null;
    const known = summaryOf(info, this.agents);
    return {
      ...known,
      processStarts: this.processes(known)
        .filter(({ finishedAt }) => finishedAt === undefined)
        .map(({ startedAt }) => Date.parse(startedAt)),
    };
  }

  private processes({ id, phase }: Pick<SessionSummary, "id" | "phase">) {
    return phase === "stored" ? [] : this.samples.processes(id);
  }

  /** Tells the page how `id` stands, with the samples it shows if it is watched. */
  private publish(id: SessionId) {
    const summary = this.summary(id);
    if (!this.ready || summary === null) return;
    const processes = this.processes(summary);
    const events: SessionEvent[] = [
      { type: "session", session: summary },
      { type: "session.processes", session: id, processes },
    ];
    for (const event of events) this.events.onMessage(event);
  }

  private async openConversation(session: SessionId | null) {
    // A page watches one conversation, and urd sends one per connection.
    this.watch?.resolve(null);
    this.watch = null;
    if (session === null) return null;
    return new Promise<null>((resolve, reject) => {
      const id = this.post({
        type: "open_conversation",
        session: Number(session),
      });
      const history = { entries: [], steers: [], approvals: [] };
      this.watch = { id, session, history, resolve, reject };
    });
  }

  /** Sends `body` and returns the ID its responses carry. */
  private post(body: RequestBody) {
    const id = this.nextId++;
    this.ws?.send(JSON.stringify({ id, ...body }));
    return id;
  }

  /** Sends `body` and resolves with its one response, or rejects with urd's reason. */
  private request(body: RequestBody) {
    return new Promise<Response>((resolve, reject) => {
      this.pending.set(this.post(body), { resolve, reject });
    });
  }

  private connect() {
    const ws = this.open();
    this.ws = ws;
    ws.onopen = () => {
      // A page has no process of its own.
      const hello: Hello = { protocol, name: "ur-web", build: "dev", pid: 0 };
      ws.send(JSON.stringify(hello));
    };
    ws.onmessage = (event) => {
      const message: unknown = JSON.parse(String(event.data));
      if (this.welcomed) this.onResponse(message as Response);
      else this.onHello(message as HelloReply);
    };
    ws.onclose = () => {
      this.ws = null;
      this.welcomed = false;
      this.ready = false;
      const lost: Pick<Pending<never>, "reject">[] = [
        ...this.pending.values(),
        ...(this.watch === null ? [] : [this.watch]),
      ];
      this.pending.clear();
      this.watch = null;
      this.sessions.clear();
      for (const { reject } of lost) {
        reject(new Error("The connection to urd closed."));
      }
      if (this.stopped) return;
      this.events.onLink("connecting");
      this.timer = setTimeout(() => this.connect(), this.retryMs);
      this.retryMs = Math.min(this.retryMs * 2, lastRetryMs);
    };
  }

  private onHello(reply: HelloReply) {
    if (reply.type === "error") {
      this.close();
      this.events.onIncompatible(reply.message);
      return;
    }
    this.welcomed = true;
    this.post({ type: "list_harnesses" });
    this.list = this.post({ type: "watch_sessions" });
  }

  private onResponse(response: Response) {
    const { id } = response;
    if (response.type === "harnesses") {
      this.agents = response.harnesses.map((harness) => ({
        ...harness,
        status: { state: "ready", settings: sampleSettings },
      }));
    } else if (id === this.list) {
      this.onList(response);
    } else if (id === this.watch?.id) {
      this.onConversation(this.watch, response);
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
      const id = String(response.session.id);
      this.sessions.set(id, response.session);
      this.publish(id);
    } else if (response.type === "snapshot_end") {
      this.ready = true;
      this.retryMs = firstRetryMs;
      this.events.onLink("open");
      this.events.onMessage({
        type: "snapshot",
        agents: this.agents,
        workspaces: this.workspaces,
        sessions: [...this.sessions.keys()].flatMap(
          (id) => this.summary(id) ?? [],
        ),
      });
    }
  }

  private onConversation(watch: Watch, response: Response) {
    const { session, history } = watch;
    switch (response.type) {
      case "item": {
        const entry = entryOf(response.position, response.item);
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
      case "queued": {
        const steers = response.messages;
        if (history !== null) history.steers = steers;
        else this.events.onMessage({ type: "session.steers", session, steers });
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
        const summary = this.summary(session);
        if (history === null || summary === null) break;
        watch.history = null;
        const processes = this.processes(summary);
        const snapshot = { ...summary, ...history, processes };
        this.events.onMessage({ type: "session.reset", session: snapshot });
        watch.resolve(null);
        break;
      }
      case "error":
        this.watch = null;
        watch.reject(new Error(response.message));
        break;
      case "harnesses":
      case "session":
      case "session_started":
      case "accepted":
        // Never about a conversation.
        break;
    }
  }
}
