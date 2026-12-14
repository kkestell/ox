import { File, Folder, GitBranch } from "lucide-react";
import { Fragment } from "react";
import { toggleFolder } from "./calls.ts";
import styles from "./FileTree.module.css";
import { branchHalves, joinPath } from "./files.ts";
import { Row } from "./Row.tsx";
import { useOx } from "./store.ts";

function BranchName({ name }: { name: string }) {
  const [start, end] = branchHalves(name);
  return (
    <span className={styles.branch} title={name}>
      <span className={styles.branchStart}>{start}</span>
      <span className={styles.branchEnd}>
        <span>{end}</span>
      </span>
    </span>
  );
}

// onKeep runs when a file is double-clicked, after the clicks that open it.
export function FileTree({
  id,
  selected,
  onFile,
  onKeep,
}: {
  id: string;
  selected?: string;
  onFile: (path: string) => void;
  onKeep?: (path: string) => void;
}) {
  const files = useOx((s) => (s.files?.id === id ? s.files : undefined));
  const git = files?.git;
  const summary = git && "data" in git ? git.data : undefined;
  function rows(path: string, depth: number): React.ReactNode {
    const reading = files?.folders.get(path);
    if (!reading) return null;
    if (reading.status === "failed") return <p className={styles.message}>{reading.error}</p>;
    if (!path && reading.data?.length === 0) return <p className={styles.message}>No Files</p>;
    return reading.data?.map(({ name, folder }) => {
      const child = joinPath(path, name);
      const status = summary?.statuses.get(child);
      const expanded = folder && files?.folders.has(child);
      return (
        <Fragment key={child}>
          <Row
            title={name}
            depth={depth}
            selected={!folder && child === selected}
            description={status}
            titleClassName={status && styles[status]}
            icon={folder ? <Folder /> : <File />}
            outline={folder ? (expanded ? "open" : "closed") : "leaf"}
            onClick={() => (folder ? toggleFolder(child) : onFile(child))}
            onDoubleClick={folder || !onKeep ? undefined : () => onKeep(child)}
          />
          {expanded && rows(child, depth + 1)}
        </Fragment>
      );
    });
  }
  const root = files?.folders.get("");
  return (
    <section
      aria-label="File tree"
      aria-busy={!root || (root.status === "loading" && !root.data)}
      className={styles.tree}
    >
      {summary && (
        <header className={styles.bar}>
          <div className={styles.summary}>
            {summary.branch && (
              <>
                <GitBranch aria-hidden />
                <BranchName name={summary.branch} />
              </>
            )}
            <span className={styles.added}>+{summary.added}</span>
            <span className={styles.deleted}>−{summary.removed}</span>
          </div>
        </header>
      )}
      <div className={styles.list}>
        {git?.status === "failed" && <p className={styles.message}>{git.error}</p>}
        {rows("", 0)}
      </div>
    </section>
  );
}
