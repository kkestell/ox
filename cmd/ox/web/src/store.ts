import { useSyncExternalStore } from "react";
import { isImage, localId } from "./attachment.ts";
import type { Attention } from "./attention.ts";
import {
  type ComposerState,
  type Composers,
  type Editor,
  eligible,
  emptyComposer,
  type Operation,
  ready,
  restored,
} from "./composer.ts";
import type { Link } from "./connection.ts";
import { type Draft, type Drafts, type NewSessionForm, type Probe, type Target, temporaryDraft } from "./drafts.ts";
import { type Files, type Reading, sessionFileLinks } from "./files.ts";
import { unfinishedStarts } from "./processes.ts";
import type {
  Catalog,
  FileContent,
  FollowUp,
  ListedSession,
  Notification,
  SessionSnapshot,
  Update,
  Workspace,
} from "./protocol.ts";
import type { Route } from "./route.ts";
import {
  type Configuration,
  canChoose,
  chooseDraftSettings,
  draftEffort,
  type Selection,
  settingMenus,
} from "./settings.ts";
import { type Collapsed, noneCollapsed, type Section, toggleCollapsed, toggleFamily } from "./sidebar.ts";
import {
  closeTab,
  type Edge,
  initialTabs,
  keepTab,
  moveTab,
  resizeSplit,
  showTab,
  type TabId,
  type TabLayout,
  viewTab,
} from "./tabs.ts";
import { emptyTranscript, project, type Transcript } from "./transcript.ts";
import { emptyUsage, projectUsage, type UsageStatus } from "./usage.ts";

export type Dialog =
  | { readonly kind: "rename"; readonly session_id: string; readonly label: string }
  | { readonly kind: "delete"; readonly session_id: string; readonly label: string }
  // archive asks before archiving a session whose worktree holds work; reason is oxd's.
  | { readonly kind: "archive"; readonly session_id: string; readonly label: string; readonly reason: string }
  | { readonly kind: "add"; readonly draftId?: string }
  | { readonly kind: "remove"; readonly workspace_id: string; readonly name: string }
  | { readonly kind: "renameWorkspace"; readonly workspace_id: string; readonly name: string; readonly folder: string }
  | { readonly kind: "failed"; readonly title: string; readonly message: string }
  | { readonly kind: "settings"; readonly openrouter: OpenRouterReading; readonly pairing: PairingReading };

type PairingLoad = { readonly status: "loading" };
export type PairingReading =
  | PairingLoad
  | { readonly status: "off" }
  | { readonly status: "ready"; readonly code: string; readonly address: string }
  | { readonly status: "failed"; readonly error: string };

type OpenRouterLoad = { readonly status: "loading" };
type OpenRouterMutation = { readonly status: "saving" } | { readonly status: "removing" };
export type OpenRouterReading =
  | OpenRouterLoad
  | OpenRouterMutation
  | { readonly status: "failed"; readonly error: string }
  | { readonly status: "ready"; readonly key_set: boolean; readonly error?: string };

export function canSaveOpenRouter(reading: OpenRouterReading, link: Link, key: string): boolean {
  return link === "connected" && reading.status === "ready" && !reading.key_set && key.trim() !== "";
}

export function canRemoveOpenRouter(reading: OpenRouterReading, link: Link): boolean {
  return link === "connected" && reading.status === "ready" && reading.key_set;
}

// State is everything the client shows. It is replaced on each change, with
// the parts that did not change kept by reference, so a selector that returns
// a part of it changes only when that part does.
export type State = {
  readonly link: Link;
  readonly section: Section;
  readonly collapsed: Collapsed;
  // closedFamilies holds the sessions whose families the user closed in the
  // sidebar, in every section. Every other family is open.
  readonly closedFamilies: ReadonlySet<string>;
  // listing is workspace/list's workspaces, absent until its reply arrives.
  readonly listing?: readonly Workspace[];
  // catalog is harness/list's reply, absent until it arrives.
  readonly catalog?: Catalog;
  // load is the selected session's session/get, absent with none selected.
  readonly load?: SessionLoad;
  readonly files?: Files;
  readonly tabs: ReadonlyMap<string, TabLayout>;
  readonly previews: ReadonlyMap<string, Reading<FileContent>>;
  // sourceShown holds the preview keys of Markdown files showing their source.
  readonly sourceShown: ReadonlySet<string>;
  readonly dialog?: Dialog;
  readonly drafts: Drafts;
  readonly probe?: Probe;
  readonly composers: Composers;
  readonly composerStorageError?: boolean;
  readonly approvalFlights: ReadonlySet<string>;
};

