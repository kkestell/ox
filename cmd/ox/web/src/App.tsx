import { createEffect, createSignal, For, Match, onSettled, Show, Switch } from "solid-js";
import { Disconnected } from "./connection";
import { draftsKey, offered, parseDrafts } from "./drafts";
import { createDraft, type Draft, NewSessionView } from "./NewSessionView";
import { OxProvider, useOx } from "./ox";
import { ActivityBar, createPanels, Sash, SessionsOpener } from "./Panels";
import type { FileRoot } from "./protocol";
import { SessionView } from "./SessionView";
import { Sidebar } from "./Sidebar";
import type { SessionControl } from "./sessionControl";
import type { Chat } from "./TabArea";
import { activate, columns } from "./tabs";
import { Workspace } from "./Workspace";

// LostConnection blocks the page once the relay has refused the stream, since
// only a reload restores it. It stays open until the reload.
function LostConnection(props: { message: string }) {
  let dialog!: HTMLDialogElement;
  onSettled(() => dialog.showModal());
  return (
    <dialog
      ref={dialog}
      class="lost-connection"
      role="alertdialog"
      aria-label="Lost connection"
      closedby="none"
      onCancel={(event) => event.preventDefault()}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          location.reload();
        }}
      >
        <p class="description">{props.message}</p>
        <button type="submit" class="primary">
          Reload
        </button>
      </form>
    </dialog>
  );
}

export type Selection = { kind: "session"; id: string } | { kind: "draft"; workspaceId: string };

// sameSelection is whether a and b select the same session or draft.
const sameSelection = (a: Selection | undefined, b: Selection | undefined) =>
  a?.kind === "session" && b?.kind === "session"
    ? a.id === b.id
    : a?.kind === "draft" && b?.kind === "draft"
      ? a.workspaceId === b.workspaceId
      : a === b;

// The URL's hash holds the selected session, so a reload or a hash change
// selects it.
function selectionFromHash(): Selection | undefined {
  let id: string;
  try {
    id = decodeURIComponent(location.hash.slice(1));
  } catch {
    return undefined;
  }
  return id ? { kind: "session", id } : undefined;
}

export default function App() {
  return (
    <OxProvider>
      <Layout />
    </OxProvider>
  );
}

