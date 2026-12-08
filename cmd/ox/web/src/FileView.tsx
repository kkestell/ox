import { createMemo, Match, Switch, untrack } from "solid-js";
import { highlight } from "./highlight";
import { useOx } from "./ox";
import { createPoll } from "./poll";

// FileView shows one file in a session's directory as highlighted source,
// read when it appears and on each tick of the page's clock. It is keyed by
// its session and path, so its contents are always that file's.
export function FileView(props: { sessionId: string; path: string }) {
  const ox = useOx();
  const sessionId = untrack(() => props.sessionId);
  const path = untrack(() => props.path);
  const read = createPoll(() => ox.readFile(sessionId, path));
  // A memo, so an unchanged read is not highlighted again.
  const source = createMemo(() => {
    const current = read();
    return current?.kind === "value" ? highlight(path, current.value.text) : undefined;
  });
  const error = () => {
    const current = read();
    return current?.kind === "error" ? current.message : undefined;
  };
  return (
    <section class="viewer" aria-label="File">
      <Switch>
        <Match when={error()}>{(message) => <p class="message">{message()}</p>}</Match>
        <Match when={source()}>
          {(current) => (
            <pre role="document" class="source" style={{ "--digits": String(current().lines).length }}>
              <code innerHTML={current().html} />
            </pre>
          )}
        </Match>
      </Switch>
    </section>
  );
}

// ImageView shows an image centered in its pane, scaled down to fit and never
// up.
export function ImageView(props: { src: string; alt: string }) {
  return (
    <section class="viewer" aria-label="Image">
      <div class="picture">
        <img src={props.src} alt={props.alt} />
      </div>
    </section>
  );
}
