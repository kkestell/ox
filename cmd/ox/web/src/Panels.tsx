import { createSignal, Show, untrack } from "solid-js";
import type { WindowModel } from "./App";
import { Detail, Files } from "./Detail";
import { Icon } from "./Icon";
import { useOx } from "./ox";
import { useShell } from "./Shell";
import { Sidebar } from "./Sidebar";
import { ReconnectingLabel, ToolbarButton, ToolbarGroup } from "./Toolbar";
import { folderOf } from "./window";

// MacWindow is Ox.app's Mac window: the sidebar column, the detail with its
// toolbar, and the inspector with the session's file tree beside it. The
// sidebar and inspector resize by their sashes, within the widths
// shell.css gives them. A file opened from the tree takes the transcript's
// place, under Back.
export function MacWindow(props: { model: WindowModel; sidebarShown: boolean; onToggleSidebar(shown: boolean): void }) {
  const ox = useOx();
  const shell = useShell();
  const model = props.model;
  const route = model.route;
  // The inspector opens with a URL that names the files.
  const [inspector, setInspector] = createSignal(
    untrack(() => {
      const r = route();
      return r.kind === "session" && r.view.kind !== "transcript";
    }),
  );
  const [sidebarWidth, setSidebarWidth] = createSignal<number>();
  const [inspectorWidth, setInspectorWidth] = createSignal<number>();
  const file = () => {
    const r = route();
    return r.kind === "session" && r.view.kind === "file" ? r.view.path : undefined;
  };
  const image = () => {
    const session = model.session();
    const detail = session && ox.control(session.id).detail();
    return detail?.kind === "image" ? detail : undefined;
  };
  // subtitle is the open file's folder, from the session's directory.
  const subtitle = () => {
    const path = file();
    const session = model.session();
    if (path === undefined || !session) return undefined;
    const folder = folderOf(path);
    return folder ? `${session.directory}/${folder}` : session.directory;
  };
  const ToggleSidebar = () => (
    <ToolbarButton
      label="Toggle Sidebar"
      symbol="sidebar.left"
      onClick={() => props.onToggleSidebar(!props.sidebarShown)}
    />
  );
  return (
    <div class="mac-window">
      <Show when={props.sidebarShown}>
        <aside
          class="sidebar-column"
          aria-label="Sessions"
          style={{ width: sidebarWidth() === undefined ? undefined : `${sidebarWidth()}px` }}
        >
          <div class="toolbar">
            <div class="section-slot" />
            <ToggleSidebar />
          </div>
          <Sidebar
            selected={model.selection()}
            drafts={model.sidebarDrafts()}
            onDiscard={model.discard}
            onSelect={model.select}
            shown
          />
          <footer class="bottom-bar">
            <button
              type="button"
              class="borderless"
              aria-label="Add Workspace"
              title="Add Workspace"
              disabled={!ox.ready()}
              onClick={() => shell.addWorkspace()}
            >
              <Icon name="plus" />
            </button>
            <ReconnectingLabel />
            <button
              type="button"
              class="borderless settings-button"
              aria-label="Settings"
              title="Settings"
              onClick={() => shell.showSettings(true)}
            >
              <Icon name="gearshape" />
            </button>
          </footer>
        </aside>
        <Sash label="Resize sidebar" drag={(before) => (dx) => setSidebarWidth(before + dx)} />
      </Show>
      <div class="content-column">
        <header class="toolbar" role="toolbar" aria-label="Window">
          <Show when={!props.sidebarShown}>
            <ToggleSidebar />
          </Show>
          <Show when={file() !== undefined || image() !== undefined}>
            <ToolbarGroup>
              <ToolbarButton
                label="Back"
                symbol="chevron.left"
                onClick={() => {
                  const session = model.session();
                  if (image() && session) ox.control(session.id).show({ kind: "chat" });
                  else model.back();
                }}
              />
            </ToolbarGroup>
          </Show>
          <div class="title">
            <h1>{image()?.label ?? model.title()}</h1>
            <Show when={subtitle()}>{(text) => <p class="subtitle">{text()}</p>}</Show>
          </div>
          <ToolbarGroup>
            <ToolbarButton
              label="New Session"
              symbol="square.and.pencil"
              disabled={!model.canNewSession()}
              onClick={() => model.newSession()}
            />
            <ToolbarButton
              label="Files"
              symbol="folder"
              pressed={inspector()}
              disabled={!model.session()}
              onClick={() => setInspector((shown) => !shown)}
            />
          </ToolbarGroup>
        </header>
        <div class="content-row">
          <div class="detail">
            <Detail model={model} file={file()} />
          </div>
          <Show when={inspector() && model.session()} keyed>
            {(session) => (
              <>
                <Sash label="Resize inspector" drag={(_, after) => (dx) => setInspectorWidth(after - dx)} />
                <aside
                  class="inspector files"
                  aria-label="Files"
                  style={{ width: inspectorWidth() === undefined ? undefined : `${inspectorWidth()}px` }}
                >
                  <Files model={model} session={session} />
                </aside>
              </>
            )}
          </Show>
        </div>
      </div>
    </div>
  );
}

