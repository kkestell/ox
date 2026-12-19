import { attention } from "./attention.ts";
import { wirePrompt } from "./composer.ts";
import { Disconnected, type Rpc, RpcError } from "./connection.ts";
import { temporaryDraft } from "./drafts.ts";
import {
  canBrowseFiles,
  type Files,
  fileOrder,
  type Git,
  gitChanges,
  invalidatesFiles,
  joinPath,
  type PreviewTarget,
  type Reading,
  setFolder,
} from "./files.ts";
import { currentRoute, select } from "./navigation.ts";
import type {
  ApprovalResponse,
  FileContent,
  FolderEntry,
  FollowUpPatch,
  ListedSession,
  Notification,
  Workspace,
} from "./protocol.ts";
import { selectedSession } from "./route.ts";
import type { Selection } from "./settings.ts";
import { folderName, type SessionAction, workspaceName } from "./sidebar.ts";
import { frontApproval, listedSession, readThrough, type State, store } from "./store.ts";

// A call before the first connection fails just like one on a closed connection.
let call: Rpc = () => Promise.reject(new Disconnected("not connected to oxd"));

// worktreeHoldsWork is oxd's code for refusing to remove a worktree that holds
// work its removal would lose.
const worktreeHoldsWork = -32004;

// quiet drops a load that failed because the connection ended; the next
// connection asks again. Any other failure surfaces as a page error.
const quiet = (error: unknown) => {
  if (!(error instanceof Disconnected)) throw error;
};

function loadSelected() {
  const id = selectedSession(currentRoute());
  if (id === undefined) return store.unload();
  const request = store.loading(id);
  call("session/get", { session_id: id }).then(
    (snapshot) => store.loaded(request, snapshot),
    (error) => {
      if (error instanceof RpcError) store.failed(request, error.message);
      else quiet(error);
    },
  );
}

export function connected(next: Rpc) {
  call = next;
  call("workspace/list", {}).then(({ workspaces }) => {
    store.setListing(workspaces);
    refreshFiles(true);
    for (const target of shownPreviews.values()) readPreview(target, true);
  }, quiet);
  call("harness/list", {}).then(store.setCatalog, quiet);
  loadSelected();
  probeSelected(true);
  readSettings();
}

function readSettings(open = false) {
  const request = store.beginSettingsRead(open);
  if (!request) return;
  call("openrouter/get", {}).then(
    ({ key_set }) => store.settleOpenRouterRead(request.openrouter, { status: "ready", key_set }),
    (error: Error) => store.settleOpenRouterRead(request.openrouter, { status: "failed", error: error.message }),
  );
  loadPairing(request.pairing, "remote/pairing");
}

async function loadPairing(request: { status: "loading" }, method: "remote/pairing" | "remote/unpair") {
  try {
    const { code } = await call(method, {});
    if (code === undefined) return store.settlePairing(request, { status: "off" });
    const url = URL.parse(code);
    if (url?.protocol !== "ox:" || !url.hostname || !url.port) throw new Error("Invalid pairing code");
    store.settlePairing(request, { status: "ready", code, address: url.host });
  } catch (error) {
    store.settlePairing(request, { status: "failed", error: (error as Error).message });
  }
}

export function openSettings() {
  readSettings(true);
}

export function unpairDevices() {
  const request = store.beginUnpair();
  if (request) loadPairing(request, "remote/unpair");
}

export function saveOpenRouter(key: string) {
  const request = store.beginOpenRouterSave(key);
  if (!request) return;
  call("openrouter/set", { key }).then(
    () => store.settleOpenRouterMutation(request),
    (error: Error) => store.settleOpenRouterMutation(request, error.message),
  );
}

export function removeOpenRouter() {
  const request = store.beginOpenRouterRemove();
  if (!request) return;
  call("openrouter/clear", {}).then(
    () => store.settleOpenRouterMutation(request),
    (error: Error) => store.settleOpenRouterMutation(request, error.message),
  );
}

// Each loading value identifies its own request. Dropping its folder, switching
// sessions or replacing the stream makes both old success and old failure inert.
const trailing = new WeakSet<object>();
function readResource<T>(
  force: boolean,
  get: (files: Files) => Reading<T> | undefined,
  put: (files: Files, reading: Reading<T>) => Files,
  fetch: (id: string) => Promise<T>,
) {
  const files = store.get().files;
  if (!files) return;
  const old = get(files);
  if (!force && old?.status === "loading") {
    trailing.add(old);
    return;
  }
  const request: Reading<T> = { status: "loading", data: old && "data" in old ? old.data : undefined };
  store.setFiles(put(files, request));
  if (store.get().link !== "connected") return;
  function settle(reading: Reading<T>) {
    const current = store.get().files;
    if (!current || get(current) !== request) return;
    store.setFiles(put(current, reading));
    if (trailing.has(request)) readResource(true, get, put, fetch);
    revealAncestor();
  }
  fetch(files.id).then(
    (data) => settle({ status: "ready", data }),
    (e: Error) => {
      if (!(e instanceof Disconnected)) settle({ status: "failed", error: e.message });
    },
  );
}

