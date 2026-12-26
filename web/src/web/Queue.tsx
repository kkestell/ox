import { ChevronDown, ChevronRight, Image, X } from "lucide-react";
import { useState } from "react";
import type { SessionId } from "./session";
import { IconButton } from "./Button";
import styles from "./Queue.module.css";
import { store, useStore, useWaiting } from "./store";

/** The most prompts that show without the user opening the list. */
const mostShown = 3;

/**
 * The prompts that each wait to begin a turn, in order, and whether a failed
 * turn holds them. The one being edited is in the composer instead.
 */
export function Queue({ session }: { session: SessionId }) {
  const queue = useWaiting(session).filter(({ queued }) => queued);
  const linked = useStore((state) => state.link === "open");
  const editing = useStore((state) => state.editing.get(session)?.prompt);
  const held = useStore(({ server }) => {
    const last =
      server?.watched?.id === session ? server.watched.entries.at(-1) : null;
    return last?.kind === "error" && last.ends === true;
  });
  const [opened, setOpened] = useState(false);
  if (queue.every(({ id }) => id === editing)) return null;
  const collapses = queue.length > mostShown && editing === undefined;
  const Chevron = opened ? ChevronDown : ChevronRight;
  return (
    <div className={styles.queue}>
      {collapses && (
        <button
          type="button"
          className={styles.toggle}
          aria-expanded={opened}
          onClick={() => setOpened(!opened)}
        >
          {queue.length} queued prompts
          <Chevron aria-hidden />
        </button>
      )}
      {(!collapses || opened) && (
        <ol className={styles.list} aria-label="Queued prompts">
          {queue.map((prompt, index) => {
            if (prompt.id === editing) return null;
            const { text, images } = prompt.message;
            const name = `Queued Prompt ${index + 1}`;
            const count = `${images.length} ${images.length === 1 ? "image" : "images"}`;
            return (
              <li key={prompt.id} className={styles.row}>
                <span className={styles.number}>{index + 1}</span>
                <button
                  type="button"
                  className={styles.prompt}
                  title="Edit"
                  aria-label={`Edit ${name}: ${[text, images.length > 0 && count].filter(Boolean).join(", ")}`}
                  disabled={!linked || editing !== undefined}
                  onClick={() => void store.editPrompt(session, prompt)}
                >
                  <span className={styles.text}>{text}</span>
                  {images.length > 0 && (
                    <span className={styles.images}>
                      <Image aria-hidden />
                      {images.length}
                    </span>
                  )}
                </button>
                <IconButton
                  icon={X}
                  label={`Remove ${name}`}
                  disabled={!linked}
                  onClick={() => void store.removePrompt(session, prompt.id)}
                />
              </li>
            );
          })}
        </ol>
      )}
      {held && (
        <p role="status" className={styles.held}>
          The last turn failed, so the queue is held. Send a prompt to continue
          it.
        </p>
      )}
    </div>
  );
}
