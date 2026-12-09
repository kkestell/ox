import { memo, useCallback, useState } from "react";
import { type Block, renderRow } from "./markdown.ts";
import type { Catalog } from "./protocol.ts";
import { ReasoningRow } from "./ReasoningRow.tsx";
import { useOx } from "./store.ts";
import { ToolRow } from "./ToolRow.tsx";
import styles from "./Transcript.module.css";
import type { TranscriptRow } from "./transcript.ts";

type Toggle = (key: number) => void;
const Row = memo(function Row({
  row,
  open,
  onToggle,
  catalog,
}: {
  row: TranscriptRow;
  open: boolean;
  onToggle: Toggle;
  catalog?: Catalog["ox_tools"];
}) {
  if (row.kind === "tool") return <ToolRow row={row} catalog={catalog} open={open} onToggle={onToggle} />;
  if (row.kind === "reasoning") return <ReasoningRow row={row} open={open} onToggle={onToggle} />;
  // biome-ignore lint/security/noDangerouslySetInnerHtml: renderRow emits only validated Markdown HTML.
  return <div className={styles[row.kind]} dangerouslySetInnerHTML={renderRow(row)} />;
});
const Finished = memo(function Finished({
  rows,
  open,
  onToggle,
  catalog,
}: {
  rows: readonly TranscriptRow[];
  catalog?: Catalog["ox_tools"];
  open: ReadonlySet<number>;
  onToggle: Toggle;
}) {
  return rows.map((row) => (
    <Row
      key={row.key}
      row={row}
      open={open.has(row.key)}
      onToggle={onToggle}
      catalog={row.kind === "tool" ? catalog : undefined}
    />
  ));
});
const PreviewBlock = memo(function PreviewBlock({ block }: { block: Block }) {
  // biome-ignore lint/security/noDangerouslySetInnerHtml: blocks are rendered by the same Markdown parser as rows.
  return <div dangerouslySetInnerHTML={block.html} />;
});
const Blocks = memo(function Blocks({ blocks }: { blocks: readonly Block[] }) {
  return blocks.map((block) => <PreviewBlock key={block.start} block={block} />);
});
export function Transcript({ id }: { id: string }) {
  const transcript = useOx((s) => (s.load?.id === id && "transcript" in s.load ? s.load.transcript : undefined));
  const catalog = useOx((s) => s.catalog?.ox_tools);
  const [open, setOpen] = useState<ReadonlySet<number>>(() => new Set());
  const toggle = useCallback(
    (key: number) =>
      setOpen((previous) => {
        const next = new Set(previous);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        return next;
      }),
    [],
  );
  if (!transcript) return null;
  const { rows, tail } = transcript;
  return (
    <section className={styles.transcript} aria-label="Transcript">
      <Finished rows={rows} open={open} onToggle={toggle} catalog={catalog} />
      {tail?.kind === "reasoning" && <Row key={tail.key} row={tail} open={open.has(tail.key)} onToggle={toggle} />}
      {tail?.kind === "reply" && (
        <div key={tail.key} className={styles.reply}>
          <Blocks blocks={tail.preview.stable} />
          <Blocks blocks={tail.preview.open} />
        </div>
      )}
    </section>
  );
}
