import { createEffect, createSignal, For, onSettled, Show } from "solid-js";
import { Disconnected } from "./connection";
import { draftsKey, offered, parseDrafts } from "./drafts";
import { createDraft, type Draft, NewSessionView } from "./NewSessionView";
import { OxProvider, useOx } from "./ox";
import { Pane } from "./Pane";
import { createPanels, Sash, SessionsOpener } from "./Panels";
import { SessionView } from "./SessionView";
import { Sidebar } from "./Sidebar";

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

  // With no session named, the transcript is empty, so a narrow page opens
  // with the session list.
  const panels = createPanels(selectionFromHash() ? undefined : "sessions");
  // Panel widths apply only to the wide layout's side-by-side panels.
  const width = (pixels: number) => (panels.narrow() ? undefined : pixels);
  // With nothing selected, a bare bar carries the narrow layout's button that
  // opens the session list.
  const BareBar = () => (
    <section class="pane">
      <div class="bar">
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

  // A created draft gives way to its session once the page lists it: a shown
  // draft shows the session in its place.
  createEffect(
    () => drafts().filter((d) => d.created() !== undefined && ox.session(d.created() as string) !== undefined),
    (done) => {
      for (const d of done) {
        if (draft() === d) select({ kind: "session", id: d.created() as string });
        ox.release(d.id);
      }
      if (done.length) setDrafts((all) => all.filter((d) => !done.includes(d)));
    },
  );

  return (
    <div class={["layout", { narrow: panels.narrow() }]}>
      <div class={["left-panel", { closed: !panels.sessions() }]}>
        <Sidebar
          selected={selected()}
          drafts={liveDrafts().filter((d) => d.control.sendable() || d === draft())}
          onDiscard={discard}
          onSelect={(selection) => {
            select(selection);
            panels.dismiss();
          }}
          width={width(panels.leftWidth())}
          shown={panels.sessions()}
        />
        <Show when={panels.sessions() && !panels.narrow()}>
          <Sash label="Resize sessions" drag={(before) => (dx) => panels.setLeftWidth(before + dx)} />
        </Show>
      </div>
      <Show when={panels.narrow() && (panels.sessions() || (panels.right() && session() !== undefined))}>
        {/* biome-ignore lint/a11y/noStaticElementInteractions: a tap outside the drawer closes it; the header's buttons close it from the keyboard. */}
        <div class="scrim" onClick={() => panels.dismiss()} />
      </Show>
      <div class="center" style={{ "--tree": `${panels.rightWidth()}px` }}>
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
                  onClick={() => select({ kind: "draft", workspaceId: failed.workspaceId })}
                >
                  Reopen draft
                </button>
              </p>
            )}
          </For>
        </div>
        <div class="panes">
          {/* Keyed by selection, so each session and draft gets its own pane
              and view state. */}
          <Show
            when={session()}
            keyed
            fallback={
              <Show when={draft()} keyed fallback={<BareBar />}>
                {(current) => (
                  <Pane
                    control={current.control}
                    panels={panels}
                    label="New session"
                    title={ox.workspaces().find((w) => w.id === current.workspaceId)?.path}
                    chat={<NewSessionView draft={current} />}
                  />
                )}
              </Show>
            }
          >
            {(current) => (
              <Pane
                sessionId={current.id}
                control={ox.control(current.id)}
                panels={panels}
                label={current.label}
                title={current.directory}
                chat={
                  <Show
                    when={current.load.snapshot}
                    fallback={
                      <p role="status" class="loading">
                        Loading session…
                      </p>
                    }
                  >
                    {(snapshot) => <SessionView session={current} snapshot={snapshot()} />}
                  </Show>
                }
              />
            )}
          </Show>
        </div>
      </div>
    </div>
  );
}
