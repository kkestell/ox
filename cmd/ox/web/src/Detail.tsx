import { Match, Show, Switch } from "solid-js";
import type { WindowModel } from "./App";
import { FileTree } from "./FileTree";
import { FileView } from "./FileView";
import { NewSessionView } from "./NewSessionView";
import { type Session, useOx } from "./ox";
import { SessionView } from "./SessionView";
import { Spinner } from "./Spinner";
import { NoListing, Unavailable } from "./Toolbar";

// Detail is what the detail column shows for the route: the draft, the
// selected session's transcript, or a state in its place. The Mac layout
// shows an open file in the transcript's place, which stays mounted beneath
// it, so it keeps its place.
export function Detail(props: { model: WindowModel; file?: string }) {
  const ox = useOx();
  return (
    <Switch fallback={<Unavailable title="No Session Selected" symbol="bubble.left.and.bubble.right" />}>
      <Match when={!ox.listed()}>
        <NoListing title="Can’t Connect to oxd" />
      </Match>
      <Match when={props.model.draft()} keyed>
        {(draft) => (
          <main>
            <NewSessionView draft={draft} onAddWorkspace={props.model.addWorkspace} />
          </main>
        )}
      </Match>
      <Match when={props.model.session()} keyed>
        {(session) => <SessionDetail session={session} file={props.file} />}
      </Match>
    </Switch>
  );
}

// SessionDetail is a session's transcript, or the file shown in its place.
// It is keyed by session.
function SessionDetail(props: { session: Session; file?: string }) {
  const failure = () => {
    const load = props.session.load;
    return load.kind === "loading" ? load.failure : undefined;
  };
  return (
    <>
      <main hidden={props.file !== undefined} aria-description={failure()}>
        <Show
          when={props.session.load.snapshot}
          fallback={
            <Show
              when={failure()}
              fallback={
                <div class="unavailable">
                  <Spinner label="Loading session" />
                </div>
              }
            >
              {(message) => (
                <Unavailable title="Can’t Load Session" symbol="exclamationmark.triangle" description={message()} />
              )}
            </Show>
          }
        >
          {(snapshot) => <SessionView session={props.session} snapshot={snapshot()} />}
        </Show>
      </main>
      <Show when={props.file} keyed>
        {(path) => <FileView path={path} />}
      </Show>
    </>
  );
}

// Files is a session's file tree, which opens a file by its route.
export function Files(props: { model: WindowModel; session: Session }) {
  const current = () => {
    const route = props.model.route();
    return route.kind === "session" && route.id === props.session.id && route.view.kind === "file"
      ? route.view.path
      : undefined;
  };
  return <FileTree current={current()} onOpen={(path) => props.model.openFile(path)} />;
}
