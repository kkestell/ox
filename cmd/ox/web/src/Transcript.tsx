import { memo } from "react";
import { type Block, renderRow } from "./markdown.ts";
import styles from "./Transcript.module.css";
import type { Transcript as Projection, TranscriptRow } from "./transcript.ts";

const Row = memo(function Row({ row }: { row: TranscriptRow }) {
  // biome-ignore lint/security/noDangerouslySetInnerHtml: renderRow emits only validated Markdown HTML.
  return <div className={styles[row.kind]} dangerouslySetInnerHTML={renderRow(row)} />;
});
const Finished = memo(function Finished({ rows }: { rows: readonly TranscriptRow[] }) {
  return rows.map((row) => <Row key={row.key} row={row} />);
});
const PreviewBlock = memo(function PreviewBlock({ block }: { block: Block }) {
  // biome-ignore lint/security/noDangerouslySetInnerHtml: blocks are rendered by the same Markdown parser as rows.
  return <div dangerouslySetInnerHTML={block.html} />;
});
const Blocks = memo(function Blocks({ blocks }: { blocks: readonly Block[] }) {
  return blocks.map((block) => <PreviewBlock key={block.start} block={block} />);
});
export function Transcript({ transcript: { rows, tail } }: { transcript: Projection }) {
  return (
    <section className={styles.transcript} aria-label="Transcript">
      <Finished rows={rows} />
      {tail && (
        <div key={tail.key} className={styles.reply}>
          <Blocks blocks={tail.preview.stable} />
          <Blocks blocks={tail.preview.open} />
        </div>
      )}
    </section>
  );
}
