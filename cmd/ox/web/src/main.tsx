import "./tokens.css";
import "./base.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { attention, subscribeAttention } from "./attention.ts";
import { connected, listingChanged, markRead, notificationsApplied, routeChanged } from "./calls.ts";
import { connect } from "./connection.ts";
import { currentRoute, select, subscribeRoute } from "./navigation.ts";
import { browserShow, createNotices } from "./notices.ts";
import { installPromptStorage } from "./promptStorage.ts";
import { store } from "./store.ts";
import { installTabStorage } from "./tabStorage.ts";

void installPromptStorage(store).then(start);

function start() {
  // Web Inspector shows whether the page was opened, reloaded, or restored.
  const [navigation] = performance.getEntriesByType("navigation") as PerformanceNavigationTiming[];
  console.info(`ox: page loaded at ${location.href} by ${navigation?.type ?? "unknown"}`);
  for (const type of ["pageshow", "pagehide"] as const)
    addEventListener(type, (event) => console.info(`ox: ${type}${event.persisted ? " (persisted)" : ""}`));
  installTabStorage(store);
  store.showRoute(currentRoute());
  const notices = createNotices(browserShow(select));
  connect({
    onConnect: connected,
    onNotifications(batch) {
      store.apply(batch);
      notificationsApplied(batch);
      notices.received(batch, store.get(), attention());
    },
    onLink: store.setLink,
  });
  subscribeRoute(routeChanged);
  store.subscribe(listingChanged);
  store.subscribe(() => {
    notices.changed(store.get());
    markRead();
  });
  subscribeAttention(markRead);

  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
