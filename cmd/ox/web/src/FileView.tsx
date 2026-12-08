import { createEffect, createMemo, createSignal, Match, Switch } from "solid-js";
import { highlightCode } from "./highlight";
import { Icon } from "./Icon";
import { escapeCode, fileHtml, languageFor } from "./languages";
import { useOx } from "./ox";
import { Spinner } from "./Spinner";

// FileView shows the text of the shown session's file, highlighted, in a
// monospaced font: a spinner until it is read, and why it could not be. The
// Mac layout leaves lines unwrapped and scrolls both ways; the iPhone layout
// wraps them.
export function FileView(props: { path: string }) {
  const ox = useOx();
  const file = () => (ox.files.state.file?.path === props.path ? ox.files.state.file : undefined);
  const text = () => file()?.text;
  const value = createMemo(() => {
    const current = text();
    return current?.kind === "value" ? current.value : undefined;
  });
  const [colored, setColored] = createSignal<{ text: string; path: string; lines: string[] }>();
  createEffect(
    () => ({ path: props.path, text: value() }),
    ({ path, text }) => {
      if (text === undefined) return;
      let cancelled = false;
      void highlightCode(languageFor(path), text)?.then((lines) => {
        if (!cancelled && lines) setColored({ text, path, lines });
      });
      return () => {
        cancelled = true;
      };
    },
  );
  const source = createMemo(() => {
    const current = value();
    if (current === undefined) return;
    const colors = colored();
    return fileHtml(
      colors?.text === current && colors.path === props.path ? colors.lines : current.split("\n").map(escapeCode),
      current,
    );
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

// ImageView shows an image centered in its pane, scaled down to fit and never up.
export function ImageView(props: { src: string; alt: string }) {
  return (
    <section class="viewer" aria-label="Image">
      <div class="picture">
        <img src={props.src} alt={props.alt} />
      </div>
    </section>
  );
}
