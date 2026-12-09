import { ChevronLeft, Folder, PanelLeft } from "lucide-react";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { IconButton } from "./Button.tsx";
import { demandFiles } from "./calls.ts";
import styles from "./DesktopLayout.module.css";
import { FileTree } from "./FileTree.tsx";
import { replace, select } from "./navigation.ts";
import { ResizeHandle } from "./ResizeHandle.tsx";
import { fileName, type Route } from "./route.ts";
import { useColumnWidth } from "./useColumnWidth.ts";

// The desktop inspector is a column preference, not a history level. A link
// to Files or a file opens it; switching sessions keeps the user's preference.
export function DesktopLayout({
  loading,
  sections,
  sessions,
  title,
  route,
  failure,
  launch,
  notice,
  footer,
  children,
}: {
  loading: boolean;
  sections: ReactNode;
  sessions: ReactNode;
  title: string;
  route: Route;
  failure?: ReactNode;
  launch: ReactNode;
  notice: ReactNode;
  footer: ReactNode;
  children: ReactNode;
}) {
  const [sidebarShown, setSidebarShown] = useState(true);
  const session = route.kind === "session" ? route : undefined;
  const path = session?.view.kind === "file" ? session.view.path : undefined;
  const linked = session && session.view.kind !== "detail" ? `${session.id}/files/${path ?? ""}` : undefined;
  const [filesShown, setFilesShown] = useState(!!linked);
  useLayoutEffect(() => {
    if (linked) setFilesShown(true);
  }, [linked]);
  const inspectorShown = !!session && filesShown;
  const wanted = inspectorShown && !failure ? session.id : undefined;
  useLayoutEffect(() => demandFiles(wanted, path), [wanted, path]);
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
          {path && <IconButton icon={ChevronLeft} label="Back" onClick={() => select(session?.id)} />}
          <h1 className={styles.title}>{path ? fileName(path) : title}</h1>
          {launch}
          <IconButton
            icon={Folder}
            label="Files"
            disabled={!session}
            aria-pressed={inspectorShown}
            onClick={() => setFilesShown((shown) => !shown)}
          />
        </header>
        <div className={styles.row}>
          <main ref={detail} className={styles.body}>
            <div className={styles.session} hidden={!!path}>
              {children}
            </div>
            {path && failure}
          </main>
          {inspectorShown && (
            <>
              {inspector.handle && <ResizeHandle label="Resize Inspector" {...inspector.handle} />}
              <aside
                aria-label="Files"
                ref={inspector.ref}
                className={styles.inspector}
                style={{ width: inspector.width }}
              >
                {!failure && (
                  <FileTree
                    id={session.id}
                    selected={path}
                    onFile={(path) => replace({ ...session, view: { kind: "file", path } })}
                  />
                )}
              </aside>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
