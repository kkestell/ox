import type { KeyboardEvent } from "react";
import styles from "./Transcript.module.css";

function scrollOutput(event: KeyboardEvent<HTMLElement>) {
  if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
  event.preventDefault();
  const output = event.currentTarget;
  output.scrollBy({ left: ((event.key === "ArrowRight" ? 1 : -1) * output.clientWidth) / 4 });
}

export function ToolOutput({ command, output }: { command?: string; output?: string }) {
  return (
    <div className={styles.toolBody}>
      {command && <pre className={styles.command}>{command}</pre>}
      {output && (
        <section
          className={styles.output}
          aria-label={command ? "Command output" : "Tool output"}
          // biome-ignore lint/a11y/noNoninteractiveTabindex: the horizontally scrollable output must be keyboard accessible.
          tabIndex={0}
          onKeyDown={scrollOutput}
        >
          <pre>{output}</pre>
        </section>
      )}
    </div>
  );
}
