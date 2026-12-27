import { Code, Eye, LoaderCircle, TriangleAlert } from "lucide-react";
import { useMemo } from "react";
import { mediaType } from "../shared/images";
import { IconButton } from "./Button";
import { classNames } from "./classNames";
import { EmptyState } from "./EmptyState";
import { isMarkdown, languageOf, nameOf } from "./files";
import styles from "./FileView.module.css";
import { Markdown } from "./Markdown";
import { renderCode, withFrontMatter } from "./markdownPreview";
import { store, useScan } from "./store";
import syntax from "./Syntax.module.css";
import { useAnswer } from "./useAnswer";

/** How much code is highlighted, in characters. More would hold up the page. */
const mostHighlighted = 128 * 1024;

/** The button that has a Markdown file show its source, or its preview again. */
export function PreviewToggle({
  asSource,
  onClick,
}: {
  asSource: boolean;
  onClick: () => void;
}) {
  return (
    <IconButton
      icon={asSource ? Eye : Code}
      label={asSource ? "Show Preview" : "Show Source"}
      onClick={onClick}
    />
  );
}

/**
 * What the file at `path` holds, read while it is `shown`. Markdown shows as a
 * preview unless `asSource`.
 */
export function FileView({
  path,
  shown,
  asSource,
}: {
  path: string;
  shown: boolean;
  asSource: boolean;
}) {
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
  if ("image" in file.value) {
    return <Picture data={file.value.image} name={nameOf(path)} />;
  }
  const { text } = file.value;
  return isMarkdown(path) && !asSource ? (
    <Preview text={text} />
  ) : (
    <Source text={text} language={languageOf(path)} />
  );
}

function Preview({ text }: { text: string }) {
  return (
    <section
      aria-label="Preview"
      // Focusable, so the keyboard can scroll it.
      tabIndex={0}
      className={styles.preview}
    >
      <Markdown
        text={withFrontMatter(text)}
        streaming={false}
        className={styles.document}
      />
    </section>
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