function readFolder(path: string, force: boolean) {
  readResource<FolderEntry[]>(
    force,
    (files) => files.folders.get(path),
    (files, reading) => setFolder(files, path, reading),
    async (session_id) => fileOrder((await call("session/list_folder", { session_id, path })).entries),
  );
}

function refreshFiles(force = false) {
  const files = store.get().files;
  if (!files) return;
  for (const path of files.folders.keys()) readFolder(path, force);
  readResource<Git>(
    force,
    (files) => files.git,
    (files, git) => ({ ...files, git }),
    async (session_id) => {
      try {
        return gitChanges(await call("session/list_changes", { session_id }));
      } catch (e) {
        if (e instanceof RpcError && e.message === "not a git repository") return null;
        throw e;
      }
    },
  );
}

export const readFile = (session_id: string, path: string) => call("session/read_file", { session_id, path });

function readPreview(target: PreviewTarget, force: boolean) {
  if (target.view.kind === "file") {
    const session = listedSession(store.get(), target.id);
    if (!session) return;
    if (session.archived) return store.setPreview(target.key, { status: "failed", error: "session is archived" });
  }
  const previous = store.get().previews.get(target.key);
  if (!force && previous?.status === "loading") {
    trailing.add(previous);
    return;
  }
  const request: Reading<FileContent> = {
    status: "loading",
    data: previous && "data" in previous ? previous.data : undefined,
  };
  store.setPreview(target.key, request);
  if (store.get().link !== "connected") return;
  const { id: session_id, view } = target;
  const fetch =
    view.kind === "file"
      ? readFile(session_id, view.path)
      : call("session/image", { session_id, image_id: view.image_id }).then((image) => ({ image }));
  const settle = (reading: Reading<FileContent>) => {
    if (store.get().previews.get(target.key) !== request) return;
    store.setPreview(target.key, reading);
    if (trailing.has(request) && shownPreviews.has(target.key)) readPreview(target, true);
  };
  fetch.then(
    (data) => settle({ status: "ready", data }),
    (e: Error) => {
      if (!(e instanceof Disconnected)) settle({ status: "failed", error: e.message });
    },
  );
}

let shownPreviews = new Map<string, PreviewTarget>();

// Hidden panels keep their reading, but refresh only when shown again.
export function demandPreviews(
  shown: readonly PreviewTarget[] = [],
  kept: ReadonlySet<string> = new Set(shown.map((t) => t.key)),
) {
  const previous = shownPreviews;
  shownPreviews = new Map(shown.map((t) => [t.key, t]));
  store.keepPreviews(kept);
  for (const target of shown) if (!previous.has(target.key)) readPreview(target, true);
}

export function notificationsApplied(batch: readonly Notification[]) {
  const id = selectedSession(currentRoute());
  // A later unarchive in this batch can hide the archive in the listing.
  if (id !== undefined && batch.some(({ method, params }) => method === "session/archived" && params.session_id === id))
    deselectSession();
  const files = store.get().files;
  if (files && invalidatesFiles(batch, files.id)) refreshFiles();
  for (const target of shownPreviews.values()) {
    if (
      target.view.kind === "file" &&
      (invalidatesFiles(batch, target.id) ||
        batch.some(({ method, params }) => method === "session/unarchived" && params.session_id === target.id))
    )
      readPreview(target, false);
  }
}

// A linked path is an instruction to reveal its ancestors once, not to keep
// them forced open. Follow only folders the parent listing actually contains.
let reveal: string | undefined;
function revealAncestor() {
  const files = store.get().files;
  if (!files || !reveal) return;
  let path = "";
  for (const name of reveal.split("/").slice(0, -1)) {
    const parent = files.folders.get(path);
    if (parent?.status === "loading" && !parent.data) return;
    if (!parent || parent.status === "failed" || !parent.data?.some((e) => e.folder && e.name === name)) break;
    path = joinPath(path, name);
    if (!files.folders.has(path)) return readFolder(path, true);
  }
  reveal = undefined;
}

export function demandFiles(id?: string, linkedPath?: string) {
  if (id !== undefined && !canBrowseFiles(listedSession(store.get(), id))) id = undefined;
  reveal = linkedPath;
  if (store.get().files?.id !== id) {
    store.setFiles(
      id === undefined
        ? undefined
        : { id, git: { status: "loading" }, folders: new Map([["", { status: "loading" }]]) },
    );
    refreshFiles(true);
  }
  revealAncestor();
}

