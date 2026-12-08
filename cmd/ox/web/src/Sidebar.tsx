import { createMemo, createSignal, createUniqueId, For, onSettled, Show } from "solid-js";
import type { Selection } from "./App";
import { createAttempt } from "./attempt";
import { RpcError } from "./connection";
import { ConfirmationDialog } from "./Dialogs";
import { Menu, type MenuAt, MenuButton, type MenuItem } from "./Menu";
import type { Draft } from "./NewSessionView";
import { directoryName, type Session, useOx, type Workspace } from "./ox";
import { settled, worktreeHasWork } from "./protocol";

type InputRequest = { kind: "add" } | { kind: "rename"; id: string; label: string };
type ConfirmRequest =
  | { kind: "delete"; id: string; label: string; worktree: boolean }
  | { kind: "discard"; id: string; label: string; reason: string }
  | { kind: "remove"; id: string; path: string };
type DialogRequest = InputRequest | ConfirmRequest;

// confirmations are the dialogs that ask before an action: their title, their
// description, and their button.
const confirmations = {
  delete: (r: Extract<DialogRequest, { kind: "delete" }>) => ({
    title: "Delete session?",
    description: r.worktree
      ? `This deletes "${r.label}", its history, and its worktree. The branch and its commits are not deleted.`
      : `This deletes "${r.label}" and its history.`,
    button: "Delete",
  }),
  discard: (r: Extract<DialogRequest, { kind: "discard" }>) => ({
    title: "Archive and discard changes?",
    description: `Archiving "${r.label}" removes its worktree, and ${r.reason}. The branch and its commits are kept.`,
    button: "Archive",
  }),
  remove: (r: Extract<DialogRequest, { kind: "remove" }>) => ({
    title: "Remove workspace?",
    description: `This removes "${r.path}" from Ox. The directory stays on disk.`,
    button: "Remove",
  }),
};

// Confirm asks before a delete, discard, or remove, and reports the
// confirmed action's request through onRequest.
function Confirm(props: { request: ConfirmRequest; onClose(): void; onRequest(request: Promise<unknown>): void }) {
  const ox = useOx();
  const request = props.request;
  const confirmation =
    request.kind === "delete"
      ? confirmations.delete(request)
      : request.kind === "discard"
        ? confirmations.discard(request)
        : confirmations.remove(request);
  return (
    <ConfirmationDialog
      title={confirmation.title}
      message={confirmation.description}
      button={confirmation.button}
      destructive={request.kind !== "remove"}
      onConfirm={() =>
        props.onRequest(
          request.kind === "delete"
            ? ox.destroy(request.id)
            : request.kind === "discard"
              ? ox.archive(request.id, true)
              : ox.removeWorkspace(request.id),
        )
      }
      onClose={props.onClose}
    />
  );
}

// InputDialog adds a workspace or renames a session. It waits for oxd, which
// checks the input, and shows its error. The keyed view gives each opening its
// own element and attempt.
function InputDialog(props: { request: InputRequest; onClose(): void }) {
  const ox = useOx();
  const [error, attempt] = createAttempt();
  const [busy, setBusy] = createSignal(false);
  const request = props.request;
  const field =
    request.kind === "add"
      ? {
          title: "Add workspace",
          label: "Directory",
          placeholder: "/absolute/path/to/directory",
          value: "",
          button: "Add",
        }
      : { title: "Rename session", label: "Title", placeholder: "", value: request.label, button: "Rename" };
  let dialog!: HTMLDialogElement;
  onSettled(() => dialog.showModal());

  const submit = (event: SubmitEvent & { currentTarget: HTMLFormElement }) => {
    event.preventDefault();
    if (busy()) return;
    setBusy(true);
    const value = String(new FormData(event.currentTarget).get("value"));
    const operation = request.kind === "add" ? ox.addWorkspace(value) : ox.rename(request.id, value);
    attempt(operation.then(() => dialog.close())).finally(() => setBusy(false));
  };

  return (
    <dialog ref={dialog} aria-label={field.title} onClose={props.onClose}>
      <form onSubmit={submit}>
        <input
          type="text"
          name="value"
          aria-label={field.label}
          placeholder={field.placeholder}
          value={field.value}
          size="40"
          required
          autofocus
        />
        <button type="button" class="outline" onClick={() => dialog.close()}>
          Cancel
        </button>
        <button type="submit" class="primary" disabled={busy()}>
          {field.button}
        </button>
      </form>
      <Show when={error()}>{(message) => <p role="alert">{message()}</p>}</Show>
    </dialog>
  );
}

// Row is a shown session in the sidebar's tree. depth counts its ancestors;
// rise counts the rows up to where its guide starts, its parent's for its
// first shown child, else its previous shown sibling's. children says whether
// it has shown children and whether they show.
type Row = {
  session: Session;
  depth: number;
  rise: number;
  first: boolean;
  last: boolean;
  children: "none" | "shown" | "hidden";
};

