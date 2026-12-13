import { Folder } from "lucide-react";
import { type ReactNode, useLayoutEffect } from "react";
import { BackButton, IconButton } from "./Button.tsx";
import { Connecting } from "./Connecting.tsx";
import { demandFiles } from "./calls.ts";
import { classNames } from "./classNames.ts";
import { FileHeading } from "./FileHeading.tsx";
import { FileTree } from "./FileTree.tsx";
import type { PreviewHeading } from "./files.ts";
import type { MenuItem } from "./Menu.tsx";
import { open } from "./navigation.ts";
import styles from "./PhoneLayout.module.css";
import { ProcessesControl, ProcessScreen } from "./Processes.tsx";
import { depth, type Route } from "./route.ts";
import { SessionMenu } from "./SessionMenu.tsx";

// PhoneLayout is the phone's stack: the sidebar, the session titled title and
// holding children, its files, and a file, or an image or processes directly
// above the session. It renders the route's parent chain and shows only the deepest
// level, so a lower level keeps its scroll and
// state under the ones above it. failure, when present, fills the sidebar,
// Files, and file levels, and Connecting floats under the header while the link
// is down. The sidebar's actions end its header.
export function PhoneLayout({
  loading,
  sessions,
  route,
  filesAvailable,
  sessionItems,
  heading,
  viewToggle,
  viewer,
  title,
  connecting,
  sidebarActions,
  failure,
  children,
  onBack,
  onFiles,
}: {
  loading: boolean;
  sessions: ReactNode;
  route: Route;
  filesAvailable: boolean;
  sessionItems?: readonly MenuItem[];
  heading?: PreviewHeading;
  viewToggle?: ReactNode;
  viewer?: ReactNode;
  title: string;
  connecting: boolean;
  sidebarActions: ReactNode;
  failure?: ReactNode;
  children: ReactNode;
  onBack: () => void;
  onFiles: () => void;
}) {
  const top = depth(route);
  const files = route.kind === "session" && (route.view.kind === "files" || route.view.kind === "file");
  const wanted = !failure && files && filesAvailable ? route.id : undefined;
  const path = route.kind === "session" && route.view.kind === "file" ? route.view.path : undefined;
  useLayoutEffect(() => demandFiles(wanted, path), [wanted, path]);
  return (
    <>
      <main hidden={top !== 0} className={styles.level}>
        <header data-app-header className={styles.header}>
          {sidebarActions}
        </header>
        {failure ?? (
          <nav aria-label="Sessions" aria-busy={loading} className={styles.sessions}>
            {sessions}
          </nav>
        )}
      </main>
      {top >= 1 && (
        <main hidden={top !== 1} className={styles.level}>
          <header data-app-header className={styles.pushedHeader}>
            <BackButton onClick={onBack} />
            <h1 className={styles.title}>{title}</h1>
            {top === 1 && route.kind === "session" && sessionItems && (
              <>
                <SessionMenu key={route.id} layout="phone" items={sessionItems} />
                <ProcessesControl id={route.id} onClick={() => open({ ...route, view: { kind: "processes" } })} />
                <IconButton icon={Folder} label="Files" disabled={!filesAvailable} onClick={onFiles} />
              </>
            )}
          </header>
          <div className={styles.body}>{children}</div>
        </main>
      )}
      {route.kind === "session" && route.view.kind === "processes" && (
        <main className={styles.level}>
          <header data-app-header className={styles.pushedHeader}>
            <BackButton onClick={onBack} />
            <h1 className={styles.title}>Processes</h1>
          </header>
          {failure ?? <ProcessScreen id={route.id} />}
        </main>
      )}
      {files && (
        <main hidden={top !== 2} className={styles.level}>
          <header data-app-header className={classNames(styles.pushedHeader, styles.fileHeader)}>
            <BackButton onClick={onBack} />
            <h1 className={styles.title}>Files</h1>
          </header>
          {failure ??
            (wanted && (
              <FileTree
                id={wanted}
                selected={path}
                onFile={(path) => open({ kind: "session", id: wanted, view: { kind: "file", path } })}
              />
            ))}
        </main>
      )}
      {heading && (
        <main className={styles.level}>
          <header data-app-header className={classNames(styles.pushedHeader, files && styles.fileHeader)}>
            <BackButton onClick={onBack} />
            {files && <FileHeading {...heading} />}
            {viewToggle}
          </header>
          {failure ?? viewer}
        </main>
      )}
      {connecting && <Connecting className={styles.connecting} />}
    </>
  );
}
