import { createEffect, createSignal, onSettled, Show } from "solid-js";
import { Disconnected } from "./connection";
import { commandOf } from "./keys";
import { createNewSessions, type NewSession } from "./NewSessionView";
import { OxProvider, useOx } from "./ox";
import { MacWindow } from "./Panels";
import { PhoneStack } from "./PhoneStack";
import { depth, none, parent, parseRoute, type Route, routeHash, sameRoute, sessionRoute, trail } from "./routes";
import { Settings } from "./Settings";
import { ShellDialogs, ShellProvider, useShell } from "./Shell";
import { newSessionWorkspace, title } from "./window";

// Selection is the sidebar's selected row: a session or a draft.
export type Selection = { kind: "session"; id: string } | { kind: "draft"; id: string };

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

// Each managed history entry contains the hash it names. Seed the ancestors
// of a direct link, and rewind to the common ancestor before pushing a new
// branch, so abandoned detail levels cannot appear in browser Back.
function createNavigation(initial: Route, onArrive: (route: Route) => void) {
  const [route, setRoute] = createSignal<Route>(initial, { equals: sameRoute });
  const url = (to: Route) => location.pathname + location.search + routeHash(to);
  const arrive = (to: Route) => {
    onArrive(to);
    setRoute(to);
  };
  const write = (to: Route, replace = false) => {
    const state = { oxRoute: routeHash(to) };
    if (replace) history.replaceState(state, "", url(to));
    else history.pushState(state, "", url(to));
  };
  const seed = (to: Route) => {
    for (const [i, level] of trail(to).entries()) write(level, i === 0);
  };
  let pending: Route | undefined;
  const advance = (from: Route, to: Route) => {
    for (const level of trail(to).slice(depth(from) + 1)) write(level);
    arrive(to);
  };
  onSettled(() => {
    if (history.state?.oxRoute !== routeHash(initial) || !sameRoute(initial, parseRoute(location.hash))) seed(initial);
    onArrive(initial);
    const follow = () => {
      const current = parseRoute(location.hash);
      if (pending) {
        const target = pending;
        pending = undefined;
        advance(current, target);
      } else {
        if (history.state?.oxRoute !== routeHash(current)) seed(current);
        arrive(current);
      }
    };
    addEventListener("popstate", follow);
    return () => removeEventListener("popstate", follow);
  });
  const navigate = (to: Route) => {
    if (pending) {
      pending = to;
      return;
    }
    const from = route();
    if (sameRoute(from, to)) return;
    const before = trail(from);
    const after = trail(to);
    let common = 0;
    while (common + 1 < Math.min(before.length, after.length) && sameRoute(before[common + 1], after[common + 1]))
      common++;
    // Replacing siblings at the same level retains their common ancestor.
    if (depth(from) === depth(to) && common === depth(from) - 1) {
      write(to, true);
      arrive(to);
    } else if (common < depth(from)) {
      pending = to;
      history.go(common - depth(from));
    } else advance(from, to);
  };
  return { route, navigate };
}

