import { Match, Show, Switch, untrack } from "solid-js";
import type { WindowModel } from "./App";
import { createListing, FileTree } from "./FileTree";
import { FileView, ImageView } from "./FileView";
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
            <NewSessionView draft={draft} />
          </main>
        )}
      </Match>
      <Match when={props.model.session()} keyed>
        {(session) => <SessionDetail session={session} file={props.file} />}
      </Match>
    </Switch>
  );
}

// SessionDetail is a session's transcript, or the file or image shown in its
// place. It is keyed by session.
function SessionDetail(props: { session: Session; file?: string }) {
  const ox = useOx();
  const control = ox.control(untrack(() => props.session.id));
  const image = () => {
    const detail = control.detail();
    return detail.kind === "image" ? detail : undefined;
  };
  const failure = () => {
    const load = props.session.load;
    return load.kind === "loading" ? load.failure : undefined;
  };
  return (
    <>
      <main hidden={props.file !== undefined || image() !== undefined} aria-description={failure()}>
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
      <Switch>
        <Match when={props.file} keyed>
          {(path) => <FileView sessionId={props.session.id} path={path} />}
        </Match>
        <Match when={image()}>
          {(current) => <ImageView src={`/images/${props.session.id}/${current().id}`} alt={current().label} />}
        </Match>
      </Switch>
    </>
  );
}

// Files is a session's file tree, which opens a file by its route.
export function Files(props: { model: WindowModel; session: Session }) {
  const ox = useOx();
  const sessionId = untrack(() => props.session.id);
  const listing = createListing(sessionId);
  const control = ox.control(sessionId);
  const current = () => {
    const route = props.model.route();
    return route.kind === "session" && route.view.kind === "file" ? route.view.path : undefined;
  };
  return (
    <FileTree
      sessionId={sessionId}
      folders={control.folders}
      listing={listing}
      current={current()}
      onOpen={(path) => props.model.openFile(path)}
    />
  );
}