type Axis = "x" | "y";

// span reads an element's size along axis and its minimum and maximum sizes
// from the layout. An unset maximum is unbounded.
function span(element: Element | null, axis: Axis) {
  if (!element) return { size: 0, min: 0, max: Number.POSITIVE_INFINITY };
  const style = getComputedStyle(element);
  const [min, max] = axis === "x" ? [style.minWidth, style.maxWidth] : [style.minHeight, style.maxHeight];
  const box = element.getBoundingClientRect();
  return {
    size: axis === "x" ? box.width : box.height,
    min: Number.parseFloat(min) || 0,
    max: max === "none" ? Number.POSITIVE_INFINITY : Number.parseFloat(max),
  };
}

// Sash resizes the columns on either side of it, by pointer only, as the
// divider of a split view does. A vertical bar, the default, sits between
// columns and drags horizontally; a horizontal one sits between rows. A drag
// passes both columns' sizes at its start to drag, and the pointer's travel
// since then to the function drag returns. The drag stops where either
// column reaches its minimum or maximum size, and passes travel only when it
// changes.
export function Sash(props: {
  label: string;
  horizontal?: boolean;
  drag(before: number, after: number): (travel: number) => void;
}) {
  const axis = (): Axis => (props.horizontal ? "y" : "x");
  const [move, setMove] = createSignal<(at: number) => void>();
  const start = (event: PointerEvent & { currentTarget: HTMLHRElement }) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const sash = event.currentTarget;
    sash.setPointerCapture(event.pointerId);
    const before = span(sash.previousElementSibling, axis());
    const after = span(sash.nextElementSibling, axis());
    // The layout rendered both columns within their limits, so the range
    // holds the current position. Layout rounding leaves sizes a fraction of a
    // pixel from their limits on either side, so the range ignores less than a
    // pixel of room in either direction.
    const lowest = Math.min(0, Math.ceil(Math.max(before.min - before.size, after.size - after.max)));
    const highest = Math.max(0, Math.floor(Math.min(before.max - before.size, after.size - after.min)));
    const resize = props.drag(before.size, after.size);
    const from = axis() === "x" ? event.clientX : event.clientY;
    let last = 0;
    setMove(() => (at: number) => {
      const travel = Math.min(Math.max(at - from, lowest), highest);
      if (travel === last) return;
      last = travel;
      resize(travel);
    });
  };
  return (
    <hr
      class={["sash", { horizontal: props.horizontal, resizing: move() !== undefined }]}
      aria-orientation={props.horizontal ? "horizontal" : "vertical"}
      aria-label={props.label}
      onPointerDown={start}
      onPointerMove={(event) => move()?.(axis() === "x" ? event.clientX : event.clientY)}
      onLostPointerCapture={() => setMove(undefined)}
    />
  );
}
