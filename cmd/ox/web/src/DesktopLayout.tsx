import { Folder, PanelLeft } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";
import { IconButton } from "./Button.tsx";
import styles from "./DesktopLayout.module.css";
import { ResizeHandle } from "./ResizeHandle.tsx";
import { useColumnWidth } from "./useColumnWidth.ts";

// DesktopLayout is the sidebar, the detail under title holding children, and,
// while files is true and the Files toggle shows it, the inspector beside the
// detail. The toggle is disabled while files is false. The sidebar and
// inspector resize by their handles and hide. notice shows above the sidebar's
// footer.
export function DesktopLayout({
  loading,
  sections,
  sessions,
  title,
  files,
  launch,
  notice,
  footer,
  children,
}: {
  loading: boolean;
  sections: ReactNode;
  sessions: ReactNode;
  title: string;
  // files is whether a session is selected, whose files the inspector shows.
  files: boolean;
  launch: ReactNode;
  notice: ReactNode;
  footer: ReactNode;
  children: ReactNode;
}) {
  const [sidebarShown, setSidebarShown] = useState(true);
  const [filesShown, setFilesShown] = useState(false);
  const inspectorShown = files && filesShown;
  const detail = useRef<HTMLElement>(null);
  const sidebar = useColumnWidth("end", detail);
  const inspector = useColumnWidth("start", detail);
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
          {sections}
          <IconButton icon={PanelLeft} label="Hide Sidebar" onClick={() => setSidebarShown(false)} />
        </header>
        <nav aria-label="Sessions" aria-busy={loading} className={styles.sessions}>
          {sessions}
        </nav>
        {notice}
        <footer className={styles.sidebarFooter}>{footer}</footer>
      </aside>
      {sidebarShown && sidebar.handle && <ResizeHandle label="Resize Sidebar" {...sidebar.handle} />}
      <div className={styles.detail}>
        <header className={styles.detailHeader}>
          {!sidebarShown && <IconButton icon={PanelLeft} label="Show Sidebar" onClick={() => setSidebarShown(true)} />}
          <h1 className={styles.title}>{title}</h1>
          {launch}
          <IconButton
            icon={Folder}
            label="Files"
            disabled={!files}
            aria-pressed={inspectorShown}
            onClick={() => setFilesShown((shown) => !shown)}
          />
        </header>
        <div className={styles.row}>
          <main ref={detail} className={styles.body}>
            {children}
          </main>
          {inspectorShown && (
            <>
              {inspector.handle && <ResizeHandle label="Resize Inspector" {...inspector.handle} />}
              <aside
                aria-label="Files"
                ref={inspector.ref}
                className={styles.inspector}
                style={{ width: inspector.width }}
              />
            </>
          )}
        </div>
      </div>
    </div>
  );
}
