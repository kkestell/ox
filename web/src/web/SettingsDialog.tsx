import { X } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { HeaderButtons, IconButton } from "./Button";
import { DevicesPage } from "./DevicesPage";
import { ChildSessionsPage, ModelsPage } from "./ModelsPage";
import { Row } from "./Row";
import { SearchPage } from "./SearchPage";
import { ServersPage } from "./ServersPage";
import type { Agent } from "./session";
import type { Settings } from "./settings";
import styles from "./SettingsDialog.module.css";
import { store } from "./store";

const pages = [
  { title: "Models", Page: ModelsPage },
  { title: "Child Sessions", Page: ChildSessionsPage },
  { title: "Web Search", Page: SearchPage },
  { title: "MCP Servers", Page: ServersPage },
  { title: "Devices", Page: DevicesPage },
] as const;

/** The settings, over the page: a title bar, then a list of pages and the one chosen. */
export function SettingsDialog({
  settings,
  agents,
}: {
  settings: Settings;
  agents: readonly Agent[];
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [{ title, Page }, setPage] = useState<(typeof pages)[number]>(pages[0]);
  useLayoutEffect(() => {
    ref.current?.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label="Settings"
      className={styles.modal}
      onClose={() => store.closeSettings()}
    >
      <header className={styles.header}>
        <h2>Settings</h2>
        <HeaderButtons>
          <IconButton
            icon={X}
            label="Close"
            onClick={() => ref.current?.close()}
          />
        </HeaderButtons>
      </header>
      <nav aria-label="Settings Pages" className={styles.pages}>
        {pages.map((page) => (
          <Row
            key={page.title}
            title={page.title}
            selected={page.title === title}
            onClick={() => setPage(page)}
          />
        ))}
      </nav>
      <section aria-label={title} className={styles.page}>
        <Page settings={settings} agents={agents} />
      </section>
    </dialog>
  );
}
