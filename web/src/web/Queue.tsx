import { Image, Pencil, X } from "lucide-react";
import type { SessionId } from "./session";
import { IconButton } from "./Button";
import styles from "./Queue.module.css";
import { store, useStore, useWaiting } from "./store";

/**
 * The prompts that each wait to begin a turn, in order, and whether a failed
 * turn holds them. One is edited at a time, in the composer.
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
  if (queue.length === 0) return null;
  return (
    <>
      <ol className={styles.list} aria-label="Queued prompts">
        {queue.map((prompt, index) => {
          const { text, images } = prompt.message;
          const name = `Queued Prompt ${index + 1}`;
          const count = `${images.length} ${images.length === 1 ? "image" : "images"}`;
          return (
            <li
              key={prompt.id}
              className={styles.row}
              aria-current={prompt.id === editing}
            >
              <span className={styles.number}>{index + 1}</span>
              <span className={styles.text}>{text}</span>
              {images.length > 0 && (
                <span className={styles.images} title={count}>
                  <Image role="img" aria-label={count} />
                  <span aria-hidden>{images.length}</span>
                </span>
              )}
              <IconButton
                icon={Pencil}
                label={`Edit ${name}`}
                disabled={!linked || editing !== undefined}
                onClick={() => void store.editPrompt(session, prompt)}
              />
              <IconButton
                icon={X}
                label={`Remove ${name}`}
                disabled={!linked || prompt.id === editing}
                onClick={() => void store.removePrompt(session, prompt.id)}
              />
            </li>
          );
        })}
      </ol>
      {held && (
        <p role="status" className={styles.held}>
          The last turn failed, so the queue is held. Send a prompt to continue
          it.
        </p>
      )}
    </>
  );
}
