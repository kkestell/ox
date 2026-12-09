import { ChevronLeft, Folder } from "lucide-react";
import { type ReactNode, useLayoutEffect } from "react";
import { IconButton } from "./Button.tsx";
import { demandFiles } from "./calls.ts";
import { classNames } from "./classNames.ts";
import { FileHeading } from "./FileHeading.tsx";
import { FileTree } from "./FileTree.tsx";
import type { PreviewHeading } from "./files.ts";
import { open } from "./navigation.ts";
import styles from "./PhoneLayout.module.css";
import { depth, type Route } from "./route.ts";

// PhoneLayout is the phone's stack: the sidebar, the session titled title and
// holding children, its files, and a file, or an image directly above the
// session. It renders the route's parent chain and shows only the deepest
// level, so a lower level keeps its scroll and
// state under the ones above it. notice shows under each level's header, and
// failure, when present, fills the sidebar, Files, and file levels. The
// footer stays at the foot of the sidebar.
export function PhoneLayout({
  loading,
  sections,
  sessions,
  route,
  heading,
  viewer,
  title,
  notice,
  footer,
  launch,
  failure,
  children,
  onBack,
  onFiles,
}: {
  loading: boolean;
  sections: ReactNode;
  sessions: ReactNode;
  route: Route;
  heading?: PreviewHeading;
  viewer?: ReactNode;
  title: string;
  notice: ReactNode;
  footer: ReactNode;
  launch: ReactNode;
  failure?: ReactNode;
  children: ReactNode;
  onBack: () => void;
  onFiles: () => void;
}) {
  const top = depth(route);
  const files = route.kind === "session" && (route.view.kind === "files" || route.view.kind === "file");
  const wanted = !failure && files ? route.id : undefined;
  const path = route.kind === "session" && route.view.kind === "file" ? route.view.path : undefined;
  useLayoutEffect(() => demandFiles(wanted, path), [wanted, path]);
  return (
    <>
      <main hidden={top !== 0} className={styles.level}>
        <header className={styles.header}>
          {sections}
          {launch}
        </header>
        {notice}
        {failure ?? (
          <nav aria-label="Sessions" aria-busy={loading} className={styles.sessions}>
            {sessions}
          </nav>
        )}
        <footer className={styles.footer}>{footer}</footer>
      </main>
      {top >= 1 && (
        <main hidden={top !== 1} className={`${styles.level} ${styles.session}`}>
          <header className={styles.pushedHeader}>
            <IconButton variant="header" icon={ChevronLeft} label="Back" onClick={onBack} />
            <h1 className={styles.title}>{title}</h1>
            {route.kind === "session" && <IconButton variant="header" icon={Folder} label="Files" onClick={onFiles} />}
          </header>
          {notice}
          <div className={styles.body}>{children}</div>
        </main>
      )}
      {files && (
        <main hidden={top !== 2} className={styles.level}>
          <header className={classNames(styles.pushedHeader, styles.fileHeader)}>
            <IconButton variant="header" icon={ChevronLeft} label="Back" onClick={onBack} />
            <h1 className={styles.title}>Files</h1>
          </header>
          {notice}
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
          <header className={classNames(styles.pushedHeader, files && styles.fileHeader)}>
            <IconButton variant="header" icon={ChevronLeft} label="Back" onClick={onBack} />
            <FileHeading {...heading} />
          </header>
          {notice}
          {failure ?? viewer}
        </main>
      )}
    </>
  );
}