export function toggleFolder(path: string) {
  const files = store.get().files;
  if (!files) return;
  reveal = undefined;
  if (files.folders.has(path)) store.setFiles(setFolder(files, path));
  else readFolder(path, true);
}

function probeSelected(force = false) {
  const state = store.get();
  const route = currentRoute();
  if (route.kind !== "draft") return store.setProbe();
  const draft = state.drafts.get(route.id);
  if (!draft) return select(undefined);
  if (state.link !== "connected") return store.setProbe();
  const { workspace_id } = draft.form;
  if (!force && state.probe?.id === route.id && state.probe.workspace_id === workspace_id) return;
  const probe = { id: route.id, workspace_id, status: "loading" } as const;
  store.setProbe(probe);
  call("workspace/get", { workspace_id }).then(
    ({ repository }) => {
      if (store.get().probe === probe) store.setProbe({ ...probe, status: "loaded", repository });
    },
    (e: Error) => {
      if (store.get().probe === probe && !(e instanceof Disconnected))
        store.setProbe({ ...probe, status: "failed", error: e.message });
    },
  );
}

export function createSession(id: string): boolean {
  const probe = store.get().probe;
  const draft = store.beginCreate(id);
  if (!draft) return false;
  const { worktree, ...form } = draft.form;
  call("session/create", {
    ...form,
    ...(worktree && probe?.status === "loaded" && probe.repository ? { worktree: true } : {}),
    ...wirePrompt(draft),
  }).then(
    ({ session_id }) => {
      const selected = currentRoute();
      if (selected.kind === "draft" && selected.id === id) select(session_id);
      store.settleCreate(id);
    },
    (error: Error) => store.settleCreate(id, error.message),
  );
  return true;
}

// failed shows the alert titled title with the call's error.
const failed = (title: string) => (error: Error) => store.showDialog({ kind: "failed", title, message: error.message });

export function stopProcess(session_id: string, process_id: string) {
  return call("session/stop_process", { session_id, process_id }).catch(failed("Can’t Stop Process"));
}

const sessionFailed = (action: Exclude<SessionAction, "rename">) =>
  failed(`Can’t ${action[0].toUpperCase() + action.slice(1)} Session`);

export function sessionAction(action: SessionAction, session: ListedSession) {
  const { session_id, label } = session;
  switch (action) {
    case "rename":
      return store.showDialog({ kind: "rename", session_id, label });
    case "delete":
      return store.showDialog({ kind: "delete", session_id, label });
    case "archive":
      return archiveSession(session_id).catch((error) => {
        if (error instanceof RpcError && error.code === worktreeHoldsWork)
          store.showDialog({ kind: "archive", session_id, label, reason: error.message });
        else sessionFailed("archive")(error);
      });
    default:
      return call(`session/${action}`, { session_id }).catch(sessionFailed(action));
  }
}

export function changeFollowUp(session_id: string, message_id: string, patch?: FollowUpPatch) {
  const { load, link } = store.get();
  if (
    link !== "connected" ||
    load?.status !== "loaded" ||
    load.id !== session_id ||
    !load.follow_ups.some((row) => row.message_id === message_id)
  )
    return Promise.reject(new Error("follow-up is no longer queued"));
  return patch
    ? call("session/edit_follow_up", { session_id, message_id, ...patch })
    : call("session/remove_follow_up", { session_id, message_id });
}

const promptMethods = {
  send: "session/send",
  queue: "session/queue_follow_up",
  stop_and_send: "session/stop_and_send",
} as const;

export function sendPrompt(id: string, kind: keyof typeof promptMethods = "send"): boolean {
  const request = store.beginComposer(id, kind);
  if (!request || !("text" in request)) return false;
  call(promptMethods[kind], { session_id: id, ...wirePrompt(request) }).then(
    () => store.settleComposer(id, request),
    (error: Error) =>
      store.settleComposer(
        id,
        request,
        kind === "stop_and_send" && error instanceof Disconnected
          ? "Connection lost. Check the transcript after reconnecting before sending again."
          : error.message,
      ),
  );
  return true;
}

export function approveSession(id: string, request_id: string, response: ApprovalResponse): boolean {
  if (!store.beginApproval(id, request_id)) return false;
  call("session/approve", { session_id: id, request_id, response }).then(
    () => store.settleApproval(id, request_id),
    (error: Error) => {
      store.settleApproval(id, request_id);
      if (frontApproval(store.get(), id)?.request_id === request_id) failed("Can’t Answer Request")(error);
    },
  );
  return true;
}

export function interruptSession(id: string): boolean {
  const request = store.beginComposer(id, "interrupt");
  if (!request) return false;
  call("session/interrupt", { session_id: id }).then(
    () => store.settleComposer(id, request),
    (error: Error) => store.settleComposer(id, request, error.message),
  );
  return true;
}

