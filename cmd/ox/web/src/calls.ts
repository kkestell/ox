import { Disconnected, type Rpc, RpcError } from "./connection.ts";
import { currentRoute, select } from "./navigation.ts";
import type { ListedSession } from "./protocol.ts";
import { selectedSession } from "./route.ts";
import type { SessionAction } from "./sidebar.ts";
import { store } from "./store.ts";

// A call before the first connection fails just like one on a closed connection.
let call: Rpc = () => Promise.reject(new Disconnected("not connected to oxd"));

// quiet drops a load that failed because the connection ended; the next
// connection asks again. Any other failure surfaces as a page error.
const quiet = (error: unknown) => {
  if (!(error instanceof Disconnected)) throw error;
};

function loadSelected() {
  const id = selectedSession(currentRoute());
  if (id === undefined) return store.unload();
  if (store.get().load?.id !== id) store.loading(id);
  call("session/get", { session_id: id }).then(
    () => store.loaded(id),
    (error) => {
      if (error instanceof RpcError) store.failed(id, error.message);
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

function failed(action: Exclude<SessionAction, "rename">, error: Error) {
  const verb = action[0].toUpperCase() + action.slice(1);
  store.showDialog({ kind: "failed", title: `Can’t ${verb} Session`, message: error.message });
}

export function sessionAction(action: Exclude<SessionAction, "rename">, session: ListedSession) {
  const { session_id, label } = session;
  if (action === "delete") return store.showDialog({ kind: "delete", session_id, label });
  call(`session/${action}`, { session_id }).catch((error) => failed(action, error));
}

export function deleteSession(id: string) {
  call("session/destroy", { session_id: id }).then(
    () => {
      if (selectedSession(currentRoute()) === id) select(undefined);
    },
    (error) => failed("delete", error),
  );
}

export function routeChanged() {
  if (selectedSession(currentRoute()) !== store.get().load?.id) loadSelected();
}
