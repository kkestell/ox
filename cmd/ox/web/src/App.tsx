import { createEffect, createSignal, onSettled, Show, untrack } from "solid-js";
import { Disconnected } from "./connection";
import { draftsKey, offered, parseDrafts } from "./drafts";
import { commandOf } from "./keys";
import { createDraft, type Draft } from "./NewSessionView";
import { OxProvider, useOx } from "./ox";
import { MacWindow } from "./Panels";
import { PhoneStack } from "./PhoneStack";
import { macBack, none, parent, parseRoute, pushes, type Route, routeHash, sameRoute, sessionRoute } from "./routes";
import { Settings } from "./Settings";
import { ShellDialogs, ShellProvider, useShell } from "./Shell";
import { newSessionWorkspace, title } from "./window";

// Selection is the sidebar's selected row: a session or a workspace's draft.
export type Selection = { kind: "session"; id: string } | { kind: "draft"; workspaceId: string };

// phoneQuery is the width below which the page takes the iPhone layout, as
// SwiftUI's compact size class does. theme.css switches at the same width.
const phoneQuery = "(max-width: 700px)";

// LostConnection blocks the page once the relay has refused the stream, since
// only a reload restores it. It stays open until the reload.
function LostConnection(props: { message: string }) {
  let dialog!: HTMLDialogElement;
  onSettled(() => dialog.showModal());
  return (
    <dialog
      ref={dialog}
      class="alert lost-connection"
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
        <p>{props.message}</p>
        <div class="buttons">
          <button type="submit" class="default" autofocus>
            Reload
          </button>
        </div>
      </form>
    </dialog>
  );
}

export default function App() {
  return (
    <OxProvider>
      <ShellProvider>
        <Window />
      </ShellProvider>
    </OxProvider>
  );
}

// createNavigation holds the route, which the URL's hash names. A route
// pushed onto the stack adds a history entry that records the route beneath
// it, so the browser's Back and the window's Back both return there; any
// other move replaces the entry.
function createNavigation(initial: Route, onArrive: (route: Route) => void) {
  const [route, setRoute] = createSignal<Route>(initial, { equals: sameRoute });
  const url = (to: Route) => location.pathname + location.search + routeHash(to);
  const arrive = (to: Route) => {
    onArrive(to);
    setRoute(to);
  };
  onSettled(() => {
    if (!sameRoute(initial, parseRoute(location.hash))) history.replaceState(null, "", url(initial));
    onArrive(initial);
    const follow = () => arrive(parseRoute(location.hash));
    addEventListener("popstate", follow);
    addEventListener("hashchange", follow);
    return () => {
      removeEventListener("popstate", follow);
      removeEventListener("hashchange", follow);
    };
  });
  return {
    route,
    navigate(to: Route) {
      const from = route();
      if (sameRoute(from, to)) return;
      if (pushes(from, to)) history.pushState({ below: routeHash(from) }, "", url(to));
      else history.replaceState(history.state, "", url(to));
      arrive(to);
    },
    // back returns to the route to, by the history entry beneath when it
    // holds that route.
    back(to: Route) {
      if (history.state?.below === routeHash(to)) {
        history.back();
        return;
      }
      history.replaceState(null, "", url(to));
      arrive(to);
    },
  };
}

