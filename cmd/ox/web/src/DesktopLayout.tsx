import { Folder, PanelLeft, X } from "lucide-react";
import { type ReactNode, useCallback, useLayoutEffect, useRef, useState } from "react";
import { IconButton } from "./Button.tsx";
import { Connecting } from "./Connecting.tsx";
import { demandFiles } from "./calls.ts";
import styles from "./DesktopLayout.module.css";
import { FileHeading } from "./FileHeading.tsx";
import { FileTree } from "./FileTree.tsx";
import type { PreviewHeading } from "./files.ts";
import { replace, select } from "./navigation.ts";
import { ResizeHandle } from "./ResizeHandle.tsx";
import type { Route } from "./route.ts";
import { useColumnWidth } from "./useColumnWidth.ts";

// Whether the desktop inspector shows, and the widths of the file pane and
// the inspector, are each session's own; the inspector is not a history
// level. A link to Files or a file opens the inspector for its session. A file opens in a pane between the chat and the inspector. Each pane has
// its own header, and the Files toggle stays at the window's top right.
export function DesktopLayout({
  loading,
  sections,
  sessions,
  title,
  route,
  filesAvailable,
  heading,
  viewToggle,
  viewer,
  failure,
  launch,
  connecting,
  footer,
  children,
}: {
  loading: boolean;
  sections: ReactNode;
  sessions: ReactNode;
  title: string;
  route: Route;
  filesAvailable: boolean;
  heading?: PreviewHeading;
  viewToggle?: ReactNode;
  viewer?: ReactNode;
  failure?: ReactNode;
  launch: ReactNode;
  connecting: boolean;
  footer: ReactNode;
  children: ReactNode;
}) {
  const [sidebarShown, setSidebarShown] = useState(true);
  const session = route.kind === "session" ? route : undefined;
  const path = session?.view.kind === "file" ? session.view.path : undefined;
  const linked =
    session && (session.view.kind === "file" || session.view.kind === "files")
      ? `${session.id}/files/${path ?? ""}`
      : undefined;
  const id = session?.id;
  const [filesShownIn, setFilesShownIn] = useState<ReadonlySet<string>>(() => new Set(linked && id ? [id] : []));
  const showFiles = useCallback(
    (id: string, shown: boolean) =>
      setFilesShownIn((ids) => {
        if (ids.has(id) === shown) return ids;
        const next = new Set(ids);
        if (shown) next.add(id);
        else next.delete(id);
        return next;
      }),
    [],
  );
  const linkedIn = useRef(id);
  useLayoutEffect(() => {
    if (linked && id && linkedIn.current === id) showFiles(id, true);
    linkedIn.current = id;
  }, [linked, id, showFiles]);
  const inspectorShown = !!session && filesAvailable && filesShownIn.has(session.id);
  const wanted = inspectorShown && !failure ? session.id : undefined;
  useLayoutEffect(() => demandFiles(wanted, path), [wanted, path]);
  const detail = useRef<HTMLDivElement>(null);
  const sidebar = useColumnWidth("end", detail);
  const preview = useColumnWidth("start", detail, id);
  const inspector = useColumnWidth("start", detail, id);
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
          {sections}
          {launch}
        </header>
        <nav aria-label="Sessions" aria-busy={loading} className={styles.sessions}>
          {sessions}
        </nav>
        <footer className={styles.sidebarFooter}>{footer}</footer>
      </aside>
      {sidebarShown && sidebar.handle && <ResizeHandle label="Resize Sidebar" {...sidebar.handle} />}
      <div className={styles.detail}>
        {connecting && <Connecting className={styles.connecting} />}
        <div ref={detail} className={styles.chat}>
          <header className={styles.header}>
            {!sidebarShown && (
              <IconButton icon={PanelLeft} label="Show Sidebar" onClick={() => setSidebarShown(true)} />
            )}
            <h1 className={styles.title}>{title}</h1>
            <IconButton
              className={styles.filesToggle}
              icon={Folder}
              label="Files"
              disabled={!filesAvailable}
              aria-pressed={inspectorShown}
              onClick={() => id && showFiles(id, !inspectorShown)}
            />
          </header>
          <main className={styles.body}>{children}</main>
        </div>
        {heading && (
          <>
            {preview.handle && <ResizeHandle label="Resize File" {...preview.handle} />}
            <section
              aria-label={heading.title}
              ref={preview.ref}
              className={styles.preview}
              style={{ width: preview.width }}
            >
              <header className={styles.header}>
                <FileHeading {...heading} />
                {viewToggle}
                <IconButton icon={X} label="Close File" onClick={() => select(session?.id)} />
              </header>
              {failure ?? viewer}
            </section>
          </>
        )}
        {inspectorShown && (
          <>
            {inspector.handle && (
              <div className={styles.inspectorDivider}>
                <ResizeHandle label="Resize Inspector" {...inspector.handle} />
              </div>
            )}
            <aside
              aria-label="Files"
              ref={inspector.ref}
              className={styles.inspector}
              style={{ width: inspector.width }}
            >
              <header className={styles.header} />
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
  );
}
