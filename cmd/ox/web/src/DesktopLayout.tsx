import { MessagesSquare, PanelLeft } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";
import { IconButton } from "./Button.tsx";
import styles from "./DesktopLayout.module.css";
import { EmptyState } from "./EmptyState.tsx";
import { ResizeHandle } from "./ResizeHandle.tsx";
import { useColumnWidth } from "./useColumnWidth.ts";

// DesktopLayout is the sidebar, the detail, and, when inspector is given, the
// inspector beside the detail. The sidebar and inspector resize by their
// handles and the sidebar hides.
export function DesktopLayout({ loading, inspector }: { loading: boolean; inspector?: ReactNode }) {
  const [sidebarShown, setSidebarShown] = useState(true);
  const detail = useRef<HTMLElement>(null);
  const sidebar = useColumnWidth("end", detail);
  const files = useColumnWidth("start", detail);
  return (
    <div className={styles.window}>
      <aside
        aria-label="Sidebar"
        hidden={!sidebarShown}
        ref={sidebar.ref}
        className={styles.sidebar}
        style={{ width: sidebar.width }}
      >
        <header className={styles.sidebarHeader}>
          <IconButton icon={PanelLeft} label="Hide Sidebar" onClick={() => setSidebarShown(false)} />
        </header>
        <nav aria-label="Sessions" aria-busy={loading} className={styles.sessions} />
      </aside>
      {sidebarShown && sidebar.handle && <ResizeHandle label="Resize Sidebar" {...sidebar.handle} />}
      <div className={styles.detail}>
        <header className={styles.detailHeader}>
          {!sidebarShown && <IconButton icon={PanelLeft} label="Show Sidebar" onClick={() => setSidebarShown(true)} />}
          <h1 className={styles.title}>Ox</h1>
        </header>
        <div className={styles.row}>
          <main ref={detail} className={styles.body}>
            <EmptyState icon={MessagesSquare} title="No Session Selected" />
          </main>
          {inspector && (
            <>
              {files.handle && <ResizeHandle label="Resize Inspector" {...files.handle} />}
              <aside aria-label="Files" ref={files.ref} className={styles.inspector} style={{ width: files.width }}>
                {inspector}
              </aside>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
