import { ChevronRight, File, Folder, LoaderCircle } from "lucide-react";
import { useMemo } from "react";
import type { FolderEntry } from "../shared/oxd";
import { IconButton } from "./Button";
import { classNames } from "./classNames";
import { EmptyState } from "./EmptyState";
import { type Change, changesByPath, childOf, inOrder } from "./files";
import styles from "./FileTree.module.css";
import type { SessionId } from "./session";
import { store, usePlace, useScan, useStore } from "./store";
import { activeTab, keepTab, tabsOf } from "./tabs";
import { useAnswer } from "./useAnswer";

/** The header's button for session `id`'s files. */
export function FilesToggle({ id }: { id: SessionId }) {
  const shown = useStore((state) => state.panel === "files");
  return (
    <IconButton
      icon={Folder}
      label="Files"
      aria-pressed={shown}
      onClick={() => store.togglePanel(id, "files")}
    />
  );
}

/** The files in the directory that session `id` works in. */
export function FilesPanel({ id }: { id: SessionId }) {
  const cwd = useStore((state) => state.server?.sessions.get(id)?.cwd);
  // Keyed, so one directory's files never show as another's.
  return cwd === undefined ? null : <Tree key={cwd} session={id} root={cwd} />;
}

/** What the rows of a tree have in common. */
type Shared = {
  session: SessionId;
  /** The directory at its top. */
  root: string;
  open: ReadonlySet<string> | undefined;
  /** The file to select, if any. */
  selected: string | undefined;
  changes: ReadonlyMap<string, Change>;
};

function Tree({ session, root }: { session: SessionId; root: string }) {
  const checkout = usePlace(root)?.checkout.path;
  const scan = useScan(root);
  const changed = useAnswer(
    () => store.listChanges(root, "uncommitted"),
    checkout === undefined ? null : scan,
  );
  const changes = useMemo(
    () =>
      changesByPath(
        checkout ?? root,
        changed && "value" in changed ? changed.value : [],
      ),
    [checkout, root, changed],
  );
  const open = useStore((state) => state.openFolders.get(session));
  const selected = useStore((state) =>
    state.onePane ? undefined : activeTab(tabsOf(state, session)),
  );
  return (
    <FolderContents
      path={root}
      tree={{ session, root, open, selected, changes }}
    />
  );
}

/** What is in the folder at `path`, each folder with what is in it if open. */
function FolderContents({ path, tree }: { path: string; tree: Shared }) {
  const listed = useAnswer(() => store.listFolder(path), useScan(path));
  const entries = useMemo(
    () => (listed && "value" in listed ? inOrder(listed.value) : []),
    [listed],
  );
  const top = path === tree.root;
  if (listed === null) {
    return top ? (
      <p role="status" className={styles.loading}>
        <LoaderCircle aria-label="Loading" className="spin" />
      </p>
    ) : null;
  }
  if ("error" in listed) return <p className={styles.note}>{listed.error}</p>;
  if (top && entries.length === 0) {
    return <EmptyState icon={Folder} title="No Files" />;
  }
  return (
    <ul className={top ? styles.tree : styles.folder}>
      {entries.map((entry) => (
        <Entry
          key={entry.name}
          entry={entry}
          path={childOf(path, entry.name)}
          tree={tree}
        />
      ))}
    </ul>
  );
}

function Entry({
  entry: { name, folder },
  path,
  tree,
}: {
  entry: FolderEntry;
  path: string;
  tree: Shared;
}) {
  const { session, open, selected, changes } = tree;
  const expanded = folder && open?.has(path) === true;
  const change = changes.get(path);
  const Icon = folder ? Folder : File;
  return (
    <li>
      <button
        type="button"
        className={styles.entry}
        title={name}
        aria-expanded={folder ? expanded : undefined}
        aria-current={path === selected ? "page" : undefined}
        onClick={() =>
          folder
            ? store.toggleFolder(session, path)
            : store.openFile(session, path)
        }
        // After the clicks, which open it.
        onDoubleClick={() =>
          store.arrange(session, (tabs) => keepTab(tabs, path))
        }
      >
        {folder ? (
          <ChevronRight aria-hidden className={styles.chevron} />
        ) : (
          <span className={styles.slot} />
        )}
        {change ? (
          <Icon role="img" aria-label={change} />
        ) : (
          <Icon aria-hidden />
        )}
        <span className={classNames(styles.name, change && styles[change])}>
          {name}
        </span>
      </button>
      {expanded && <FolderContents path={path} tree={tree} />}
    </li>
  );
}
