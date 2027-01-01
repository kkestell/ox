import { Code, Eye, LoaderCircle, TriangleAlert } from "lucide-react";
import { useLayoutEffect, useMemo, useRef } from "react";
import { mediaType } from "../shared/images";
import { IconButton } from "./Button";
import { classNames } from "./classNames";
import { EmptyState } from "./EmptyState";
import type { Lines } from "./references";
import { isMarkdown, languageOf, nameOf } from "./files";
import styles from "./FileView.module.css";
import { linesIn, markLines } from "./highlight";
import { Markdown } from "./Markdown";
import { renderCode, withFrontMatter } from "./markdownPreview";
import { store, useScan } from "./store";
import syntax from "./Syntax.module.css";
import { scrollToShow } from "./useTranscriptFollow";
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
 * preview unless `asSource`. It scrolls to `lines` and marks them.
 */
export function FileView({
  path,
  shown,
  asSource,
  lines,
}: {
  path: string;
  shown: boolean;
  asSource: boolean;
  /** New for each time the user goes to some. */
  lines: Lines | null;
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
    <Source text={text} language={languageOf(path)} lines={lines} />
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

function Source({
  text,
  language,
  lines,
}: {
  text: string;
  language: string;
  lines: Lines | null;
}) {
  const html = useMemo(
    () => (text.length > mostHighlighted ? null : renderCode(text, language)),
    [text, language],
  );
  const section = useRef<HTMLElement>(null);
  const reached = useRef<Lines>(null);
  useLayoutEffect(() => {
    const box = section.current;
    const range = box && lines && linesIn(box, lines);
    if (!range) return;
    // Once, so that the reader can go elsewhere while the file changes.
    if (reached.current !== lines) scrollToShow(box, range);
    reached.current = lines;
    return markLines(range);
  }, [html, text, lines]);
  return (
    <section
      ref={section}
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