function Layout() {
  const ox = useOx();
  const lost = () => {
    const error = ox.error();
    return error instanceof Disconnected && error.closed ? error : undefined;
  };
  // Selecting the selected session or draft again changes nothing, so the
  // views keyed by the selection stay mounted.
  const [selected, setSelected] = createSignal<Selection | undefined>(selectionFromHash(), { equals: sameSelection });
  const [drafts, setDrafts] = createSignal<Draft[]>(
    parseDrafts(localStorage.getItem(draftsKey)).map((saved) => createDraft(saved.workspace_id, ox, saved)),
  );
  const select = (selection: Selection) => {
    if (selection.kind === "draft" && !drafts().some((d) => d.workspaceId === selection.workspaceId)) {
      const draft = createDraft(selection.workspaceId, ox);
      setDrafts((all) => [...all, draft]);
    }
    setSelected(selection);
    const hash = selection.kind === "session" ? `#${encodeURIComponent(selection.id)}` : "";
    history.replaceState(null, "", location.pathname + location.search + hash);
  };
  onSettled(() => {
    const follow = () => setSelected(selectionFromHash());
    addEventListener("hashchange", follow);
    return () => removeEventListener("hashchange", follow);
  });
  const session = () => {
    const s = selected();
    if (s?.kind !== "session") return;
    return ox.session(s.id);
  };
  createEffect(
    () => session()?.id,
    (id) => ox.show(id),
  );
  // loadFailure is the selected session's last failed request for its
  // snapshot.
  const loadFailure = () => {
    const load = session()?.load;
    return load?.kind === "loading" ? load.failure : undefined;
  };
  // A removed workspace's draft is hidden until the effect below drops it.
  const liveDrafts = () => drafts().filter((d) => ox.workspaces().some((w) => w.id === d.workspaceId));
  // Before the first workspace list arrives the store is empty, so a restored
  // draft is not yet known to be removed.
  createEffect(
    () => (ox.ready() ? drafts().filter((d) => !ox.listsWorkspace(d.workspaceId)) : ([] as Draft[])),
    (removed) => {
      if (removed.length === 0) return;
      setDrafts((all) => all.filter((d) => !removed.includes(d)));
      for (const d of removed) ox.release(d.id);
    },
  );
  // A restored draft's settings follow the defaults when the catalog no longer
  // offers them.
  createEffect(
    () =>
      ox.ready()
        ? drafts().filter((d) => {
            const choice = d.chosen();
            return choice && !offered(choice, ox.state.harnesses, ox.state.permission_modes);
          })
        : ([] as Draft[]),
    (stale) => {
      for (const d of stale) d.setChoice(undefined);
    },
  );
  // Storage mirrors the drafts that have text.
  createEffect(
    () => JSON.stringify(drafts().flatMap((d) => d.saved() ?? [])),
    (json) => {
      try {
        localStorage.setItem(draftsKey, json);
      } catch {}
    },
  );
  const draft = () => {
    const s = selected();
    return s?.kind === "draft" ? liveDrafts().find((d) => d.workspaceId === s.workspaceId) : undefined;
  };

  // The tab area and the panel at the right show the selected session's
  // directory, or a draft's workspace, with that session's or draft's tabs and
  // expanded folders.
  const files = (): { root: FileRoot; control: SessionControl } | undefined => {
    const current = session();
    if (current) return { root: { session_id: current.id }, control: ox.control(current.id) };
    const d = draft();
    const workspace = d && ox.workspaces().find((w) => w.id === d.workspaceId);
    return workspace && { root: { workspace_id: workspace.id }, control: d.control };
  };

  // With no session named, the transcript is empty, so a narrow page opens
  // with the session list.
  const panels = createPanels(selectionFromHash() ? undefined : "sessions");
  // Whether the file view wraps long lines, for every file until reload.
  const [wrap, setWrap] = createSignal(false);
  // Panel widths apply only to the wide layout's side-by-side panels.
  const width = (pixels: number) => (panels.narrow() ? undefined : pixels);
  // The chat tab: the selected session's transcript and composer, or the
  // draft's.
  const chat: Chat = {
    label: () => session()?.label ?? (draft() ? "New session" : ""),
    title: () => session()?.directory ?? ox.workspaces().find((w) => w.id === draft()?.workspaceId)?.path,
    attention: () => files()?.control.attention(),
    view: (listing) => (
      // Keyed, so each session and draft gets its own view and view state.
      <Switch>
        <Match when={session()} keyed>
          {(session) => (
            <Show
              when={session.load.snapshot}
              fallback={
                <p role="status" class="loading">
                  Loading session…
                </p>
              }
            >
              {(snapshot) => <SessionView session={session} snapshot={snapshot()} />}
            </Show>
          )}
        </Match>
        <Match when={draft()} keyed>
          {(current) => <NewSessionView draft={current} listing={listing} onCreated={() => finish(current)} />}
        </Match>
      </Switch>
    ),
  };
  // How many groups the selection's layout puts side by side.
  const columnsOf = () => {
    const current = files();
    return current ? columns(current.control.tabs.layout().root) : 1;
  };
  // The panel and its toggle exist only where Workspace renders them.
  const hasPanel = () => files() !== undefined;
  // With nothing selected, one bare strip carries the narrow layout's
  // button that opens the left panel.
  const BareStrip = () => (
    <section class="group">
      <div class="strip bare">
        <Show when={panels.narrow()}>
          <SessionsOpener panels={panels} />
        </Show>
      </div>
    </section>
  );

  const discard = (discarded: Draft) => {
    setDrafts((all) => all.filter((d) => d !== discarded));
    ox.release(discarded.id);
    if (draft() === discarded) {
      setSelected(undefined);
      history.replaceState(null, "", location.pathname + location.search);
    }
  };

  const finish = (created: Draft) => {
    if (draft() === created) select({ kind: "session", id: created.id });
    setDrafts((all) => all.filter((d) => d !== created));
  };

  // A creation is unconfirmed when its reply is lost, or when a retry finds
  // the session already created. Once the session is live, reattach a shown
  // draft without sending.
  createEffect(
    () => liveDrafts().find((d) => d.control.recoverable() && (d === draft() || session()?.id === d.id)),
    (recovered) => {
      if (recovered) {
        recovered.control.recover();
        finish(recovered);
      }
    },
  );

  return (
    <div class={["layout", { narrow: panels.narrow() }]}>
      <div class={["left-panel", { closed: panels.view() === undefined }]}>
        <ActivityBar panels={panels} />
        <Sidebar
          selected={selected()}
          drafts={liveDrafts().filter((d) => d.control.sendable() || d === draft())}
          onDiscard={discard}
          onSelect={(selection) => {
            select(selection);
            panels.dismiss();
          }}
          width={width(panels.leftWidth())}
          view={panels.view()}
        />
        <Show when={panels.view()}>
          <Sash label="Resize sessions" drag={(before) => (dx) => panels.setLeftWidth(before + dx)} />
        </Show>
      </div>
      <Show when={panels.narrow() && (panels.view() || (panels.right() && hasPanel()))}>
        {/* biome-ignore lint/a11y/noStaticElementInteractions: a tap outside the drawer closes it; the header's buttons close it from the keyboard. */}
        <div class="scrim" onClick={() => panels.dismiss()} />
      </Show>
      <div
        class="center"
        style={{ "--tree": `${panels.rightWidth()}px`, "--columns": panels.narrow() ? 1 : columnsOf() }}
      >
        <Show when={lost()}>{(error) => <LostConnection message={error().message} />}</Show>
        <div class="toasts">
          <Show when={!lost() && ox.error()}>
            {(error) => (
              // A dropped stream that is reconnecting is routine, such as after the
              // phone wakes the page, so it shows as a status rather than an error.
              <Show when={error() instanceof Disconnected} fallback={<p role="alert">{error().message}</p>}>
                <p role="status">Reconnecting…</p>
              </Show>
            )}
          </Show>
          <Show when={loadFailure()}>{(failure) => <p role="alert">{failure()}</p>}</Show>
          <For each={liveDrafts().filter((d) => d.control.error() && d !== draft())}>
            {(failed) => (
              <p role="alert">
                {failed.control.error()}{" "}
                <button
                  type="button"
                  class="outline"
                  onClick={() => {
                    select({ kind: "draft", workspaceId: failed.workspaceId });
                    failed.control.tabs.edit((l) => activate(l, "chat"));
                  }}
                >
                  Reopen draft
                </button>
              </p>
            )}
          </For>
        </div>
        <div class="panes">
          {/* Keyed by selection, so the tab area and panel read beneath that
              selection's root. */}
          <Show when={selected()} keyed fallback={<BareStrip />}>
            <Show when={files()} fallback={<BareStrip />}>
              {(current) => (
                <Workspace
                  root={current().root}
                  tabs={current().control.tabs}
                  folders={current().control.folders}
                  panels={panels}
                  wrap={wrap()}
                  onWrap={setWrap}
                  chat={chat}
                />
              )}
            </Show>
          </Show>
        </div>
      </div>
    </div>
  );
}
