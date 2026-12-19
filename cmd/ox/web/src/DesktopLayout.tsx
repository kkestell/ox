import { Folder, PanelLeft } from "lucide-react";
import { type ReactNode, useCallback, useId, useLayoutEffect, useRef, useState } from "react";
import { IconButton } from "./Button.tsx";
import { Connecting } from "./Connecting.tsx";
import { demandFiles } from "./calls.ts";
import styles from "./DesktopLayout.module.css";
import { FileTree } from "./FileTree.tsx";
import type { MenuItem } from "./Menu.tsx";
import { replace } from "./navigation.ts";
import { ProcessesControl, ProcessScreen } from "./Processes.tsx";
import { ResizeHandle } from "./ResizeHandle.tsx";
import type { Route } from "./route.ts";
import { SessionMenu } from "./SessionMenu.tsx";
import { store } from "./store.ts";
import { TabArea } from "./TabArea.tsx";
import { focusedTab, type TabLayout, tabView } from "./tabs.ts";
import { useColumnWidth } from "./useColumnWidth.ts";

type Inspector = "files" | "processes";

// Files and Processes share one inspector. Its choice and width belong to the session.
export function DesktopLayout({
  loading,
  sessions,
  title,
  route,
  filesAvailable,
  sessionItems,
  tabs,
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
  tabs: TabLayout;
  failure?: ReactNode;
  sidebarActions: ReactNode;
  connecting: boolean;
  children: ReactNode;
}) {
  const [sidebarShown, setSidebarShown] = useState(true);
  const sidebarId = useId();
  const session = route.kind === "session" ? route : undefined;
  const focused = tabView(focusedTab(tabs));
  const path = focused.kind === "file" ? focused.path : undefined;
  const linked =
    session?.view.kind === "processes" ? "processes" : session?.view.kind === "files" ? "files" : undefined;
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
  useLayoutEffect(() => {
    if (linked && id) showInspector(id, linked);
  }, [linked, id, showInspector]);
  const shown = chosen === "files" && filesAvailable ? "files" : chosen === "processes" ? "processes" : undefined;
  const wanted = shown === "files" && !failure ? id : undefined;
  useLayoutEffect(() => demandFiles(wanted, path), [wanted, path]);
  const detail = useRef<HTMLElement>(null);
  const sidebar = useColumnWidth("end", detail);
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
        <header data-app-header className={styles.header}>
          {!sidebarShown && sidebarToggle}
          <h1 className={styles.title}>{title}</h1>
          {sessionItems && <SessionMenu key={id} layout="desktop" items={sessionItems} />}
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
        </header>
        <div className={styles.body}>
          <main ref={detail} className={styles.main}>
            {session && !failure ? (
              <TabArea key={id} id={session.id} layout={tabs}>
                {children}
              </TabArea>
            ) : (
              children
            )}
          </main>
          {session && shown && (
            <>
              {inspector.handle && <ResizeHandle label="Resize Inspector" {...inspector.handle} />}
              <aside
                aria-label={shown === "files" ? "Files" : "Processes"}
                ref={inspector.ref}
                className={styles.inspector}
                style={{ width: inspector.width }}
              >
                {shown === "processes"
                  ? (failure ?? <ProcessScreen id={session.id} />)
                  : !failure && (
                      <FileTree
                        id={session.id}
                        selected={path}
                        onFile={(path) => replace({ ...session, view: { kind: "file", path } })}
                        onKeep={(path) => store.keepTab(session.id, `file:${path}`)}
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
