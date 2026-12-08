import { ChevronLeft, Folder } from "lucide-react";
import type { ReactNode } from "react";
import { IconButton } from "./Button.tsx";
import styles from "./PhoneLayout.module.css";
import { depth, fileName, type Route } from "./route.ts";

// PhoneLayout is the phone's stack: the sidebar, the session titled title and
// holding children, its files, and a file. It renders every level up to the
// route's and shows only that one, so a lower level keeps its scroll and
// state under the ones above it.
export function PhoneLayout({
  loading,
  route,
  title,
  children,
  onBack,
  onFiles,
}: {
  loading: boolean;
  route: Route;
  title: string;
  children: ReactNode;
  onBack: () => void;
  onFiles: () => void;
}) {
  const top = depth(route);
  return (
    <>
      <main hidden={top !== 0} className={styles.level}>
        <header className={styles.header} />
        <nav aria-label="Sessions" aria-busy={loading} className={styles.sessions} />
      </main>
      {top >= 1 && (
        <main hidden={top !== 1} className={styles.level}>
          <header className={styles.pushedHeader}>
            <IconButton icon={ChevronLeft} label="Back" onClick={onBack} />
            <h1 className={styles.title}>{title}</h1>
            <IconButton icon={Folder} label="Files" onClick={onFiles} />
          </header>
          <div className={styles.body}>{children}</div>
        </main>
      )}
      {top >= 2 && (
        <main hidden={top !== 2} className={styles.level}>
          <header className={styles.pushedHeader}>
            <IconButton icon={ChevronLeft} label="Back" onClick={onBack} />
            <h1 className={styles.title}>Files</h1>
          </header>
        </main>
      )}
      {route.kind === "session" && route.view.kind === "file" && (
        <main className={styles.level}>
          <header className={styles.pushedHeader}>
            <IconButton icon={ChevronLeft} label="Back" onClick={onBack} />
            <h1 className={styles.title}>{fileName(route.view.path)}</h1>
          </header>
        </main>
      )}
    </>
  );
}
