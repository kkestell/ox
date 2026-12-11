import { Folder, PanelLeft, X } from "lucide-react";
import { type ReactNode, useCallback, useLayoutEffect, useRef, useState } from "react";
import { IconButton } from "./Button.tsx";
import { Connecting } from "./Connecting.tsx";
import { demandFiles } from "./calls.ts";
import styles from "./DesktopLayout.module.css";
import { FileHeading } from "./FileHeading.tsx";
import { FileTree } from "./FileTree.tsx";
import type { PreviewHeading } from "./files.ts";
import type { MenuItem } from "./Menu.tsx";
import { replace, select } from "./navigation.ts";
import { ProcessesControl, ProcessScreen, useActiveProcesses } from "./Processes.tsx";
import { ResizeHandle } from "./ResizeHandle.tsx";
import { type Route, routeHash } from "./route.ts";
import { SessionMenu } from "./SessionMenu.tsx";
import { useColumnWidth } from "./useColumnWidth.ts";

type Inspector = "files" | "processes";

// The inspector choice and pane widths are each session's own. Files and
// Processes share one inspector; a file preview opens beside the chat.
export function DesktopLayout({
  loading,
  sections,
  sessions,
  title,
  route,
  filesAvailable,
  sessionItems,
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
  sessionItems?: readonly MenuItem[];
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
    session?.view.kind === "processes"
      ? "processes"
      : session?.view.kind === "files" || session?.view.kind === "file"
        ? "files"
        : undefined;
  const link = linked && routeHash(route);
  const id = session?.id;
  const active = useActiveProcesses(id);
  const count = active?.length ?? 0;
  const [inspectors, setInspectors] = useState<ReadonlyMap<string, Inspector>>(
    () => new Map(linked && id ? [[id, linked]] : []),
  );
  const showInspector = useCallback(
    (id: string, kind: Inspector | undefined) =>
      setInspectors((choices) => {
        if (choices.get(id) === kind) return choices;
        const next = new Map(choices);
        if (kind) next.set(id, kind);
        else next.delete(id);
        return next;
      }),
    [],
  );
  const chosen = id ? inspectors.get(id) : undefined;
  const linkedIn = useRef(id);
  useLayoutEffect(() => {
    if (id && chosen === "processes" && active?.length === 0) showInspector(id, undefined);
  }, [id, chosen, active?.length, showInspector]);
  useLayoutEffect(() => {
    if (link && linked && id && linkedIn.current === id) showInspector(id, linked);
    linkedIn.current = id;
  }, [link, linked, id, showInspector]);
  const shown =
    chosen === "files" && filesAvailable ? "files" : chosen === "processes" && count > 0 ? "processes" : undefined;
  const wanted = shown === "files" && !failure ? id : undefined;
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
            <div className={styles.inspectorToggles}>
              <ProcessesControl
                count={count}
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
              {sessionItems && <SessionMenu key={id} layout="desktop" items={sessionItems} />}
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
              <header className={styles.header}>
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