// rowsOf flattens the shown sessions depth-first in oxd's creation order:
// pinned top-level sessions and then the others, each newest first, and each
// session's children oldest first beneath it. It does not descend into a
// collapsed session. A shown session's ancestors are shown, since the sessions
// beneath an archived session are archived.
function rowsOf(shown: Session[], collapsed: Set<string>, pinned: (session: Session) => boolean): Row[] {
  const rows: Row[] = [];
  const byParent = Map.groupBy(shown, (session) => session.child?.parent_id);
  const childrenOf = (parentId: string | undefined) => byParent.get(parentId) ?? [];
  const add = (children: Session[], depth: number, parentRow: number) => {
    let above = parentRow;
    children.forEach((session, i) => {
      const index = rows.length;
      const own = childrenOf(session.id);
      const state = !own.length ? "none" : collapsed.has(session.id) ? "hidden" : "shown";
      rows.push({
        session,
        depth,
        rise: index - above,
        first: i === 0,
        last: i === children.length - 1,
        children: state,
      });
      above = index;
      if (state === "shown") add(own, depth + 1, index);
    });
  };
  const top = childrenOf(undefined).toReversed();
  add([...top.filter(pinned), ...top.filter((session) => !pinned(session))], 0, -1);
  return rows;
}

// SessionRow is a session's row, indented by its depth. An archived session
// shows an archive icon in place of its status. The row's button is named by
// its title and described by its status. The title runs to the row's edge,
// beneath the actions' fade. A session with shown children has a chevron after
// its title that hides and shows them. A click anywhere on the row but its
// other buttons opens the session, as its button does.
function SessionRow(props: {
  row: Row;
  selected: boolean;
  onSelect(): void;
  onToggle(): void;
  onMenu(at: MenuAt): void;
}) {
  const ox = useOx();
  const session = () => props.row.session;
  const archived = () => ox.archived(session());
  const id = createUniqueId();
  return (
    // biome-ignore lint/a11y/useAriaPropsSupportedByRole: WAI-ARIA 1.2 gives listitem aria-level, the session's depth in the tree.
    <li
      aria-level={props.row.depth + 1}
      class={{
        selected: props.selected,
        child: props.row.depth > 0,
        first: props.row.first,
        last: props.row.last,
        archived: archived(),
        pinned: ox.pinned(session()),
      }}
      style={{ "--depth": props.row.depth, "--rise": props.row.rise }}
      onClick={(event) => {
        if (event.target instanceof Element && !event.target.closest("button")) props.onSelect();
      }}
      onContextMenu={(event) => {
        event.preventDefault();
        props.onMenu({ point: { x: event.clientX, y: event.clientY } });
      }}
    >
      <div class="head">
        <button
          type="button"
          class="open"
          aria-current={props.selected ? "page" : undefined}
          aria-labelledby={`${id}-title`}
          aria-describedby={`${id}-status`}
          onClick={() => props.onSelect()}
        >
          <Show
            when={!archived()}
            fallback={
              <span id={`${id}-status`} class="icon archive" role="img" title="archived" aria-label="archived" />
            }
          >
            <span
              id={`${id}-status`}
              class={["status", session().state]}
              role="img"
              title={session().state}
              aria-label={session().state}
            />
          </Show>
          <span id={`${id}-title`} class="title">
            {session().label}
          </span>
        </button>
        <Show when={props.row.children !== "none"}>
          <button
            type="button"
            class="icon chevron-right"
            aria-label="Child sessions"
            title="Child sessions"
            aria-expanded={props.row.children === "shown" ? "true" : "false"}
            onClick={() => props.onToggle()}
          />
        </Show>
      </div>
      <div class="actions">
        <MenuButton label="Session actions" onMenu={props.onMenu} />
      </div>
    </li>
  );
}

// DraftRow is a workspace's new-session draft: a dotted icon and the prompt
// typed so far, or "Untitled".
function DraftRow(props: { draft: Draft; selected: boolean; onSelect(): void; onMenu(at: MenuAt): void }) {
  const id = createUniqueId();
  return (
    <li
      class={{ selected: props.selected, draft: true }}
      style={{ "--depth": 0 }}
      onClick={(event) => {
        if (event.target instanceof Element && !event.target.closest("button")) props.onSelect();
      }}
      onContextMenu={(event) => {
        event.preventDefault();
        props.onMenu({ point: { x: event.clientX, y: event.clientY } });
      }}
    >
      <div class="head">
        <button
          type="button"
          class="open"
          aria-current={props.selected ? "page" : undefined}
          aria-labelledby={`${id}-title`}
          onClick={() => props.onSelect()}
        >
          <span class="icon circle-dashed" role="img" aria-label="draft" />
          <span id={`${id}-title`} class="title">
            {props.draft.control.text().trim() || "Untitled"}
          </span>
        </button>
      </div>
      <div class="actions">
        <MenuButton label="Draft actions" onMenu={props.onMenu} />
      </div>
    </li>
  );
}

