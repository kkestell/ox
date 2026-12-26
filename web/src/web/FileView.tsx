import { LoaderCircle, TriangleAlert } from "lucide-react";
import { useMemo } from "react";
import { mediaType } from "../shared/images";
import { classNames } from "./classNames";
import { EmptyState } from "./EmptyState";
import { languageOf, nameOf } from "./files";
import styles from "./FileView.module.css";
import { renderCode } from "./markdownPreview";
import { store, useScan } from "./store";
import syntax from "./Syntax.module.css";
import { useAnswer } from "./useAnswer";

/** How much code is highlighted, in characters. More would hold up the page. */
const mostHighlighted = 128 * 1024;

/** What the file at `path` holds, read while it is `shown`. */
export function FileView({ path, shown }: { path: string; shown: boolean }) {
  const scan = useScan(path);
  const file = useAnswer(() => store.readFile(path), shown ? scan : null);
  if (file === null) {
    return (
      <p role="status" className={styles.loading}>
        <LoaderCircle aria-label="Loading" className="spin" />
      </p>
    );
  }
  if ("error" in file) {
    return (
      <EmptyState
        icon={TriangleAlert}
        title="Can’t Open File"
        description={file.error}
      />
    );
  }
  return "text" in file.value ? (
    <Source text={file.value.text} language={languageOf(path)} />
  ) : (
    <Picture data={file.value.image} name={nameOf(path)} />
  );
}

function Source({ text, language }: { text: string; language: string }) {
  const html = useMemo(
    () => (text.length > mostHighlighted ? null : renderCode(text, language)),
    [text, language],
  );
  return (
    <section
      aria-label="Contents"
      // Focusable, so the keyboard can scroll it.
      tabIndex={0}
      className={classNames(styles.source, syntax.syntax)}
    >
      {html === null ? (
        <pre>{text}</pre>
      ) : (
        // markdownPreview.ts escapes the code.
        <pre dangerouslySetInnerHTML={html} />
      )}
    </section>
  );
}

function Picture({ data, name }: { data: string; name: string }) {
  const type = mediaType(Uint8Array.fromBase64(data.slice(0, 16)));
  return (
    <img
      src={`data:${type};base64,${data}`}
      alt={name}
      className={styles.picture}
    />
  );
}
