import { TriangleAlert } from "lucide-react";
import { Disclosure } from "./Disclosure.tsx";
import { Spinner } from "./Spinner.ts";
import { ToolOutput } from "./ToolOutput.tsx";
import styles from "./Transcript.module.css";
import { TranscriptImages } from "./TranscriptImages.tsx";
import type { ToolView } from "./toolView.ts";

export function ToolRow({
  view,
  session,
  open,
  onToggle,
}: {
  view: ToolView;
  session: string;
  open: boolean;
  onToggle: () => void;
}) {
  const { label, icon, summary, status, detail, command, output, images } = view;
  const Icon = status === "running" ? Spinner : status === "failed" ? TriangleAlert : icon;
  const title = summary ? `${label}: ${summary}` : label;
  return (
    <article className={styles.tool} aria-label={title}>
      <Disclosure
        icon={
          <span className={styles[status]} role="img" aria-label={status}>
            <Icon
              aria-hidden
              className={status === "running" ? "spin" : status === "failed" ? styles.warningIcon : undefined}
            />
          </span>
        }
        summary={
          <span className={styles.toolTitle}>
            <span>{label}</span>
            {summary && <span className={styles.toolSummary}> {summary}</span>}
            {detail && <span className={styles.toolStatus}>{detail}</span>}
          </span>
        }
        toggle={
          command || output
            ? {
                label: `${title} (${detail ?? status})`,
                summaryButton: true,
                open,
                onToggle,
                body: <ToolOutput command={command} output={output} />,
              }
            : undefined
        }
      >
        {images && <TranscriptImages images={images} session={session} label="Result image" />}
      </Disclosure>
    </article>
  );
}
