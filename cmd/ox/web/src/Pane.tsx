import type { JSX } from "@solidjs/web";
import { Match, Show, Switch, untrack } from "solid-js";
import { createListing, FileTree } from "./FileTree";
import { FileView, ImageView } from "./FileView";
import { type Panels, PanelToggle, Sash, SessionsOpener } from "./Panels";
import type { SessionControl } from "./sessionControl";

// Pane shows the selection under a bar with its title: the chat, or a file or
// image the session's control shows in its place with Back to the chat. A
// session also has its file tree in the panel at the right. The chat stays
// mounted while a file shows, so the transcript keeps its place. Pane is keyed
// by its selection.
export function Pane(props: {
  // sessionId is the selected session's, absent for a draft.
  sessionId?: string;
  control: SessionControl;
  panels: Panels;
  label: string;
  title?: string;
  chat: JSX.Element;
}) {
  const narrow = () => props.panels.narrow();
  const detail = () => props.control.detail();
  const file = () => {
    const current = detail();
    return current.kind === "file" ? current.path : undefined;
  };
  const image = () => {
    const current = detail();
    return current.kind === "image" ? current : undefined;
  };
  const shown = () => file() ?? image()?.label;
  return (
    <>
      <section class="pane">
        <div class="bar" role="toolbar" aria-label="Session">
          <Show when={narrow()}>
            <SessionsOpener panels={props.panels} />
          </Show>
          <Show when={shown()}>
            <button
              type="button"
              class="icon arrow-left"
              aria-label="Back"
              title="Back"
              onClick={() => props.control.show({ kind: "chat" })}
            />
          </Show>
          <h1 class="title" title={shown() ?? props.title}>
            {shown() ?? props.label}
          </h1>
          <Show when={props.sessionId !== undefined && (narrow() || !props.panels.right())}>
            <PanelToggle panels={props.panels} />
          </Show>
        </div>
        <div class="pane-body">
          <main hidden={detail().kind !== "chat"}>{props.chat}</main>
          <Show when={props.sessionId}>
            {(sessionId) => (
              <Switch>
                <Match when={file()} keyed>
                  {(path) => <FileView sessionId={sessionId()} path={path} />}
                </Match>
                <Match when={image()}>
                  {(current) => <ImageView src={`/images/${sessionId()}/${current().id}`} alt={current().label} />}
                </Match>
              </Switch>
            )}
          </Show>
        </div>
      </section>
      <Show when={props.panels.right() && props.sessionId} keyed>
        {(sessionId) => <Files sessionId={sessionId} control={props.control} panels={props.panels} />}
      </Show>
    </>
  );
}

// Files is the panel at the right with a session's file tree. Opening a file
// shows it in the pane and closes the narrow layout's drawer over it.
function Files(props: { sessionId: string; control: SessionControl; panels: Panels }) {
  const listing = createListing(untrack(() => props.sessionId));
  const narrow = () => props.panels.narrow();
  const current = () => {
    const detail = props.control.detail();
    return detail.kind === "file" ? detail.path : undefined;
  };
  return (
    <>
      <Show when={!narrow()}>
        <Sash label="Resize panel" drag={(_, after) => (dx) => props.panels.setRightWidth(after - dx)} />
      </Show>
      <aside class={["files", { drawer: narrow() }]} aria-label="Files">
        <header>
          <h2>Files</h2>
          <PanelToggle panels={props.panels} />
        </header>
        <FileTree
          sessionId={props.sessionId}
          folders={props.control.folders}
          listing={listing}
          current={current()}
          onOpen={(path) => {
            props.control.show({ kind: "file", path });
            props.panels.dismiss();
          }}
        />
      </aside>
    </>
  );
}