type MenuRequest = { target: { kind: "session" | "workspace" | "draft"; id: string }; at: MenuAt };

export function Sidebar(props: {
  selected?: Selection;
  drafts: Draft[];
  onDiscard(draft: Draft): void;
  onSelect(selection: Selection): void;
  width?: number;
  shown: boolean;
}) {
  const ox = useOx();
  const [request, setRequest] = createSignal<DialogRequest>();
  const [menu, setMenu] = createSignal<MenuRequest>();
  // shown holds the workspaces whose archived sessions are shown.
  const [shown, setShown] = createSignal(new Set<string>());
  // collapsed holds the sessions whose children are hidden.
  const [collapsed, setCollapsed] = createSignal(new Set<string>());
  const toggle = (id: string) =>
    setCollapsed((ids) => {
      const next = new Set(ids);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const [error, attempt] = createAttempt();
  const isSelected = (session: Session) => props.selected?.kind === "session" && props.selected.id === session.id;
  const childrenOf = (session: Session) => {
    const workspace = ox.workspaceOf(session.id);
    return workspace ? ox.sessionsOf(workspace).filter((other) => other.child?.parent_id === session.id) : [];
  };
  const descendantsOf = (session: Session): Session[] =>
    childrenOf(session).flatMap((child) => [child, ...descendantsOf(child)]);
  const visible = (workspaceId: string, session: Session) => !ox.archived(session) || shown().has(workspaceId);

  // oxd archives a family only when each member is settled.
  const archiveBlocked = (session: Session) => {
    if (!ox.ready()) return "Not connected";
    const descendants = descendantsOf(session);
    if ([session, ...descendants].every((s) => settled(s.state))) return undefined;
    return descendants.length ? "Wait until it and its child sessions are idle" : "Wait until it is idle";
  };
  // A session's items wait while it or an ancestor has a request in flight.
  const sessionItems = (session: Session): MenuItem[] => {
    const parent = session.child && ox.session(session.child.parent_id);
    const waiting = ox.busy(session.id) ? "Wait until Ox answers" : undefined;
    const archiveItem: MenuItem = ox.archived(session)
      ? {
          label: "Unarchive",
          disabledBecause:
            waiting ??
            (parent && ox.archived(parent) ? "Unarchive its parent first" : ox.ready() ? undefined : "Not connected"),
          onChoose: () => attempt(ox.unarchive(session.id)),
        }
      : {
          label: "Archive",
          disabledBecause: waiting ?? archiveBlocked(session),
          onChoose: () => archive(session),
        };
    const pinItems: MenuItem[] = session.child
      ? []
      : [
          {
            label: ox.pinned(session) ? "Unpin" : "Pin",
            disabledBecause: waiting ?? (ox.ready() ? undefined : "Not connected"),
            onChoose: () => attempt(ox.pinned(session) ? ox.unpin(session.id) : ox.pin(session.id)),
          },
        ];
    const renameItems: MenuItem[] = session.child
      ? []
      : [
          {
            label: "Rename…",
            disabledBecause: waiting ?? (ox.ready() ? undefined : "Not connected"),
            onChoose: () => setRequest({ kind: "rename", id: session.id, label: session.label }),
          },
        ];
    return [
      ...pinItems,
      ...renameItems,
      archiveItem,
      {
        label: "Delete",
        disabledBecause: waiting ?? (childrenOf(session).length ? "Delete its child sessions first" : undefined),
        onChoose: () =>
          setRequest({ kind: "delete", id: session.id, label: session.label, worktree: !!session.worktree }),
      },
    ];
  };
  // archive archives a session, and asks before archiving again with its
  // worktree's work discarded when oxd says the archive would lose it.
  const archive = (session: Session) =>
    attempt(
      ox.archive(session.id).catch((e: Error) => {
        if (!(e instanceof RpcError && e.code === worktreeHasWork)) throw e;
        setRequest({ kind: "discard", id: session.id, label: session.label, reason: e.message });
      }),
    );
  const workspaceItems = (workspace: Workspace): MenuItem[] => {
    const showing = shown().has(workspace.id);
    return [
      {
        label: showing ? "Hide archived" : "Show archived",
        onChoose: () =>
          setShown((ids) => {
            const next = new Set(ids);
            if (showing) next.delete(workspace.id);
            else next.add(workspace.id);
            return next;
          }),
      },
      {
        label: "Remove workspace",
        disabledBecause: ox.workspaceBusy(workspace.id)
          ? "Wait until Ox answers"
          : !ox.sessionsOf(workspace).length
            ? undefined
            : ox.sessionsOf(workspace).some(ox.archived)
              ? "Delete its sessions first, including archived ones"
              : "Delete its sessions first",
        onChoose: () => setRequest({ kind: "remove", id: workspace.id, path: workspace.path }),
      },
    ];
  };
  // The open menu's label and items, read from the store so they follow it
  // while open; none once its target is gone.
  const openMenu = () => {
    const current = menu();
    if (!current) return;
    const { kind, id } = current.target;
    if (kind === "draft") {
      const draft = props.drafts.find((d) => d.workspaceId === id);
      return (
        draft && {
          request: current,
          label: "Draft actions",
          items: [
            {
              label: "Discard draft",
              disabledBecause: draft.control.creating() ? "Wait until Ox answers" : undefined,
              onChoose: () => props.onDiscard(draft),
            },
          ],
        }
      );
    }
    if (kind === "session") {
      const session = ox.session(id);
      return session && { request: current, label: "Session actions", items: sessionItems(session) };
    }
    const workspace = ox.workspaces().find((w) => w.id === id);
    return workspace && { request: current, label: "Workspace actions", items: workspaceItems(workspace) };
  };
  const menuOf = (kind: "session" | "workspace" | "draft", id: string) => (at: MenuAt) =>
    setMenu({ target: { kind, id }, at });

  return (
    <nav
      aria-label="Sidebar"
      hidden={!props.shown}
      style={{ width: props.width === undefined ? undefined : `${props.width}px` }}
    >
      <div class="bar">
        <h2>Sessions</h2>
        <button
          type="button"
          class="icon folder-plus"
          aria-label="Add workspace"
          title="Add workspace"
          onClick={() => setRequest({ kind: "add" })}
        />
      </div>
      <Show when={request()} keyed>
        {(current) =>
          current.kind === "add" || current.kind === "rename" ? (
            <InputDialog request={current} onClose={() => setRequest(undefined)} />
          ) : (
            <Confirm request={current} onClose={() => setRequest(undefined)} onRequest={attempt} />
          )
        }
      </Show>
      {/* Keyed by request, so each opening gets its own popover; a stale
          close leaves a newer request open. */}
      <Show when={openMenu()?.request} keyed>
        {(current) => (
          <Show when={openMenu()}>
            {(open) => (
              <Menu
                at={current.at}
                label={open().label}
                items={open().items}
                onClose={() => setMenu((m) => (m === current ? undefined : m))}
              />
            )}
          </Show>
        )}
      </Show>
      <section class="workspaces" aria-label="Sessions">
        <Show when={error()}>{(message) => <p role="alert">{message()}</p>}</Show>
        <For each={ox.workspaces()}>
          {(workspace) => {
            const rows = createMemo(() =>
              rowsOf(
                ox.sessionsOf(workspace).filter((session) => visible(workspace.id, session)),
                collapsed(),
                ox.pinned,
              ),
            );
            const id = createUniqueId();
            return (
              <section aria-labelledby={id}>
                {/* biome-ignore lint/a11y/noStaticElementInteractions: a right-click opens the menu that Workspace actions opens from the keyboard. */}
                <header
                  title={workspace.path}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    menuOf("workspace", workspace.id)({ point: { x: event.clientX, y: event.clientY } });
                  }}
                >
                  <h2 id={id} class="name">
                    {directoryName(workspace.path)}
                  </h2>
                  <div class="actions">
                    <MenuButton label="Workspace actions" onMenu={menuOf("workspace", workspace.id)} />
                    <button
                      type="button"
                      class="icon plus"
                      aria-label="New session"
                      title="New session"
                      onClick={() => props.onSelect({ kind: "draft", workspaceId: workspace.id })}
                    />
                  </div>
                </header>
                <ul>
                  <For each={props.drafts.filter((d) => d.workspaceId === workspace.id)} keyed={(d) => d.id}>
                    {(draft) => (
                      <DraftRow
                        draft={draft()}
                        selected={props.selected?.kind === "draft" && props.selected.workspaceId === workspace.id}
                        onSelect={() => props.onSelect({ kind: "draft", workspaceId: workspace.id })}
                        onMenu={menuOf("draft", workspace.id)}
                      />
                    )}
                  </For>
                  <For each={rows()} keyed={(row) => row.session.id}>
                    {(row) => (
                      <SessionRow
                        row={row()}
                        selected={isSelected(row().session)}
                        onSelect={() => props.onSelect({ kind: "session", id: row().session.id })}
                        onToggle={() => toggle(row().session.id)}
                        onMenu={menuOf("session", row().session.id)}
                      />
                    )}
                  </For>
                </ul>
              </section>
            );
          }}
        </For>
      </section>
    </nav>
  );
}