// createWindow is the window's state: the route, the drafts, and what they
// select, with the navigation both layouts share.
function createWindow(phone: () => boolean) {
  const ox = useOx();
  const [drafts, setDrafts] = createSignal<Draft[]>(
    parseDrafts(localStorage.getItem(draftsKey)).map((saved) => createDraft(saved.workspace_id, ox, saved)),
  );
  // ensureDraft gives a workspace a draft when the route opens one.
  const ensureDraft = (route: Route) => {
    if (route.kind !== "draft" || drafts().some((d) => d.workspaceId === route.workspaceId)) return;
    const draft = createDraft(route.workspaceId, ox);
    setDrafts((all) => [...all, draft]);
  };
  const linked = parseRoute(location.hash);
  const initial =
    linked.kind === "draft" && !untrack(() => drafts().some((d) => d.workspaceId === linked.workspaceId))
      ? none
      : linked;
  const nav = createNavigation(initial, ensureDraft);
  const route = nav.route;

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

  const session = () => {
    const r = route();
    return r.kind === "session" ? ox.session(r.id) : undefined;
  };
  const draft = () => {
    const r = route();
    return r.kind === "draft" ? liveDrafts().find((d) => d.workspaceId === r.workspaceId) : undefined;
  };
  createEffect(
    () => session()?.id,
    (id) => ox.show(id),
  );
  // A route to a session or workspace oxd no longer lists goes to the
  // sidebar once the list is known.
  createEffect(
    () => {
      const r = route();
      if (!ox.ready()) return false;
      return (r.kind === "session" && !session()) || (r.kind === "draft" && !draft());
    },
    (gone) => {
      if (gone) nav.navigate(none);
    },
  );

  const selection = (): Selection | undefined => {
    const r = route();
    if (r.kind === "session") return { kind: "session", id: r.id };
    if (r.kind === "draft") return { kind: "draft", workspaceId: r.workspaceId };
    return undefined;
  };
  const select = (to: Selection) =>
    nav.navigate(to.kind === "session" ? sessionRoute(to.id) : { kind: "draft", workspaceId: to.workspaceId });

  // A created draft gives way to its session once the page lists it: a shown
  // draft shows the session in its place.
  createEffect(
    () => drafts().filter((d) => d.created() !== undefined && ox.session(d.created() as string) !== undefined),
    (done) => {
      for (const d of done) {
        if (draft() === d) nav.navigate(sessionRoute(d.created() as string));
        ox.release(d.id);
      }
      if (done.length) setDrafts((all) => all.filter((d) => !done.includes(d)));
    },
  );

  const canNewSession = () => ox.ready() && ox.workspaces().length > 0;

  return {
    route,
    navigate: nav.navigate,
    // back leaves the top of the stack: on iPhone one level down, and on the
    // Mac from a file to the transcript, since the tree stays beside it.
    back: () => nav.back(phone() ? parent(route()) : macBack(route())),
    phone,
    session,
    draft,
    selection,
    select,
    // sidebarDrafts are the drafts the sidebar lists: those with text, and
    // the one shown.
    sidebarDrafts: () => liveDrafts().filter((d) => d.control.sendable() || d === draft()),
    discard(discarded: Draft) {
      setDrafts((all) => all.filter((d) => d !== discarded));
      ox.release(discarded.id);
      if (draft() === discarded) nav.navigate(none);
    },
    title: () => title(route(), session()?.label),
    canNewSession,
    // newSession shows a workspace's draft: the one asked for, else the
    // selection's, else the first.
    newSession(asked?: string) {
      if (!canNewSession()) return;
      const r = route();
      const selected = r.kind === "draft" ? r.workspaceId : session()?.workspaceId;
      const id = newSessionWorkspace(
        ox.workspaces().map((w) => w.id),
        asked,
        selected,
      );
      if (id) nav.navigate({ kind: "draft", workspaceId: id });
    },
    showFiles() {
      const r = route();
      if (r.kind === "session") nav.navigate({ ...r, view: { kind: "files" } });
    },
    openFile(path: string) {
      const r = route();
      if (r.kind === "session") nav.navigate({ ...r, view: { kind: "file", path } });
    },
  };
}

export type WindowModel = ReturnType<typeof createWindow>;

function Window() {
  const ox = useOx();
  const shell = useShell();
  const media = matchMedia(phoneQuery);
  const [phone, setPhone] = createSignal(media.matches);
  onSettled(() => {
    const follow = () => setPhone(media.matches);
    media.addEventListener("change", follow);
    return () => media.removeEventListener("change", follow);
  });
  const model = createWindow(phone);
  const [sidebarShown, setSidebarShown] = createSignal(true);
  const lost = () => {
    const error = ox.error();
    return error instanceof Disconnected && error.closed ? error : undefined;
  };

  // The window's shortcuts, as Ox.app's menus give them.
  onSettled(() => {
    const mac = /Mac|iPhone|iPad/.test(navigator.platform);
    const press = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || document.querySelector("dialog[open]")) return;
      const command = commandOf(event, mac);
      if (!command) return;
      const session = model.session();
      switch (command) {
        case "newSession":
          model.newSession();
          break;
        case "settings":
          shell.showSettings(true);
          break;
        case "toggleSidebar":
          setSidebarShown((shown) => !shown);
          break;
        case "send":
          if (model.draft()) model.draft()?.send();
          else if (session) ox.control(session.id).send();
          break;
        case "stop":
          if (session) ox.control(session.id).interrupt();
          break;
        case "archive":
          if (session && !ox.archived(session)) void shell.archive(session);
          break;
        case "previousSession":
          shell.step(-1);
          break;
        case "nextSession":
          shell.step(1);
          break;
      }
      event.preventDefault();
    };
    addEventListener("keydown", press);
    return () => removeEventListener("keydown", press);
  });

  return (
    <>
      <Show
        when={phone()}
        fallback={<MacWindow model={model} sidebarShown={sidebarShown()} onToggleSidebar={setSidebarShown} />}
      >
        <PhoneStack model={model} />
      </Show>
      <ShellDialogs />
      <Show when={shell.settings()}>
        <Settings onClose={() => shell.showSettings(false)} />
      </Show>
      <Show when={lost()}>{(error) => <LostConnection message={error().message} />}</Show>
    </>
  );
}
