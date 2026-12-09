import { attention } from "./attention.ts";
import { Disconnected, type Rpc, RpcError } from "./connection.ts";
import { currentRoute, select } from "./navigation.ts";
import type { ListedSession, Workspace } from "./protocol.ts";
import { selectedSession } from "./route.ts";
import { type SessionAction, workspaceName } from "./sidebar.ts";
import { listedSession, readThrough, type State, store } from "./store.ts";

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
  call("workspace/list", {}).then(({ workspaces }) => store.setListing(workspaces), quiet);
  call("harness/list", {}).then(store.setCatalog, quiet);
  loadSelected();
}

// failed shows the alert titled title with the call's error.
const failed = (title: string) => (error: Error) => store.showDialog({ kind: "failed", title, message: error.message });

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
      return call("session/archive", { session_id }).catch((error) => {
        if (error instanceof RpcError && error.code === worktreeHoldsWork)
          store.showDialog({ kind: "archive", session_id, label, reason: error.message });
        else sessionFailed("archive")(error);
      });
    default:
      return call(`session/${action}`, { session_id }).catch(sessionFailed(action));
  }
}

export function sendPrompt(id: string): boolean {
  const request = store.beginComposer(id, "send");
  if (request?.kind !== "send") return false;
  call("session/send", { session_id: id, text: request.text }).then(
    () => store.settleComposer(id, request),
    (error: Error) => store.settleComposer(id, request, error.message),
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

// renameSession sends the title as typed; oxd trims it.
export function renameSession(id: string, title: string) {
  call("session/rename", { session_id: id, title }).catch(failed("Can’t Rename Session"));
}

export function archiveAnyway(id: string) {
  call("session/archive", { session_id: id, discard_changes: true }).catch(sessionFailed("archive"));
}

export function deleteSession(id: string) {
  call("session/destroy", { session_id: id }).catch(sessionFailed("delete"));
}

// The workspace reaches the listing through workspace/created. Turn to the
// one section that lists a workspace with no sessions.
export function addWorkspace(path: string) {
  call("workspace/create", { path }).then(() => store.setSection("workspaces"), failed("Can’t Add Workspace"));
}

export function confirmRemoveWorkspace(workspace: Workspace) {
  store.showDialog({ kind: "remove", workspace_id: workspace.workspace_id, name: workspaceName(workspace.path) });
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
  if (previous.listing === current.listing) return;
  const id = selectedSession(currentRoute());
  if (id !== undefined && listedSession(previous, id) && !listedSession(current, id)) select(undefined);
}

export function routeChanged() {
  if (selectedSession(currentRoute()) !== store.get().load?.id) loadSelected();
}
