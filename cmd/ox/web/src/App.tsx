import { createEffect, createSignal, onSettled, Show, snapshot, untrack } from "solid-js";
import { Disconnected } from "./connection";
import { draftsKey, offered, parseDrafts } from "./drafts";
import { commandOf } from "./keys";
import { createDraft, type Draft } from "./NewSessionView";
import { OxProvider, useOx } from "./ox";
import { MacWindow } from "./Panels";
import { PhoneStack } from "./PhoneStack";
import { depth, none, parent, parseRoute, type Route, routeHash, sameRoute, sessionRoute, trail } from "./routes";
import { Settings } from "./Settings";
import { ShellDialogs, ShellProvider, useShell } from "./Shell";
import { questionsOf } from "./toolInput";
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
    () => ({ id: session()?.id, route: route(), phone: phone() }),
    ({ id, route, phone }) => {
      const view = id && route.kind === "session" ? route.view : undefined;
      const shown = view?.kind === "files" || (view?.kind === "file" && !phone);
      if (!shown) ox.files.setShown(false);
      ox.show(id);
      if (shown) ox.files.setShown(true);
      if (view?.kind === "file") {
        if (ox.files.state.file?.path !== view.path) ox.files.showFile(view.path);
      } else ox.files.closeFile();
    },
  );
  // A route to a session or workspace oxd no longer lists goes to the
  // sidebar once the list is known.
  createEffect(
    () => {
      const r = route();
      if (!ox.ready()) return false;
      return (
        (r.kind === "session" && !ox.listsSession(r.id)) || (r.kind === "draft" && !ox.listsWorkspace(r.workspaceId))
      );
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
    nav.navigate(to.kind === "session" ? selectedSessionRoute(to.id) : { kind: "draft", workspaceId: to.workspaceId });

  // A created draft gives way to its session once the page lists it: a shown
  // draft shows the session in its place.
  createEffect(
    () => drafts().filter((d) => d.created() !== undefined && ox.session(d.created() as string) !== undefined),
    (done) => {
      for (const d of done) {
        if (draft() === d) nav.navigate(selectedSessionRoute(d.created() as string));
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
    back: () => nav.navigate(parent(route())),
    phone,
    session,
    draft,
    selection,
    select,
    // The sidebar decides which of the live drafts to list.
    sidebarDrafts: liveDrafts,
    discard(discarded: Draft) {
      setDrafts((all) => all.filter((d) => d !== discarded));
      ox.release(discarded.id);
      if (draft() === discarded) nav.navigate(none);
    },
    title: () => {
      const current = session();
      return title(route(), current ? ox.label(current) : undefined);
    },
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
    hideFiles() {
      const r = route();
      if (r.kind === "session") nav.navigate(sessionRoute(r.id));
    },
    openFile(path: string) {
      const r = route();
      if (r.kind !== "session") return;
      if (r.view.kind === "file" && r.view.path === path) ox.files.showFile(path);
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
          if (model.draft()) model.draft()?.send();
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
          const approval = control.waiting()[0];
          if (!approval || !control.canAnswer(approval.id)) break;
          const questions = questionsOf(approval.request.tool_name, approval.request.input);
          const reply = questions ? "" : control.cardDraft(approval.id)[0].reply.trim();
          if (command === "allow") {
            if (!questions && !reply)
              control.approve(approval.id, { behavior: "allow", updatedInput: snapshot(approval.request.input) });
          } else
            control.approve(approval.id, {
              behavior: "deny",
              message: questions ? "User declined to answer" : reply || "Denied by user",
            });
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
      <Settings open={shell.settings()} onClose={() => shell.showSettings(false)} />
      <Show when={lost()}>{(error) => <LostConnection message={error().message} />}</Show>
    </>
  );
}
