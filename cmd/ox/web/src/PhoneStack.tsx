import { Show } from "solid-js";
import type { WindowModel } from "./App";
import { Detail, Files } from "./Detail";
import { FileView } from "./FileView";
import { useOx } from "./ox";
import { depth } from "./routes";
import { useShell } from "./Shell";
import { SectionPicker, Sidebar } from "./Sidebar";
import { ReconnectingLabel, ToolbarButton, ToolbarGroup } from "./Toolbar";
import { fileName } from "./window";

// PhoneStack is Ox.app's iPhone navigation stack: the sidebar, then the
// session or draft, then its files, then a file, each under an inline title.
// A level stays mounted beneath the ones pushed over it, so the transcript
// keeps its place.
export function PhoneStack(props: { model: WindowModel }) {
  const ox = useOx();
  const shell = useShell();
  const model = props.model;
  const level = () => depth(model.route());
  const file = () => {
    const r = model.route();
    return r.kind === "session" && r.view.kind === "file" ? r.view.path : undefined;
  };
  const image = () => {
    const session = model.session();
    const detail = session && ox.control(session.id).detail();
    return detail?.kind === "image" ? detail : undefined;
  };
  const Back = () => <ToolbarButton label="Back" symbol="chevron.left" onClick={() => model.back()} />;
  return (
    <div class="phone-stack">
      <section class="screen" aria-label="Sessions" hidden={level() > 0}>
        <header class="phone-bar" role="toolbar" aria-label="Sessions">
          <div class="section-slot">
            <SectionPicker />
          </div>
          <ToolbarGroup>
            <ToolbarButton label="Settings" symbol="gearshape" onClick={() => shell.showSettings(true)} />
            <ToolbarButton
              label="New Session"
              symbol="square.and.pencil"
              disabled={!model.canNewSession()}
              onClick={() => model.newSession()}
            />
          </ToolbarGroup>
        </header>
        <Sidebar
          selected={model.selection()}
          drafts={model.sidebarDrafts()}
          onDiscard={model.discard}
          onSelect={model.select}
          onNewSession={model.newSession}
          shown
        />
        <footer class="phone-bottom-bar">
          <ToolbarGroup>
            <ToolbarButton
              label="Add Workspace"
              symbol="folder.badge.plus"
              disabled={!ox.ready()}
              onClick={() => shell.addWorkspace()}
            />
          </ToolbarGroup>
          <ReconnectingLabel />
        </footer>
      </section>
      <Show when={level() > 0}>
        <section class="screen pushed" aria-label={model.session()?.label ?? model.title()} hidden={level() > 1}>
          <header class="phone-bar" role="toolbar" aria-label="Session">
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
            <h1>{image()?.label ?? model.session()?.label ?? model.title()}</h1>
            <Show when={model.session()}>
              <ToolbarGroup>
                <ToolbarButton label="Files" symbol="folder" onClick={() => model.showFiles()} />
              </ToolbarGroup>
            </Show>
          </header>
          <ReconnectingLabel />
          <div class="detail">
            <Detail model={model} />
          </div>
        </section>
      </Show>
      <Show when={level() > 1 && model.session()} keyed>
        {(session) => (
          <section class="screen pushed" aria-label="Files" hidden={level() > 2}>
            <header class="phone-bar" role="toolbar" aria-label="Files">
              <ToolbarGroup>
                <Back />
              </ToolbarGroup>
              <h1>Files</h1>
            </header>
            <ReconnectingLabel />
            <aside class="phone-files files" aria-label="Files">
              <Files model={model} session={session} />
            </aside>
          </section>
        )}
      </Show>
      <Show when={model.session() && file()} keyed>
        {(path) => (
          <section class="screen pushed" aria-label={fileName(path)}>
            <header class="phone-bar" role="toolbar" aria-label="File">
              <ToolbarGroup>
                <Back />
              </ToolbarGroup>
              <h1>{fileName(path)}</h1>
            </header>
            <ReconnectingLabel />
            <FileView sessionId={model.session()?.id ?? ""} path={path} />
          </section>
        )}
      </Show>
    </div>
  );
}
