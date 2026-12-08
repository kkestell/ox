import "./tokens.css";
import "./base.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { connected, routeChanged } from "./calls.ts";
import { connect } from "./connection.ts";
import { subscribeRoute } from "./navigation.ts";
import { store } from "./store.ts";

connect({ onConnect: connected, onNotifications: store.apply, onLink: store.setLink });
subscribeRoute(routeChanged);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
