import "./tokens.css";
import "./base.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { attention, subscribeAttention } from "./attention.ts";
import { connected, listingChanged, markRead, routeChanged } from "./calls.ts";
import { decodeComposers, encodeComposers, messagesKey } from "./composer.ts";
import { connect } from "./connection.ts";
import { select, subscribeRoute } from "./navigation.ts";
import { browserShow, createNotices } from "./notices.ts";
import { store } from "./store.ts";

try {
  store.hydrateComposers(decodeComposers(localStorage.getItem(messagesKey)));
} catch {
  store.composerStorageFailed();
}
store.subscribe((previous) => {
  const { composers } = store.get();
  if (composers === previous.composers) return;
  try {
    localStorage.setItem(messagesKey, encodeComposers(composers));
  } catch {
    store.composerStorageFailed();
  }
});

const notices = createNotices(browserShow(select));
connect({
  onConnect: connected,
  onNotifications(batch) {
    store.apply(batch);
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