// createWindow is the window's state: the route, the drafts, and what they
// select, with the navigation both layouts share.
function createWindow(phone: () => boolean) {
  const ox = useOx();
  const shell = useShell();
  const drafts = createNewSessions(ox, shell.fail);
  const initial = parseRoute(location.hash);
  const nav = createNavigation(initial, (to) => {
    const from = nav.route();
    if (from.kind === "draft" && !sameRoute(from, to)) {
      const left = drafts.find(from.id);
      if (left) drafts.leave(left);
    }
  });
  const route = nav.route;
  // The Mac keeps its inspector preference while a draft is shown; the
  // route remains the single source of visibility for a selected session.
  const [inspectorWanted, setInspectorWanted] = createSignal(false);
  createEffect(
    () => {
      const r = route();
      return !phone() && r.kind === "session" ? r.view.kind !== "transcript" : undefined;
    },
    (shown) => {
      if (shown !== undefined) setInspectorWanted(shown);
    },
  );
  const selectedSessionRoute = (id: string): Route =>
    !phone() && inspectorWanted() ? { kind: "session", id, view: { kind: "files" } } : sessionRoute(id);

  const session = () => {
    const r = route();
    return r.kind === "session" ? ox.session(r.id) : undefined;
  };
  const draft = () => {
    const r = route();
    return r.kind === "draft" ? drafts.find(r.id) : undefined;
  };
  createEffect(
    () => ({ id: session()?.id, route: route(), phone: phone() }),
    ({ id, route, phone }) => {
      const view = id && route.kind === "session" ? route.view : undefined;
      const shown = view?.kind === "files" || (view?.kind === "file" && !phone);
      ox.show(id);
      ox.files.show(id, shown, view?.kind === "file" ? view.path : undefined);
    },
  );
  // A route to a session or workspace oxd no longer lists goes to the
  // sidebar once the list is known.
  createEffect(
    () => {
      const r = route();
      if (!ox.ready()) return false;
      return (
        (r.kind === "session" && !ox.listsSession(r.id)) ||
        (r.kind === "draft" && drafts.loaded() && !drafts.find(r.id))
      );
    },
    (gone) => {
      if (gone) nav.navigate(none);
    },
  );

  const selection = (): Selection | undefined => {
    const r = route();
    if (r.kind === "session") return { kind: "session", id: r.id };
    if (r.kind === "draft") return { kind: "draft", id: r.id };
    return undefined;
  };
  const select = (to: Selection) =>
    nav.navigate(to.kind === "session" ? selectedSessionRoute(to.id) : { kind: "draft", id: to.id });

  // A created draft gives way to its session once the page lists it: a shown
  // draft shows the session in its place.
  createEffect(
    () => ({
      done: drafts.list().filter((d) => d.created() !== undefined && ox.session(d.created()?.sessionId ?? "")),
      shown: draft()?.id,
    }),
    ({ done, shown }) => {
      for (const d of done) {
        if (shown === d.id) nav.navigate(selectedSessionRoute(d.created()!.sessionId));
        else drafts.done(d);
      }
    },
  );

  const canNewSession = () => ox.ready() && ox.workspaces().length > 0;

  return {
    route,
    navigate: nav.navigate,
    // back leaves the top of the stack: on iPhone one level down, and on the
    // Mac from a file to the transcript, since the tree stays beside it.
    back: () => nav.navigate(parent(route())),
    phone,
    session,
    draft,
    selection,
    select,
    // The sidebar decides which of the live drafts to list.
    sidebarDrafts: () => drafts.list().filter((d) => ox.listsWorkspace(d.form().workspace_id)),
    discard(discarded: NewSession) {
      if (!drafts.canDiscard(discarded)) return;
      if (draft()?.id === discarded.id) nav.navigate(none);
      drafts.discard(discarded);
    },
    addWorkspace() {
      shell.addWorkspace((workspace_id) => {
        const current = draft();
        if (current) current.edit({ ...current.form(), workspace_id });
      });
    },
    title: () => {
      const current = session();
      return title(route(), current ? ox.label(current) : undefined);
    },
    canNewSession,
    // newSession shows a draft: the one asked for, else the
    // selection's, else the first.
    newSession(asked?: string) {
      if (!canNewSession()) return;
      const current = draft();
      const selected = current?.form().workspace_id ?? session()?.workspaceId;
      const workspace = newSessionWorkspace(
        ox.workspaces().map((w) => w.id),
        asked,
        selected,
      );
      if (!workspace) return;
      const opened = drafts.open({ draft: current, workspace: selected }, workspace);
      if (opened) nav.navigate({ kind: "draft", id: opened.id });
    },
    showFiles() {
      const r = route();
      if (r.kind === "session") nav.navigate({ ...r, view: { kind: "files" } });
    },
    hideFiles() {
      const r = route();
      if (r.kind === "session") nav.navigate(sessionRoute(r.id));
    },
    openFile(path: string) {
      const r = route();
      if (r.kind !== "session") return;
      if (r.view.kind === "file" && r.view.path === path) ox.files.reread();
      else nav.navigate({ ...r, view: { kind: "file", path } });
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
          if (model.draft()) model.draft()?.create();
          else if (session) ox.control(session.id).send();
          break;
        case "stop":
          if (session) ox.control(session.id).interrupt();
          break;
        case "archive":
          if (session && shell.canArchive(session)) void shell.archive(session);
          break;
        case "allow":
        case "deny": {
          if (!session) break;
          const control = ox.control(session.id);
          const approval = control.front();
          if (!approval) break;
          if (command === "allow") control.allow(approval);
          else control.deny(approval);
          break;
        }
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
      <Settings phone={phone()} open={shell.settings()} onClose={() => shell.showSettings(false)} />
      <Show when={lost()}>{(error) => <LostConnection message={error().message} />}</Show>
    </>
  );
}
