import { createMemo, Match, Switch } from "solid-js";
import { highlight } from "./highlight";
import { Icon } from "./Icon";
import { useOx } from "./ox";
import { Spinner } from "./Spinner";

// fileName is the last component of a path.
export const fileName = (path: string) => path.slice(path.lastIndexOf("/") + 1);

// fileFolder is the absolute path of the folder that holds the file at path
// in directory.
export const fileFolder = (directory: string, path: string) => {
  const slash = path.lastIndexOf("/");
  const base = directory.replace(/\/+$/, "") || "/";
  if (slash < 0) return base;
  return `${base === "/" ? "" : base}/${path.slice(0, slash)}`;
};

// FileView shows the text of the shown session's file, highlighted, in a
// monospaced font: a spinner until it is read, and why it could not be. The
// Mac layout leaves lines unwrapped and scrolls both ways; the iPhone layout
// wraps them.
export function FileView() {
  const ox = useOx();
  const file = () => ox.files.state.file;
  const text = () => file()?.text;
  // A memo, so the text is highlighted once per read.
  const source = createMemo(() => {
    const current = file();
    return current?.text?.kind === "value" ? highlight(current.path, current.text.value) : undefined;
  });
  const failure = () => {
    const current = text();
    return current?.kind === "failed" ? current.message : undefined;
  };
  return (
    <section class="file-view" aria-label="File">
      <Switch fallback={<Spinner label="Loading" />}>
        <Match when={failure()}>
          {(message) => (
            <div class="unavailable">
              <Icon name="exclamationmark.triangle" />
              <h2>Can’t Open File</h2>
              <p>{message()}</p>
            </div>
          )}
        </Match>
        <Match when={source()}>
          {(current) => (
            <pre role="document">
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
