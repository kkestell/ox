import { For, Match, Show, Switch } from "solid-js";
import type { GitChanges, Loaded } from "./files";
import { Icon } from "./Icon";
import { useOx } from "./ox";
import { Spinner } from "./Spinner";

// FileTree is the shown session's directory as an outline of folders that
// expand in place and files that open, colored by their Git status, headed by
// its branch and the lines its changes add and remove. Its rows are laid out
// as the sessions list's are. While it is on screen, the store lists it.
export function FileTree(props: { current?: string; onOpen(path: string): void }) {
  const ox = useOx();
  return (
    <div class="file-tree">
      <ChangesSummary changes={ox.files.state.changes} />
      <FolderRows path="" depth={0} current={props.current} onOpen={props.onOpen} />
    </div>
  );
}

// FolderRows are the rows of one folder's entries, a step in from its own row
// for each folder above it, with a spinner until it is listed. An open
// folder's rows follow its own.
type Selection = { current?: string; onOpen(path: string): void };

function FolderRows(props: { path: string; depth: number } & Selection) {
  const ox = useOx();
  const listing = () => ox.files.state.folders[props.path];
  const failure = () => {
    const current = listing();
    return current?.kind === "failed" ? current.message : undefined;
  };
  const entries = () => {
    const current = listing();
    return current?.kind === "value" ? current.value : undefined;
  };
  const child = (name: string) => (props.path ? `${props.path}/${name}` : name);
  return (
    <Switch>
      <Match when={listing() === undefined}>
        <p class="entry note" style={{ "--depth": props.depth }}>
          <Spinner label="Loading" />
        </p>
      </Match>
      <Match when={failure()}>
        {(message) => (
          <p class="entry note" style={{ "--depth": props.depth }}>
            {message()}
          </p>
        )}
      </Match>
      <Match when={entries()}>
        {(list) => (
          <ul>
            <For each={list()} keyed={(entry) => `${entry.folder} ${entry.name}`}>
              {(entry) => (
                <Show
                  when={entry().folder}
                  fallback={
                    <FileRow
                      current={props.current}
                      onOpen={props.onOpen}
                      path={child(entry().name)}
                      name={entry().name}
                      depth={props.depth}
                    />
                  }
                >
                  <FolderRow
                    current={props.current}
                    onOpen={props.onOpen}
                    path={child(entry().name)}
                    name={entry().name}
                    depth={props.depth}
                  />
                </Show>
              )}
            </For>
          </ul>
        )}
      </Match>
    </Switch>
  );
}

// FolderRow opens and closes a folder in place.
function FolderRow(props: { path: string; name: string; depth: number } & Selection) {
  const ox = useOx();
  const open = () => ox.files.state.expanded[props.path] === true;
  return (
    <li>
      <button
        type="button"
        class="entry"
        style={{ "--depth": props.depth }}
        data-status={
          ox.files.state.changes?.kind === "value" ? statusOf(ox.files.state.changes.value, props.path) : undefined
        }
        aria-expanded={open() ? "true" : "false"}
        onClick={() => ox.files.setExpanded(props.path, !open())}
      >
        <Icon name="folder" />
        <span class="name">{props.name}</span>
        <span class={["chevron", { open: open() }]}>
          <Icon name="chevron.right" />
        </span>
      </button>
      <Show when={open()}>
        <FolderRows path={props.path} depth={props.depth + 1} current={props.current} onOpen={props.onOpen} />
      </Show>
    </li>
  );
}

// FileRow shows a file in the detail, or pushes it on the phone. It is
// selected while it shows.
function FileRow(props: { path: string; name: string; depth: number } & Selection) {
  const ox = useOx();
  return (
    <li>
      <button
        type="button"
        class="entry"
        style={{ "--depth": props.depth }}
        data-status={
          ox.files.state.changes?.kind === "value" ? statusOf(ox.files.state.changes.value, props.path) : undefined
        }
        aria-current={props.current === props.path ? "true" : undefined}
        onClick={() => props.onOpen(props.path)}
      >
        <Icon name="doc" />
        <span class="name">{props.name}</span>
      </button>
    </li>
  );
}

const statusOf = (changes: GitChanges, path: string) => changes.statuses[path];

// ChangesSummary heads the file tree, styled as a workspace's name heading its
// sessions: the session's branch and the lines its changes add and remove, or
// why they could not be listed. It is absent until the first listing arrives.
function ChangesSummary(props: { changes?: Loaded<GitChanges> }) {
  const changes = () => (props.changes?.kind === "value" ? props.changes.value : undefined);
  const failure = () => (props.changes?.kind === "failed" ? props.changes.message : undefined);
  return (
    <Switch>
      <Match when={failure()}>
        {(message) => (
          <section class="changes" aria-label="Changes">
            <span class="failure">{message()}</span>
          </section>
        )}
      </Match>
      <Match when={changes()}>
        {(current) => (
          <section class="changes" aria-label="Changes">
            <Show when={current().branch}>{(branch) => <Branch name={branch()} />}</Show>{" "}
            <span class="added">+{current().added}</span> <span class="removed">−{current().removed}</span>
          </section>
        )}
      </Match>
    </Switch>
  );
}

// Branch is a branch's name, cut short in the middle: its halves shrink
// together, the first ending in an ellipsis and the second keeping its end.
function Branch(props: { name: string }) {
  const half = () => Math.ceil(props.name.length / 2);
  return (
    <span class="branch" title={props.name}>
      <Icon name="arrow.triangle.branch" />
      <span class="start">{props.name.slice(0, half())}</span>
      <span class="end">
        <span>{props.name.slice(half())}</span>
      </span>
    </span>
  );
}
