import { createMemo, Match, Show, Switch, untrack } from "solid-js";
import { highlight } from "./highlight";
import { Markdown } from "./Markdown";
import { useOx } from "./ox";
import { createPoll } from "./poll";
import type { FileRoot } from "./protocol";
import type { FileMode } from "./tabs";

// workspaceImage is the URL of the image file at path beneath root, at
// version, which changes the URL whenever the file changes.
function workspaceImage(root: FileRoot, path: string, version: string) {
  const query = new URLSearchParams({ path, v: version });
  if (root.session_id !== undefined) query.set("session_id", root.session_id);
  else query.set("workspace_id", root.workspace_id);
  return `/workspace-image?${query}`;
}

// FileView shows one file beneath a root, read when it appears and on each tick
// of the page's clock, as its source or, for a Markdown file, rendered, or as
// the picture for an image file. It is keyed by its selection and path, so its
// contents are always that file's.
export function FileView(props: { root: FileRoot; path: string; mode: FileMode; wrap: boolean }) {
  const ox = useOx();
  const root = untrack(() => props.root);
  const path = untrack(() => props.path);
  const read = createPoll(() => ox.readFile(root, path));
  // Memos, so an unchanged read is not highlighted, rendered, or loaded again.
  const text = createMemo(() => {
    const current = read();
    return current?.kind === "value" && "text" in current.value ? current.value.text : undefined;
  });
  const imageVersion = createMemo(() => {
    const current = read();
    return current?.kind === "value" && "image_version" in current.value ? current.value.image_version : undefined;
  });
  const error = () => {
    const current = read();
    return current?.kind === "error" ? current.message : undefined;
  };
  const source = createMemo(() => {
    const current = text();
    return current === undefined ? { html: "", lines: 0 } : highlight(path, current);
  });
  return (
    <Show
      when={imageVersion()}
      fallback={
        <section class="viewer" aria-label="File">
          <Switch>
            <Match when={error()}>
              {(message) => (
                <p role="tabpanel" class="message">
                  {message()}
                </p>
              )}
            </Match>
            <Match when={props.mode === "preview"}>
              <div role="tabpanel" class="preview">
                <Markdown text={text() ?? ""} file />
              </div>
            </Match>
            <Match when={props.mode === "source"}>
              <pre
                role="tabpanel"
                class={["source", { wrap: props.wrap }]}
                style={{ "--digits": String(source().lines).length }}
              >
                <code innerHTML={source().html} />
              </pre>
            </Match>
          </Switch>
        </section>
      }
    >
      {(version) => <ImageView src={workspaceImage(root, path, version())} alt={path} />}
    </Show>
  );
}

// ImageView shows an image centered in its pane, scaled down to fit and never
// up.
export function ImageView(props: { src: string; alt: string }) {
  return (
    <section class="viewer" aria-label="Image">
      <div role="tabpanel" class="picture">
        <img src={props.src} alt={props.alt} />
      </div>
    </section>
  );
}
