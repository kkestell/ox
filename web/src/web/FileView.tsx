import { Code, Eye, LoaderCircle, TextWrap, TriangleAlert } from "lucide-react";
import {
  type RefObject,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { mediaType } from "../shared/images";
import { IconButton } from "./Button";
import { classNames } from "./classNames";
import { EmptyState } from "./EmptyState";
import type { Lines } from "./references";
import { isImage, isMarkdown, languageOf, nameOf } from "./files";
import styles from "./FileView.module.css";
import { hitsInFile, phraseInFile } from "./find";
import { FindBar } from "./FindBar";
import { markLines } from "./highlight";
import { wraps } from "./layout";
import { Markdown } from "./Markdown";
import { renderCode, withFrontMatter } from "./markdownPreview";
import { highlightMatches, scrollAcross, type Shown, showsIn } from "./matches";
import { SourceLines } from "./sourceLines";
import { store, useScan, useStore } from "./store";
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

/** The button that has the lines of files wrap, or no longer. */
export function WrapToggle() {
  const wrap = useStore(wraps);
  return (
    <IconButton
      icon={TextWrap}
      label="Word Wrap"
      aria-pressed={wrap}
      onClick={() => store.toggleWrap()}
    />
  );
}

/** Whether the file at `path` shows as its source, as far as its name tells. */
export function showsSource(path: string, asSource: boolean) {
  return !isImage(path) && (asSource || !isMarkdown(path));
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
  const phone = useStore((state) => state.onePane);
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
  if (isMarkdown(path) && !asSource) return <Preview text={text} />;
  return phone ? (
    <>
      <Source path={path} text={text} lines={lines} />
      <FindBar path={path} />
    </>
  ) : (
    <>
      <FindBar path={path} />
      <Source path={path} text={text} lines={lines} />
    </>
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
  path,
  text,
  lines,
}: {
  path: string;
  text: string;
  lines: Lines | null;
}) {
  const html = useMemo(
    () =>
      text.length > mostHighlighted ? null : renderCode(text, languageOf(path)),
    [text, path],
  );
  const wrap = useStore(wraps);
  const section = useRef<HTMLElement>(null);
  const code = useRef<HTMLPreElement>(null);
  const gutter = useRef<HTMLDivElement>(null);
  const [source, setSource] = useState<SourceLines | null>(null);
  useLayoutEffect(() => {
    if (code.current) setSource(new SourceLines(code.current, text));
  }, [html, text]);
  useLayoutEffect(() => {
    const box = section.current;
    if (!box || !source) return;
    // Not in the markup, so that this sees what shows before the change.
    const { top } = box.getBoundingClientRect();
    // The browser may have rounded where the last change left its first line.
    const first = box.scrollTop > 0 ? source.at(top + 1) : null;
    const before = first === null ? 0 : Math.max(top, source.place(first).top);
    box.dataset["wrap"] = String(wrap);
    if (first !== null) box.scrollTop += source.place(first).top - before;
  }, [source, wrap]);
  const reached = useRef<Lines>(null);
  useLayoutEffect(() => {
    const box = section.current;
    const range = lines && source?.range(lines);
    if (!box || !range) return;
    // Once, so that the reader can go elsewhere while the file changes.
    if (reached.current !== lines) scrollToShow(box, range);
    reached.current = lines;
    return markLines(range);
  }, [source, lines]);
  useLayoutEffect(() => {
    if (!section.current || !gutter.current || !source) return;
    return numberLines(section.current, gutter.current, source);
  }, [source]);
  useFileMatches(path, section, gutter, source);
  return (
    <section
      ref={section}
      aria-label="Contents"
      // Focusable, so the keyboard can scroll it.
      tabIndex={0}
      className={classNames(styles.source, syntax.syntax)}
    >
      <div className={styles.text}>
        <div ref={gutter} aria-hidden className={styles.gutter}>
          <div className={styles.widest}>{source?.count}</div>
          <div />
        </div>
        {html === null ? (
          <pre ref={code}>{text}</pre>
        ) : (
          // markdownPreview.ts escapes the code.
          <pre ref={code} dangerouslySetInnerHTML={html} />
        )}
      </div>
    </section>
  );
}

/**
 * Numbers the lines of `source` in `gutter`, at the first row of each: those
 * that `box` shows and as much around them again, until what this returns is
 * called.
 */
function numberLines(box: Element, gutter: Element, source: SourceLines) {
  const numbers = gutter.lastElementChild;
  /** What is numbered, from the top of what scrolls. */
  let from = 0;
  let to = 0;
  const draw = () => {
    const { top, height } = box.getBoundingClientRect();
    const start = gutter.getBoundingClientRect().top;
    const drawn = document.createDocumentFragment();
    for (let line = source.at(top - height); line < source.count; line++) {
      const place = source.place(line);
      if (place.top > top + 2 * height) break;
      const number = document.createElement("span");
      number.textContent = String(line + 1);
      number.style.top = `${place.top - start}px`;
      drawn.append(number);
    }
    numbers?.replaceChildren(drawn);
    from = box.scrollTop - height;
    to = box.scrollTop + 2 * height;
  };
  const scrolled = () => {
    const { scrollTop, clientHeight, scrollHeight } = box;
    const end = Math.min(scrollTop + clientHeight, scrollHeight);
    if (Math.max(0, scrollTop) < from || end > to) draw();
  };
  // Its first call is for the size it has now. The gutter is as tall as the
  // text, whose lines move as they wrap.
  const resized = new ResizeObserver(draw);
  resized.observe(box);
  resized.observe(gutter);
  box.addEventListener("scroll", scrolled);
  return () => {
    resized.disconnect();
    box.removeEventListener("scroll", scrolled);
  };
}

/** Finds what the user looks for in the file at `path`, and shows it. */
function useFileMatches(
  path: string,
  section: RefObject<HTMLElement | null>,
  gutter: RefObject<HTMLElement | null>,
  source: SourceLines | null,
) {
  const find = useStore(({ find }) => (find?.path === path ? find : null));
  const text = find?.text ?? null;
  const match = find?.current ?? null;
  const answer = find?.answer ?? null;
  useLayoutEffect(() => {
    const box = section.current;
    if (text === null || !source || !box) return;
    const hits = hitsInFile(source.text, text);
    const from =
      store.state.find?.current?.entry ??
      source.at(box.getBoundingClientRect().top);
    store.settleFind({ text, hits, newest: null, error: null }, from);
  }, [text, source, section]);
  useLayoutEffect(() => {
    const box = section.current;
    const phrase = phraseInFile(store.state.find?.answer?.text ?? "");
    if (!box || !source || !match || !phrase) return;
    const range = source.matches(match.entry, phrase)[match.nth];
    if (!range) return;
    scrollAcross(box, range, gutter.current?.clientWidth);
    if (!showsIn(box, range)) scrollToShow(box, range);
  }, [match, source, section, gutter]);
  useLayoutEffect(() => {
    const box = section.current;
    const phrase = phraseInFile(answer?.text ?? "");
    if (!box || !source || !answer || !phrase) return;
    const hits = new Set(answer.hits.map(({ entry }) => entry));
    return highlightMatches(box, () => {
      const shown: Shown = { matches: [], current: undefined };
      const { top, bottom } = box.getBoundingClientRect();
      for (let line = source.at(top); line < source.count; line++) {
        if (source.place(line).top > bottom) break;
        if (!hits.has(line)) continue;
        const ranges = source.matches(line, phrase);
        shown.matches.push(...ranges);
        if (line === match?.entry) shown.current = ranges[match.nth];
      }
      return shown;
    });
  }, [answer, match, source, section]);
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
