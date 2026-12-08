import "./tokens.css";
import "./base.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { connect, Disconnected, type Rpc, RpcError } from "./connection.ts";
import { currentRoute, subscribeRoute } from "./navigation.ts";
import { selectedSession } from "./route.ts";
import { store } from "./store.ts";

// quiet drops a call that failed because the connection ended; the next
// connection asks again. Any other failure surfaces as a page error.
const quiet = (error: unknown) => {
  if (!(error instanceof Disconnected)) throw error;
};

// rpc sends on the latest connection, absent until the first.
let rpc: Rpc | undefined;

// loadSelected asks oxd for the selected session. A session already loading
// or loaded keeps what shows until the reply, as on a reconnect.
function loadSelected() {
  const id = selectedSession(currentRoute());
  if (id === undefined) return store.unload();
  if (store.get().load?.id !== id) store.loading(id);
  rpc?.("session/get", { session_id: id }).then(
    () => store.loaded(id),
    (error) => {
      if (error instanceof RpcError) store.failed(id, error.message);
      else quiet(error);
    },
  );
}

connect({
  onConnect(next) {
    rpc = next;
    rpc("workspace/list", {}).then(({ workspaces }) => store.setListing(workspaces), quiet);
    rpc("harness/list", {}).then(store.setCatalog, quiet);
    loadSelected();
  },
  onNotifications: store.apply,
  onLink: store.setLink,
});

subscribeRoute(() => {
  if (selectedSession(currentRoute()) !== store.get().load?.id) loadSelected();
});

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
