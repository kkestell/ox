import { Brain } from "lucide-react";
import { classNames } from "./classNames.ts";
import { Disclosure } from "./Disclosure.tsx";
import type { FileLinks } from "./files.ts";
import markdown from "./Markdown.module.css";
import { renderRow } from "./markdown.ts";
import styles from "./Transcript.module.css";
import type { ReasoningRow as Row } from "./transcript.ts";
import { useLineFit } from "./useLineFit.ts";

export function ReasoningRow({
  row,
  links,
  open,
  onToggle,
}: {
  row: Row;
  links?: FileLinks;
  open: boolean;
  onToggle: (key: number) => void;
}) {
  const lines = row.text.split(/\r\n|[\r\n]/).filter((line) => line.trim());
  const summary = lines[0] ?? "";
  const { column, measure, fits } = useLineFit(summary);
  if (!summary) return null;
  const expandable = lines.length > 1 || !fits;
  const expanded = expandable && open;
  return (
    <article className={styles.reasoning} aria-label={summary}>
      <span aria-hidden="true" className={styles.measurement}>
        <span ref={measure} data-summary={summary} />
      </span>
      <Disclosure
        icon={<Brain aria-hidden="true" />}
        summary={expanded ? null : summary}
        contentRef={column}
        toggle={
          expandable
            ? {
                label: "Reasoning",
                open: expanded,
                onToggle: () => onToggle(row.key),
                body: expanded ? (
                  <div
                    className={classNames(styles.reasoningBody, markdown.markdown)}
                    // biome-ignore lint/security/noDangerouslySetInnerHtml: renderRow emits only validated Markdown HTML.
                    dangerouslySetInnerHTML={renderRow(row, links)}
                  />
                ) : null,
              }
            : undefined
        }
      />
    </article>
  );
}
