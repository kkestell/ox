import { createMemo, For, Match, Show, Switch, untrack } from "solid-js";
import { deletedEntries, statuses, treeEntries } from "./diff";
import { useOx } from "./ox";
import { createPoll, type Polled } from "./poll";
import type { FolderEntry } from "./protocol";
import type { Folders } from "./sessionControl";

// createListing polls the files in a session's directory that differ from
// where its branch left the workspace's branch, read when it appears and on
// each tick of the page's clock. It gives their branch and total counts, the
// status of each changed file and of each folder above one, and the deleted
// entries of each folder.
export function createListing(sessionId: string) {
  const ox = useOx();
  const listing = createPoll(() => ox.listChanges(sessionId));
  const changes = () => {
    const current = listing();
    return current?.kind === "value" ? current.value : undefined;
  };
  const total = createMemo(() => {
    let added = 0;
    let removed = 0;
    for (const file of changes()?.files ?? []) {
      added += file.added;
      removed += file.removed;
    }
    return { added, removed };
  });
  const byPath = createMemo(() => statuses(changes()?.files ?? []));
  const deleted = createMemo(() => deletedEntries(changes()?.files ?? []));
  return {
    changes,
    total,
    fileStatus: (path: string) => byPath().files.get(path),
    folderStatus: (path: string) => byPath().folders.get(path),
    deletedIn: (folder: string) => deleted().get(folder) ?? [],
  };
}

export type Listing = ReturnType<typeof createListing>;

export function Counts(props: { added: number; removed: number }) {
  return (
    <span class="counts">
      <span class="added">+{props.added}</span> <span class="removed">−{props.removed}</span>
    </span>
  );
}

type Tree = {
  sessionId: string;
  folders: Folders;
  listing: Listing;
  current: () => string | undefined;
  onOpen(path: string): void;
};

// FileTree shows a session's directory under a header with its branch and the
// lines its changes add and remove. Each changed file and folder is colored by
// its status, and each folder also lists the deleted files and folders the
// changes record in it. It marks current, the
// file the pane shows. Each expanded folder on disk lists itself when it
// appears and on each tick of the page's clock, so the page asks only for the
// folders it shows.
export function FileTree(props: {
  sessionId: string;
  folders: Folders;
  listing: Listing;
  current?: string;
  onOpen(path: string): void;
}) {
  // The tree is keyed by its session, so its session and listing never change.
  const tree: Tree = {
    sessionId: untrack(() => props.sessionId),
    folders: untrack(() => props.folders),
    listing: untrack(() => props.listing),
    current: () => props.current,
    onOpen: (path) => props.onOpen(path),
  };
  return (
    <div class="tree">
      <Show when={tree.listing.changes()}>
        {(current) => (
          <section class="row summary" aria-label="Changes">
            <Show when={current().branch}>
              {(branch) => (
                <>
                  <span class="icon git-branch" />
                  <span class="head">{branch()}</span>
                </>
              )}
            </Show>
            <Counts added={tree.listing.total().added} removed={tree.listing.total().removed} />
          </section>
        )}
      </Show>
      <div class="entries">
        <Folder tree={tree} path="" depth={0} />
      </div>
    </div>
  );
}

// Folder lists the entries of an expanded folder on disk.
function Folder(props: { tree: Tree; path: string; depth: number }) {
  const ox = useOx();
  const disk = createPoll(() => ox.listFolder(props.tree.sessionId, props.path));
  return <Entries tree={props.tree} path={props.path} depth={props.depth} disk={disk} />;
}

// Entries lists a folder's entries: its disk listing, once disk has one,
// merged with the deleted entries the changes record in it. A deleted folder
// has no disk listing, so it lists its deleted entries alone.
function Entries(props: {
  tree: Tree;
  path: string;
  depth: number;
  disk?: () => Polled<{ entries: FolderEntry[] }> | undefined;
}) {
  const error = () => {
    const current = props.disk?.();
    return current?.kind === "error" ? current.message : undefined;
  };
  const entries = createMemo(() => {
    const deleted = props.tree.listing.deletedIn(props.path);
    if (!props.disk) return treeEntries([], deleted);
    const current = props.disk();
    return current?.kind === "value" ? treeEntries(current.value.entries, deleted) : undefined;
  });
  const join = (name: string) => (props.path ? `${props.path}/${name}` : name);
  return (
    <Switch>
      <Match when={error()}>{(message) => <Note depth={props.depth} text={message()} />}</Match>
      <Match when={entries()?.length === 0}>
        <Note depth={props.depth} text="Empty" />
      </Match>
      <Match when={entries()}>
        {(list) => (
          <ul>
            <For each={list()} keyed={(entry) => entry.name}>
              {(entry) => (
                <Switch>
                  <Match when={entry().folder}>
                    <FolderRow
                      tree={props.tree}
                      path={join(entry().name)}
                      name={entry().name}
                      depth={props.depth}
                      onDisk={entry().onDisk}
                    />
                  </Match>
                  <Match when={entry().onDisk}>
                    <FileRow tree={props.tree} path={join(entry().name)} name={entry().name} depth={props.depth} />
                  </Match>
                  <Match when={true}>
                    <DeletedRow tree={props.tree} path={join(entry().name)} name={entry().name} depth={props.depth} />
                  </Match>
                </Switch>
              )}
            </For>
          </ul>
        )}
      </Match>
    </Switch>
  );
}

// FolderRow expands and collapses a folder. A folder on disk lists itself;
// a deleted one lists the deleted entries beneath it.
function FolderRow(props: { tree: Tree; path: string; name: string; depth: number; onDisk: boolean }) {
  const open = () => props.tree.folders.isExpanded(props.path);
  return (
    <li>
      <button
        type="button"
        class="row"
        style={{ "--depth": props.depth }}
        title={props.path}
        data-status={props.tree.listing.folderStatus(props.path) ?? props.tree.listing.fileStatus(props.path)}
        aria-expanded={open() ? "true" : "false"}
        onClick={() => props.tree.folders.setExpanded(props.path, !open())}
      >
        <span class={["icon", "chevron-right", { open: open() }]} />
        <span class={["icon", open() ? "folder-open" : "folder"]} />
        <span class="name">{props.name}</span>
      </button>
      <Show when={open()}>
        <Show when={props.onDisk} fallback={<Entries tree={props.tree} path={props.path} depth={props.depth + 1} />}>
          <Folder tree={props.tree} path={props.path} depth={props.depth + 1} />
        </Show>
      </Show>
    </li>
  );
}

// FileRow opens a file on disk.
function FileRow(props: { tree: Tree; path: string; name: string; depth: number }) {
  const open = () => props.tree.current() === props.path;
  return (
    <li>
      <button
        type="button"
        class="row file-row"
        style={{ "--depth": props.depth }}
        title={props.path}
        data-status={props.tree.listing.fileStatus(props.path)}
        aria-current={open() ? "true" : undefined}
        onClick={() => props.tree.onOpen(props.path)}
      >
        <span class="icon file" />
        <span class="name">{props.name}</span>
      </button>
    </li>
  );
}

// DeletedRow shows a deleted file.
function DeletedRow(props: { tree: Tree; path: string; name: string; depth: number }) {
  return (
    <li>
      <p class="row file-row" style={{ "--depth": props.depth }} title={props.path} data-status="deleted">
        <span class="icon file" />
        <span class="name">{props.name}</span>
      </p>
    </li>
  );
}

function Note(props: { depth: number; text: string }) {
  return (
    <p class="row note" style={{ "--depth": props.depth }}>
      {props.text}
    </p>
  );
}
