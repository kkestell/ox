import { Folder, PanelLeft, X } from "lucide-react";
import { type ReactNode, useCallback, useId, useLayoutEffect, useRef, useState } from "react";
import { IconButton } from "./Button.tsx";
import { Connecting } from "./Connecting.tsx";
import { demandFiles } from "./calls.ts";
import styles from "./DesktopLayout.module.css";
import { FileHeading } from "./FileHeading.tsx";
import { FileTree } from "./FileTree.tsx";
import type { PreviewHeading } from "./files.ts";
import type { MenuItem } from "./Menu.tsx";
import { replace, select } from "./navigation.ts";
import { ProcessesControl, ProcessScreen } from "./Processes.tsx";
import { ResizeHandle } from "./ResizeHandle.tsx";
import { type Route, routeHash } from "./route.ts";
import { SessionMenu } from "./SessionMenu.tsx";
import { useColumnWidth } from "./useColumnWidth.ts";

type Inspector = "files" | "processes";

// The inspector choice and pane widths are each session's own. Files and
// Processes share one inspector, which opens on Files until the session's
// choice changes; a file preview opens beside the chat.
export function DesktopLayout({
  loading,
  sessions,
  title,
  route,
  filesAvailable,
  sessionItems,
  heading,
  viewToggle,
  viewer,
  failure,
  sidebarActions,
  connecting,
  children,
}: {
  loading: boolean;
  sessions: ReactNode;
  title: string;
  route: Route;
  filesAvailable: boolean;
  sessionItems?: readonly MenuItem[];
  heading?: PreviewHeading;
  viewToggle?: ReactNode;
  viewer?: ReactNode;
  failure?: ReactNode;
  sidebarActions: ReactNode;
  connecting: boolean;
  children: ReactNode;
}) {
  const [sidebarShown, setSidebarShown] = useState(true);
  const sidebarId = useId();
  const session = route.kind === "session" ? route : undefined;
  const path = session?.view.kind === "file" ? session.view.path : undefined;
  const linked =
    session?.view.kind === "processes"
      ? "processes"
      : session?.view.kind === "files" || session?.view.kind === "file"
        ? "files"
        : undefined;
  const link = linked && routeHash(route);
  const id = session?.id;
  const [inspectors, setInspectors] = useState<ReadonlyMap<string, Inspector | "none">>(
    () => new Map(linked && id ? [[id, linked]] : []),
  );
  const showInspector = useCallback(
    (id: string, kind: Inspector | undefined) =>
      setInspectors((choices) => {
        const choice = kind ?? "none";
        return (choices.get(id) ?? "files") === choice ? choices : new Map(choices).set(id, choice);
      }),
    [],
  );
  const chosen = id ? (inspectors.get(id) ?? "files") : undefined;
  const linkedIn = useRef(id);
  useLayoutEffect(() => {
    if (link && linked && id && linkedIn.current === id) showInspector(id, linked);
    linkedIn.current = id;
  }, [link, linked, id, showInspector]);
  const shown = chosen === "files" && filesAvailable ? "files" : chosen === "processes" ? "processes" : undefined;
  const wanted = shown === "files" && !failure ? id : undefined;
  useLayoutEffect(() => demandFiles(wanted, path), [wanted, path]);
  const detail = useRef<HTMLDivElement>(null);
  const sidebar = useColumnWidth("end", detail);
  const preview = useColumnWidth("start", detail, id);
  const inspector = useColumnWidth("start", detail, id);
  const sidebarToggle = (
    <IconButton
      icon={PanelLeft}
      label={sidebarShown ? "Hide Sidebar" : "Show Sidebar"}
      aria-controls={sidebarId}
      aria-expanded={sidebarShown}
      onClick={() => setSidebarShown((shown) => !shown)}
    />
  );
  return (
    <div className={styles.window}>
      <aside
        id={sidebarId}
        aria-label="Sidebar"
        hidden={!sidebarShown}
        ref={sidebar.ref}
        className={styles.sidebar}
        style={{ width: sidebar.width }}
      >
        <header data-app-header className={styles.sidebarHeader}>
          {sidebarShown && sidebarToggle}
          <div className={styles.sidebarActions}>{sidebarActions}</div>
        </header>
        <nav aria-label="Sessions" aria-busy={loading} className={styles.sessions}>
          {sessions}
        </nav>
      </aside>
      {sidebarShown && sidebar.handle && <ResizeHandle label="Resize Sidebar" {...sidebar.handle} />}
      <div className={styles.detail}>
        {connecting && <Connecting className={styles.connecting} />}
        <div ref={detail} className={styles.chat}>
          <header data-app-header className={styles.header}>
            {!sidebarShown && sidebarToggle}
            <h1 className={styles.title}>{title}</h1>
            {sessionItems && <SessionMenu key={id} layout="desktop" items={sessionItems} />}
            <div className={styles.inspectorToggles}>
              <ProcessesControl
                id={id}
                pressed={shown === "processes"}
                onClick={() => id && showInspector(id, shown === "processes" ? undefined : "processes")}
              />
              <IconButton
                icon={Folder}
                label="Files"
                disabled={!filesAvailable}
                aria-pressed={shown === "files"}
                onClick={() => id && showInspector(id, shown === "files" ? undefined : "files")}
              />
            </div>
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
              <header data-app-header className={styles.header}>
                <FileHeading {...heading} />
                {viewToggle}
                <IconButton icon={X} label="Close File" onClick={() => select(session?.id)} />
              </header>
              {failure ?? viewer}
            </section>
          </>
        )}
        {session && shown && (
          <>
            {inspector.handle && (
              <div className={styles.inspectorDivider}>
                <ResizeHandle label="Resize Inspector" {...inspector.handle} />
              </div>
            )}
            <aside
              aria-label={shown === "files" ? "Files" : "Processes"}
              ref={inspector.ref}
              className={styles.inspector}
              style={{ width: inspector.width }}
            >
              <header className={styles.header} />
              {shown === "processes"
                ? (failure ?? <ProcessScreen id={session.id} />)
                : !failure && (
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
