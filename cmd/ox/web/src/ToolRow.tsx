import { TriangleAlert } from "lucide-react";
import type { KeyboardEvent } from "react";
import { Disclosure } from "./Disclosure.tsx";
import { Spinner } from "./Spinner.ts";
import styles from "./Transcript.module.css";
import { TranscriptImages } from "./TranscriptImages.tsx";
import type { presentTool } from "./toolInput.ts";
import type { ToolRow as Row } from "./transcript.ts";

function scrollOutput(event: KeyboardEvent<HTMLElement>) {
  if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
  event.preventDefault();
  const output = event.currentTarget;
  output.scrollBy({ left: ((event.key === "ArrowRight" ? 1 : -1) * output.clientWidth) / 4 });
}

export function ToolRow({
  row,
  session,
  presentation,
  open,
  onToggle,
  waiting,
}: {
  row: Row;
  waiting: boolean;
  session: string;
  presentation: ReturnType<typeof presentTool>;
  open: boolean;
  onToggle: (key: number) => void;
}) {
  const { label, icon, summary } = presentation;
  const { call } = row;
  const status = call.kind === "active" ? (waiting ? "waiting" : "running") : call.kind;
  const Icon = status === "running" ? Spinner : status === "failed" ? TriangleAlert : icon;
  const command = row.input.command;
  const output = call.kind === "done" || call.kind === "failed" ? call.output : undefined;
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
          </span>
        }
        toggle={
          command || output
            ? {
                label: `${title} (${status})`,
                summaryButton: true,
                open,
                onToggle: () => onToggle(row.key),
                body: (
                  <div className={styles.shellBody}>
                    {command && <pre className={styles.command}>{command}</pre>}
                    {output && (
                      <section
                        className={styles.output}
                        aria-label="Command output"
                        // biome-ignore lint/a11y/noNoninteractiveTabindex: the horizontally scrollable output must be keyboard accessible.
                        tabIndex={0}
                        onKeyDown={scrollOutput}
                      >
                        <pre>{output}</pre>
                      </section>
                    )}
                  </div>
                ),
              }
            : undefined
        }
      >
        {"images" in call && call.images && (
          <TranscriptImages images={call.images} session={session} label="Result image" />
        )}
      </Disclosure>
    </article>
  );
}