export function configureSession(id: string, selection: Selection): boolean {
  const request = store.beginConfigure(id, selection);
  if (!request) return false;
  call("session/configure", { session_id: id, ...request.patch }).then(
    () => store.settleComposer(id, request),
    (error: Error) => {
      store.settleComposer(id, request);
      if (listedSession(store.get(), id)) failed("Can’t Configure Session")(error);
    },
  );
  return true;
}

export async function listSkills() {
  return (await call("skill/list", {})).skills;
}

// renameSession sends the title as typed; oxd trims it.
export function renameSession(id: string, title: string) {
  call("session/rename", { session_id: id, title }).catch(failed("Can’t Rename Session"));
}

async function archiveSession(session_id: string, discard_changes?: true) {
  const { worktree_warning } = await call("session/archive", { session_id, discard_changes });
  if (worktree_warning)
    store.showDialog({
      kind: "failed",
      title: "Session Archived — Worktree Cleanup Incomplete",
      message: worktree_warning,
    });
}

export function archiveAnyway(id: string) {
  archiveSession(id, true).catch(sessionFailed("archive"));
}

export function deleteSession(id: string) {
  call("session/destroy", { session_id: id }).catch(sessionFailed("delete"));
}

// The workspace reaches the listing through workspace/created. Turn to the
// one section that lists a workspace with no sessions.
export function addWorkspace(path: string, draftId?: string) {
  call("workspace/create", { path }).then(({ workspace_id }) => {
    if (!draftId) return store.setSection("workspaces");
    const draft = store.get().drafts.get(draftId);
    if (draft) store.editForm(draftId, { ...draft.form, workspace_id });
  }, failed("Can’t Add Workspace"));
}

export function showRenameWorkspace(workspace: Workspace) {
  store.showDialog({
    kind: "renameWorkspace",
    workspace_id: workspace.workspace_id,
    name: workspaceName(workspace),
    folder: folderName(workspace.path),
  });
}

export function renameWorkspace(id: string, name: string) {
  call("workspace/rename", { workspace_id: id, name }).catch(failed("Can’t Rename Workspace"));
}

export function confirmRemoveWorkspace(workspace: Workspace) {
  store.showDialog({ kind: "remove", workspace_id: workspace.workspace_id, name: workspaceName(workspace) });
}

export function removeWorkspace(id: string) {
  call("workspace/remove", { workspace_id: id }).catch(failed("Can’t Remove Workspace"));
}

// marking holds the session/mark_read keys in flight, so each mark goes out
// once. A refusal or a lost connection leaves the session unread until the
// next change marks it again.
const marking = new Set<string>();

// markRead marks the selected session read through readThrough's position.
export function markRead() {
  const session_id = selectedSession(currentRoute());
  if (session_id === undefined) return;
  const through = readThrough(store.get(), session_id, attention());
  if (through === undefined) return;
  const key = `${session_id}:${through}`;
  if (marking.has(key)) return;
  marking.add(key);
  const done = () => marking.delete(key);
  call("session/mark_read", { session_id, through }).then(done, done);
}

export function listingChanged(previous: State) {
  const current = store.get();
  if (previous.drafts !== current.drafts) {
    const route = currentRoute();
    for (const draft of current.drafts.values()) {
      if (
        previous.drafts.get(draft.id)?.reading?.size &&
        temporaryDraft(draft) &&
        (route.kind !== "draft" || route.id !== draft.id)
      )
        store.discardDraft(draft.id);
    }
  }
  if (previous.drafts !== current.drafts || (previous.link !== current.link && current.link !== "connected"))
    probeSelected();
  if (previous.listing === current.listing) return;
  const id = selectedSession(currentRoute());
  if (id === undefined) return;
  const before = listedSession(previous, id);
  const after = listedSession(current, id);
  if (before && (!after || (!before.archived && after.archived))) deselectSession();
  else reconcileFileRoute();
}

function deselectSession() {
  demandPreviews();
  demandFiles();
  select(undefined);
}

// A file route needs a listed, unarchived session. Its detail can show the
// archived history or the reason the session could not be loaded.
function reconcileFileRoute(): boolean {
  const route = currentRoute();
  if (route.kind !== "session" || (route.view.kind !== "files" && route.view.kind !== "file")) return false;
  const state = store.get();
  if (!state.listing || canBrowseFiles(listedSession(state, route.id))) return false;
  select(route.id);
  return true;
}

export function routeChanged() {
  if (reconcileFileRoute()) return;
  const route = currentRoute();
  for (const draft of store.get().drafts.values()) {
    if ((route.kind !== "draft" || draft.id !== route.id) && temporaryDraft(draft)) store.discardDraft(draft.id);
  }
  probeSelected();
  if (selectedSession(route) !== store.get().load?.id) loadSelected();
  store.showRoute(route);
}
