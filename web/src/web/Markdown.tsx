import { memo, useMemo, useRef } from "react";
import { classNames } from "./classNames";
import { useFiles } from "./FileLinks";
import {
  type Block,
  pathsIn,
  type Preview,
  preview,
  renderMarkdown,
} from "./markdownPreview";
import styles from "./Markdown.module.css";
import syntax from "./Syntax.module.css";

/**
 * A finished block never changes, so React compares its HTML by identity and
 * leaves its DOM alone.
 */
const BlockHtml = memo(function BlockHtml({ block }: { block: Block }) {
  // markdownPreview.ts escapes raw HTML and allows only safe links.
  return <div className={styles.block} dangerouslySetInnerHTML={block.html} />;
});

/**
 * Blocks in order. The finished ones come as one array that stays the same
 * while nothing finishes, so a chunk passes over them without a look.
 */
const Blocks = memo(function Blocks({ blocks }: { blocks: readonly Block[] }) {
  return blocks.map((block) => <BlockHtml key={block.start} block={block} />);
});

const noBlocks: readonly Block[] = [];
const noPaths: readonly string[] = [];

/**
 * Agent or thinking text as Markdown. While `streaming`, each change renders
 * only the open tail, which works because a streaming entry's text only grows
 * at its end. Once it stops streaming, the text renders whole, with links to
 * the files it names.
 */
export const Markdown = memo(function Markdown({
  text,
  streaming,
  className,
}: {
  text: string;
  streaming: boolean;
  className?: string | undefined;
}) {
  const last = useRef<Preview>(undefined);
  const paths = useMemo(
    () => (streaming ? noPaths : pathsIn(text)),
    [text, streaming],
  );
  const files = useFiles(paths);
  let finished: readonly Block[];
  let open = noBlocks;
  if (streaming) {
    last.current = preview(text, last.current);
    ({ finished, open } = last.current);
  } else {
    last.current = undefined;
    finished = [renderMarkdown(text, files)];
  }
  return (
    <div className={classNames(styles.markdown, syntax.syntax, className)}>
      <Blocks blocks={finished} />
      <Blocks blocks={open} />
    </div>
  );
});
