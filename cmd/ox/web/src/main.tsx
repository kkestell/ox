import "./tokens.css";
import "./base.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { connect, Disconnected } from "./connection.ts";
import { store } from "./store.ts";

// quiet drops a call that failed because the connection ended; the next
// connection asks again. Any other failure surfaces as a page error.
const quiet = (error: unknown) => {
  if (!(error instanceof Disconnected)) throw error;
};

connect({
  onConnect(rpc) {
    rpc("workspace/list", {}).then(({ workspaces }) => store.setListing(workspaces), quiet);
    rpc("harness/list", {}).then(store.setCatalog, quiet);
  },
  onNotifications: store.apply,
});

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
