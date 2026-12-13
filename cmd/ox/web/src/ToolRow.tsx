import { TriangleAlert } from "lucide-react";
import type { ClipboardEvent } from "react";
import { Disclosure } from "./Disclosure.tsx";
import { Spinner } from "./Spinner.ts";
import { ToolOutput } from "./ToolOutput.tsx";
import styles from "./Transcript.module.css";
import { TranscriptImages } from "./TranscriptImages.tsx";
import { summaryText } from "./toolInput.ts";
import type { ToolView } from "./toolView.ts";

function copyPath(event: ClipboardEvent<HTMLSpanElement>) {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed) return;
  const range = selection.getRangeAt(0);
  if (!event.currentTarget.contains(range.commonAncestorContainer)) return;
  // Native copying inserts a line break between the folder and the file name.
  event.clipboardData.setData("text/plain", range.toString());
  event.preventDefault();
}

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
  const text = summary && summaryText(summary);
  const title = text ? `${label}: ${text}` : label;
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
            {summary?.kind === "path" ? (
              <span className={`${styles.toolSummary} ${styles.toolPath}`} onCopy={copyPath}>
                {summary.folder && <span>{summary.folder.slice(0, -1)}</span>}
                <span>
                  {summary.folder && "/"}
                  {summary.name}
                </span>
              </span>
            ) : (
              text && <span className={styles.toolSummary}>{text}</span>
            )}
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
