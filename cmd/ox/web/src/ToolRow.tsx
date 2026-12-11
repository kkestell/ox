import { TriangleAlert } from "lucide-react";
import type { KeyboardEvent } from "react";
import { Disclosure } from "./Disclosure.tsx";
import { Spinner } from "./Spinner.ts";
import styles from "./Transcript.module.css";
import { TranscriptImages } from "./TranscriptImages.tsx";
import type { ToolView } from "./toolView.ts";

function scrollOutput(event: KeyboardEvent<HTMLElement>) {
  if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
  event.preventDefault();
  const output = event.currentTarget;
  output.scrollBy({ left: ((event.key === "ArrowRight" ? 1 : -1) * output.clientWidth) / 4 });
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
        {images && <TranscriptImages images={images} session={session} label="Result image" />}
      </Disclosure>
    </article>
  );
}