type SessionReadings = {
  readonly processes: SessionSnapshot["processes"];
  readonly transcript: Transcript;
  readonly follow_ups: FollowUp[];
  readonly configuration: Configuration;
  readonly usageStatus: UsageStatus;
};
type PendingLoad =
  | { readonly id: string; readonly status: "loading" }
  | ({ readonly id: string; readonly status: "refreshing" } & SessionReadings);
export type SessionLoad =
  | PendingLoad
  | ({ readonly id: string; readonly status: "loaded" } & SessionReadings)
  | { readonly id: string; readonly status: "failed"; readonly message: string };

export type Store = ReturnType<typeof createStore>;

export function createStore(composers: Composers = new Map()) {
  let state: State = {
    link: "connecting",
    section: "workspaces",
    collapsed: noneCollapsed,
    closedFamilies: new Set(),
    tabs: new Map(),
    previews: new Map(),
    sourceShown: new Set(),
    drafts: new Map(),
    composers,
    approvalFlights: new Set(),
  };
  const listeners = new Set<(previous: State) => void>();
  const set = (next: State) => {
    if (next === state) return;
    const previous = state;
    state = next;
    for (const listener of listeners) listener(previous);
  };
  function putTabs(id: string, layout: TabLayout) {
    if (layout !== tabsOf(state, id)) set({ ...state, tabs: new Map(state.tabs).set(id, layout) });
  }
  function putComposer(id: string, draft: ComposerState) {
    const composers = new Map(state.composers);
    if (!draft.text && !draft.items?.length && !draft.reading?.size && !draft.pending && !draft.error)
      composers.delete(id);
    else composers.set(id, draft);
    set({ ...state, composers });
  }
  function putDraft(draft: Draft) {
    set({ ...state, drafts: new Map(state.drafts).set(draft.id, draft) });
  }
  function dropDraft(id: string) {
    const drafts = new Map(state.drafts);
    if (drafts.delete(id)) set({ ...state, drafts });
  }
  function reveal(workspace_id: string) {
    const collapsed = state.collapsed.workspaces.has(workspace_id)
      ? toggleCollapsed(state.collapsed, "workspaces", workspace_id)
      : state.collapsed;
    if (collapsed !== state.collapsed || state.section !== "workspaces")
      set({ ...state, collapsed, section: "workspaces" });
  }
  function editPrompt(target: Target, change: (editor: Editor) => Partial<Editor>) {
    if (target.kind === "draft") {
      const draft = state.drafts.get(target.id);
      if (draft && !draft.creating) putDraft({ ...draft, ...change(draft) });
    } else {
      const session = listedSession(state, target.id);
      const draft = composer(state, target.id);
      if (session && !session.archived) putComposer(target.id, { ...draft, ...change(draft) });
    }
  }
  return {
    get: () => state,
    editPrompt,
    setFiles(files?: Files) {
      if (state.files !== files) set({ ...state, files });
    },
    hydrateTabs(tabs: State["tabs"]) {
      if (tabs !== state.tabs) set(pruneUnlisted({ ...state, tabs }));
    },
    showRoute(route: Route) {
      if (route.kind !== "session") return;
      const tab = viewTab(route.view);
      if (tab) putTabs(route.id, showTab(tabsOf(state, route.id), tab));
    },
    keepTab(id: string, tab: TabId) {
      putTabs(id, keepTab(tabsOf(state, id), tab));
    },
    closeTab(id: string, tab: TabId) {
      putTabs(id, closeTab(tabsOf(state, id), tab));
    },
    moveTab(id: string, tab: TabId, pane: number, edge: Edge, before?: TabId) {
      putTabs(id, moveTab(tabsOf(state, id), tab, pane, edge, before));
    },
    resizeSplit(id: string, split: number, ratio: number) {
      putTabs(id, resizeSplit(tabsOf(state, id), split, ratio));
    },
    setPreview(key: string, reading: Reading<FileContent>) {
      set({ ...state, previews: new Map(state.previews).set(key, reading) });
    },
    keepPreviews(keys: ReadonlySet<string>) {
      const kept = [...state.previews].filter(([key]) => keys.has(key));
      if (kept.length !== state.previews.size) set({ ...state, previews: new Map(kept) });
    },
    startDraft(workspace_id: string, blank?: string) {
      if (!state.catalog || !state.listing?.some((w) => w.workspace_id === workspace_id)) return;
      reveal(workspace_id);
      const current = blank && state.drafts.get(blank);
      if (current && temporaryDraft(current)) {
        if (current.form.workspace_id !== workspace_id)
          putDraft({ ...current, form: { ...current.form, workspace_id } });
        return current.id;
      }
      const id = localId();
      putDraft({
        id,
        created: Date.now(),
        text: "",
        form: { ...state.catalog.defaults, workspace_id, worktree: true },
      });
      return id;
    },
    editForm(id: string, form: NewSessionForm) {
      const draft = state.drafts.get(id);
      if (!draft || draft.creating) return;
      if (form.workspace_id !== draft.form.workspace_id) reveal(form.workspace_id);
      putDraft({ ...draft, form });
    },
    chooseDraftSetting(id: string, selection: Selection) {
      const draft = state.drafts.get(id);
      if (!draft || draft.creating || !state.catalog) return;
      const settings = chooseDraftSettings(state.catalog, draft.form, selection);
      if (settings) putDraft({ ...draft, form: { ...draft.form, ...settings } });
    },
    discardDraft(id: string) {
      if (!state.drafts.get(id)?.creating) dropDraft(id);
    },
    setProbe(probe?: Probe) {
      if (state.probe !== probe) set({ ...state, probe });
    },
    beginCreate(id: string) {
      const draft = state.drafts.get(id);
      if (!draft || draft.creating || !createReady(state, draft)) return;
      const creating = { ...draft, items: draft.items?.filter(isImage), creating: true, error: undefined };
      putDraft(creating);
      return creating;
    },
    settleCreate(id: string, error?: string) {
      const draft = state.drafts.get(id);
      if (!draft?.creating) return;
      if (error === undefined) dropDraft(id);
      else putDraft({ ...draft, creating: false, error });
    },
    beginApproval(id: string, request_id: string): boolean {
      if (!canAnswerApproval(state, id, request_id)) return false;
      set({ ...state, approvalFlights: new Set([...state.approvalFlights, approvalKey(id, request_id)]) });
      return true;
    },
    settleApproval(id: string, request_id: string) {
      const key = approvalKey(id, request_id);
      if (!state.approvalFlights.has(key)) return;
      const approvalFlights = new Set(state.approvalFlights);
      approvalFlights.delete(key);
      set({ ...state, approvalFlights });
    },
    composerStorageFailed() {
      if (!state.composerStorageError) set({ ...state, composerStorageError: true });
    },
    hydrateComposers(composers: Composers, drafts: Drafts = new Map()) {
      set(pruneUnlisted({ ...state, composers, drafts }));
    },
    editComposer(id: string, text: string) {
      const session = listedSession(state, id);
      const draft = composer(state, id);
      if (session && !session.archived && text !== draft.text) putComposer(id, { ...draft, text });
    },
    beginComposer(id: string, kind: Exclude<Operation["kind"], "configure">): Operation | undefined {
      const session = listedSession(state, id);
      const draft = composer(state, id);
      if (!session || !eligible(session, draft, kind)) return;
      if (
        (kind === "queue" || kind === "stop_and_send") &&
        !(state.link === "connected" && state.load?.status === "loaded" && state.load.id === id)
      )
        return;
      const pending: Operation =
        kind === "interrupt" ? { kind } : { kind, text: draft.text, items: draft.items?.filter(isImage) };
      putComposer(id, { ...("text" in pending ? emptyComposer : draft), pending, error: undefined });
      return pending;
    },
    beginConfigure(id: string, selection: Selection) {
      const session = listedSession(state, id);
      const draft = composer(state, id);
      const load = state.load;
      if (!session || load?.id !== id || load.status !== "loaded") return;
      const view = settingMenus(
        state.catalog,
        session.harness,
        load.configuration,
        state.link === "connected" && !session.archived && !draft.pending,
      );
      if (!canChoose(view, selection)) return;
      const pending = { kind: "configure", patch: { [selection.field]: selection.value } } as const;
      putComposer(id, { ...draft, pending, error: undefined });
      return pending;
    },
    settleComposer(id: string, request: Operation, error?: string) {
      const draft = composer(state, id);
      if (draft.pending !== request) return;
      if (request.kind === "configure") {
        putComposer(id, { ...draft, pending: undefined });
        return;
      }
      putComposer(id, {
        ...draft,
        ...(error !== undefined && "text" in request ? restored(request, draft) : {}),
        pending: undefined,
        error,
      });
    },
    subscribe(listener: (previous: State) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    // apply applies a batch of notifications in order, notifying subscribers
    // once if any changed the state.
    apply(notifications: readonly Notification[]) {
      let next = notifications.reduce(reduce, state);
      const load = state.load;
      if (load?.status === "loaded") {
        const updates: Update[] = [];
        let configuration = load.configuration;
        let processes = load.processes;
        let follow_ups = load.follow_ups;
        for (const { method, params } of notifications) {
          if (method === "session/update" && params.session_id === load.id) {
            if (params.type === "processes") processes = params.processes;
            else updates.push(params);
          }
          if (method === "session/follow_ups" && params.session_id === load.id) {
            follow_ups = params.follow_ups;
            if (params.error)
              next = { ...next, dialog: { kind: "failed", title: "Follow-up Not Delivered", message: params.error } };
          }
          if (method === "session/configured" && params.session_id === load.id) {
            const { model, effort, permission_mode, pending, error } = params;
            configuration = { model, effort, permission_mode, pending };
            if (error) next = { ...next, dialog: { kind: "failed", title: "Can’t Configure Session", message: error } };
          }
        }
        const transcript = project(load.transcript, updates, undefined, sessionFileLinks(next.listing, load.id));
        const usageStatus = projectUsage(load.usageStatus, updates);
        if (
          processes !== load.processes ||
          transcript !== load.transcript ||
          configuration !== load.configuration ||
          usageStatus !== load.usageStatus ||
          follow_ups !== load.follow_ups
        )
          next = { ...next, load: { ...load, processes, transcript, configuration, usageStatus, follow_ups } };
      }
      set(next.listing !== state.listing ? pruneUnlisted(next) : next);
    },
    setLink(link: Link) {
      if (link !== state.link) set({ ...state, link });
    },
    setListing(listing: readonly Workspace[]) {
      let next = pruneUnlisted({ ...state, listing });
      const load = next.load;
      if (load?.status === "loaded" && load.transcript.tail?.kind === "reply") {
        const transcript = project(load.transcript, [], undefined, sessionFileLinks(next.listing, load.id));
        if (transcript !== load.transcript) next = { ...next, load: { ...load, transcript } };
      }
      set(next);
    },
    setSection(section: Section) {
      if (state.section !== section) set({ ...state, section });
    },
    toggleCollapsed(section: Section, workspaceId: string) {
      set({ ...state, collapsed: toggleCollapsed(state.collapsed, section, workspaceId) });
    },
    toggleSource(key: string) {
      const sourceShown = new Set(state.sourceShown);
      if (!sourceShown.delete(key)) sourceShown.add(key);
      set({ ...state, sourceShown });
    },
    toggleFamily(sessionId: string) {
      set({ ...state, closedFamilies: toggleFamily(state.closedFamilies, sessionId) });
    },
    setCatalog(catalog: Catalog) {
      let drafts: Map<string, Draft> | undefined;
      for (const [id, draft] of state.drafts) {
        const effort = draftEffort(catalog, draft.form);
        if (effort === draft.form.effort) continue;
        drafts ??= new Map(state.drafts);
        drafts.set(id, { ...draft, form: { ...draft.form, effort } });
      }
      set({ ...state, catalog, drafts: drafts ?? state.drafts });
    },
    showDialog(dialog: Dialog) {
      set({ ...state, dialog });
    },
    closeDialog() {
      set({ ...state, dialog: undefined });
    },
    beginSettingsRead(open = false) {
      if (!open && state.dialog?.kind !== "settings") return;
      const openrouter: OpenRouterLoad = { status: "loading" };
      const pairing: PairingLoad = { status: "loading" };
      set({ ...state, dialog: { kind: "settings", openrouter, pairing } });
      return { openrouter, pairing };
    },
    beginUnpair() {
      if (state.dialog?.kind !== "settings" || state.dialog.pairing.status !== "ready" || state.link !== "connected")
        return;
      const request: PairingLoad = { status: "loading" };
      set({ ...state, dialog: { ...state.dialog, pairing: request } });
      return request;
    },
    settlePairing(request: PairingLoad, pairing: PairingReading) {
      if (state.dialog?.kind !== "settings" || state.dialog.pairing !== request) return;
      set({ ...state, dialog: { ...state.dialog, pairing } });
    },
    settleOpenRouterRead(request: OpenRouterLoad, reading: OpenRouterReading) {
      if (state.dialog?.kind !== "settings" || state.dialog.openrouter !== request) return;
      set({ ...state, dialog: { ...state.dialog, openrouter: reading } });
    },
    beginOpenRouterSave(key: string) {
      if (state.dialog?.kind !== "settings" || !canSaveOpenRouter(state.dialog.openrouter, state.link, key)) return;
      const request: OpenRouterMutation = { status: "saving" };
      set({ ...state, dialog: { ...state.dialog, openrouter: request } });
      return request;
    },
    beginOpenRouterRemove() {
      if (state.dialog?.kind !== "settings" || !canRemoveOpenRouter(state.dialog.openrouter, state.link)) return;
      const request: OpenRouterMutation = { status: "removing" };
      set({ ...state, dialog: { ...state.dialog, openrouter: request } });
      return request;
    },
    settleOpenRouterMutation(request: OpenRouterMutation, error?: string) {
      if (state.dialog?.kind !== "settings" || state.dialog.openrouter !== request) return;
      const key_set = error === undefined ? request.status === "saving" : request.status === "removing";
      set({ ...state, dialog: { ...state.dialog, openrouter: { status: "ready", key_set, error } } });
    },
    loading(id: string) {
      const old = state.load;
      const load: PendingLoad =
        old?.id === id && "transcript" in old ? { ...old, status: "refreshing" } : { id, status: "loading" };
      set({ ...state, load });
      return load;
    },
    loaded(
      request: PendingLoad,
      {
        processes,
        history,
        approvals,
        queued,
        follow_ups = [],
        model,
        effort,
        permission_mode,
        pending,
      }: SessionSnapshot,
    ) {
      if (state.load !== request) return;
      const transcript = project(
        emptyTranscript,
        [
          ...history,
          ...approvals.map((approval): Update => ({ type: "approval", ...approval })),
          ...queued.map((input): Update => ({ type: "prompt_queued", ...input })),
        ],
        request.status === "refreshing" ? request.transcript.rows : undefined,
        sessionFileLinks(state.listing, request.id),
      );
      set({
        ...state,
        load: {
          id: request.id,
          status: "loaded",
          processes,
          transcript,
          follow_ups,
          configuration: { model, effort, permission_mode, pending },
          usageStatus: projectUsage(emptyUsage, history),
        },
      });
    },
    failed(request: PendingLoad, message: string) {
      if (state.load === request) set({ ...state, load: { id: request.id, status: "failed", message } });
    },
    unload() {
      if (state.load) set({ ...state, load: undefined });
    },
  };
}

export const tabsOf = (state: State, id: string) => state.tabs.get(id) ?? initialTabs;

export function composer(state: State, id: string): ComposerState {
  return state.composers.get(id) ?? emptyComposer;
}

export function createReady(state: State, draft: Draft) {
  const probe = state.probe;
  return (
    ready(draft) &&
    !draft.creating &&
    !!state.catalog &&
    !!state.listing?.some((w) => w.workspace_id === draft.form.workspace_id) &&
    state.link === "connected" &&
    probe?.status === "loaded" &&
    probe.id === draft.id &&
    probe.workspace_id === draft.form.workspace_id
  );
}

const approvalKey = (id: string, request_id: string) => JSON.stringify([id, request_id]);

function sessionApprovals(state: State, id: string) {
  const load = state.load;
  return load?.id === id && "transcript" in load ? load.transcript.approvals : undefined;
}

export function frontApproval(state: State, id: string) {
  return sessionApprovals(state, id)?.values().next().value;
}

export function approvalCount(state: State, id: string) {
  return sessionApprovals(state, id)?.size ?? 0;
}

export function canAnswerApproval(state: State, id: string, request_id: string): boolean {
  const session = listedSession(state, id);
  return (
    state.link === "connected" &&
    !!session &&
    !session.archived &&
    state.load?.status === "loaded" &&
    frontApproval(state, id)?.request_id === request_id &&
    !state.approvalFlights.has(approvalKey(id, request_id))
  );
}

function pruneUnlisted(state: State): State {
  const listing = state.listing;
  if (!listing) return state;
  const tabs = [...state.tabs].filter(([id]) => listedSession(state, id));
  if (tabs.length !== state.tabs.size) state = { ...state, tabs: new Map(tabs) };
  const drafts = [...state.drafts].filter(([, d]) => listing.some((w) => w.workspace_id === d.form.workspace_id));
  if (drafts.length !== state.drafts.size) state = { ...state, drafts: new Map(drafts) };
  let composers: Map<string, ComposerState> | undefined;
  for (const [id, editor] of state.composers) {
    const session = listedSession(state, id);
    if (!session || (session.archived && editor.reading?.size)) {
      composers ??= new Map(state.composers);
      if (session) composers.set(id, { ...editor, reading: undefined });
      else composers.delete(id);
    }
  }
  return composers ? { ...state, composers } : state;
}

// Before the listing loads, its reply already reflects these notifications.
function reduce(state: State, notification: Notification): State {
  const { listing } = state;
  if (!listing) return state;
  switch (notification.method) {
    case "workspace/created": {
      const workspace = notification.params;
      return { ...state, listing: [...listing, { ...workspace, sessions: [] }] };
    }
    case "workspace/removed": {
      const { workspace_id } = notification.params;
      if (!listing.some((w) => w.workspace_id === workspace_id)) return state;
      return { ...state, listing: listing.filter((w) => w.workspace_id !== workspace_id) };
    }
    case "workspace/renamed": {
      const { workspace_id, name } = notification.params;
      const i = listing.findIndex((w) => w.workspace_id === workspace_id);
      if (i < 0 || listing[i].name === name) return state;
      const { name: _, ...workspace } = listing[i];
      return { ...state, listing: listing.with(i, name === undefined ? workspace : { ...workspace, name }) };
    }
    case "session/created": {
      const { workspace_id, ...session } = notification.params;
      const i = listing.findIndex((w) => w.workspace_id === workspace_id);
      if (i < 0) return state;
      const workspace = listing[i];
      return { ...state, listing: listing.with(i, { ...workspace, sessions: [...workspace.sessions, session] }) };
    }
    case "session/destroyed": {
      const { session_id } = notification.params;
      return changeSession(state, session_id, () => undefined);
    }
    case "session/labeled": {
      const { session_id, label } = notification.params;
      return changeSession(state, session_id, (s) => (s.label === label ? s : { ...s, label }));
    }
    case "session/unread": {
      const { session_id, unread } = notification.params;
      return changeSession(state, session_id, (s) => (s.unread === unread ? s : { ...s, unread }));
    }
    case "session/read": {
      const { session_id } = notification.params;
      return changeSession(state, session_id, (s) => {
        if (s.unread === undefined) return s;
        const { unread: _, ...rest } = s;
        return rest;
      });
    }
    case "session/archived":
    case "session/unarchived":
    case "session/pinned":
    case "session/unpinned":
    case "session/paused":
    case "session/resumed": {
      const { method } = notification;
      const { session_id } = notification.params;
      const [key, enabled] = (
        {
          "session/archived": ["archived", true],
          "session/unarchived": ["archived", false],
          "session/pinned": ["pinned", true],
          "session/unpinned": ["pinned", false],
          "session/paused": ["paused", true],
          "session/resumed": ["paused", false],
        } as const
      )[method];
      const next = changeSession(state, session_id, (s) => {
        if (!!s[key] === enabled) return s;
        if (enabled) return { ...s, [key]: true };
        const { [key]: _, ...rest } = s;
        return rest;
      });
      // An archive invalidates unfinished file reads even if a later notification
      // in the same batch unarchives the session.
      const editor = next.composers.get(session_id);
      if (method !== "session/archived" || !editor?.reading?.size) return next;
      return { ...next, composers: new Map(next.composers).set(session_id, { ...editor, reading: undefined }) };
    }
    case "session/configured": {
      const { session_id, pending } = notification.params;
      return changeSession(state, session_id, (s) => {
        if (pending) return { ...s, pending };
        if (!s.pending) return s;
        const { pending: _, ...rest } = s;
        return rest;
      });
    }
    case "session/follow_ups":
      return state;
    case "session/update": {
      const update = notification.params;
      if (update.type === "processes") {
        const starts = unfinishedStarts(update.processes);
        return changeSession(state, update.session_id, (s) => ({ ...s, process_starts: starts }));
      }
      if (update.type === "prompt") {
        const { turn_started_at, sidebar_recency } = update;
        if (turn_started_at === undefined && sidebar_recency === undefined) return state;
        return changeSession(state, update.session_id, (s) => ({
          ...s,
          turn_started_at: turn_started_at ?? s.turn_started_at,
          sidebar_recency: sidebar_recency ?? s.sidebar_recency,
        }));
      }
      if (update.type !== "state" && update.type !== "parked") return state;
      const next = update.type === "state" ? update.state : "parked";
      const since = update.type === "state" ? update.turn_started_at : undefined;
      return changeSession(state, update.session_id, (s) => {
        if (s.state === next && s.turn_started_at === since) return s;
        const { turn_started_at: _, ...rest } = s;
        return since === undefined ? { ...rest, state: next } : { ...s, state: next, turn_started_at: since };
      });
    }
  }
}

function changeSession(state: State, id: string, change: (s: ListedSession) => ListedSession | undefined): State {
  const listing = state.listing!;
  for (const [i, workspace] of listing.entries()) {
    const sessions = workspace.sessions;
    const at = sessions.findIndex((s) => s.session_id === id);
    if (at < 0) continue;
    const next = change(sessions[at]);
    if (next === sessions[at]) return state;
    return {
      ...state,
      listing: listing.with(i, { ...workspace, sessions: next ? sessions.with(at, next) : sessions.toSpliced(at, 1) }),
    };
  }
  return state;
}

// listedSession is the listed session id, absent while the listing does not
// hold it.
export function listedSession(state: Pick<State, "listing">, id: string): ListedSession | undefined {
  for (const workspace of state.listing ?? []) {
    const session = workspace.sessions.find((s) => s.session_id === id);
    if (session) return session;
  }
  return undefined;
}

// readThrough is the position to mark the session id read through: its listed
// unread position, while the page is focused and the session's session/get has
// answered, so what the page shows holds that turn.
export function readThrough(state: State, id: string, attention: Attention): number | undefined {
  if (attention !== "focused" || state.load?.id !== id || state.load.status !== "loaded") return undefined;
  return listedSession(state, id)?.unread;
}

export const store = createStore();

// useOx returns select's value of the state, re-rendering when it changes.
// select returns a value held in the state or a primitive, never a new object.
export function useOx<T>(select: (state: State) => T): T {
  return useSyncExternalStore(store.subscribe, () => select(store.get()));
}
