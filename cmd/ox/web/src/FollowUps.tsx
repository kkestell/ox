import { ChevronDown, ChevronRight, Image, Pencil, X } from "lucide-react";
import { useState } from "react";
import { Button, IconButton } from "./Button.tsx";
import styles from "./Composer.module.css";
import { queueView } from "./composer.ts";
import type { Layout } from "./layout.ts";
import type { FollowUp } from "./protocol.ts";
import type { Queue } from "./useFollowUps.ts";

function Row({ row, number, layout, queue }: { row: FollowUp; number: number; layout: Layout; queue: Queue }) {
  const images = row.images?.length ?? 0;
  const imageCount = images > 0 ? `${images} ${images === 1 ? "image" : "images"}` : "";
  const summary = (
    <>
      <span>{row.text}</span>
      {!!images && (
        <small role="img" aria-label={imageCount} className={styles.imageCount}>
          <Image aria-hidden />
          {images}
        </small>
      )}
    </>
  );
  const label = `Edit queued message ${number}`;
  const editButton = {
    disabled: !queue.editable || !!queue.edit,
    onClick: (e: React.MouseEvent<HTMLButtonElement>) => queue.open(row, e.currentTarget),
  };
  return (
    <div className={styles.followRow}>
      {layout === "phone" ? (
        <Button
          className={styles.followSummary}
          aria-label={`${label}: ${[row.text, imageCount].filter(Boolean).join(", ")}`}
          {...editButton}
        >
          {summary}
        </Button>
      ) : (
        <>
          <div className={styles.followSummary}>{summary}</div>
          <IconButton label={label} icon={Pencil} {...editButton} />
        </>
      )}
      <IconButton
        label={`Remove queued message ${number}`}
        icon={X}
        disabled={!queue.removable}
        onClick={() => queue.remove(row)}
      />
    </div>
  );
}

export function FollowUps({ queue, layout }: { queue: Queue; layout: Layout }) {
  const { rows, edit, error } = queue;
  const [expanded, setExpanded] = useState(false);
  const view = queueView(rows, expanded, !!edit);
  if (expanded && view === "rows" && !edit) setExpanded(false);
  return (
    <>
      {error && (
        <div role="alert" className={styles.error}>
          {error}
        </div>
      )}
      {!!rows.length && (
        <section className={styles.followUps} aria-label="Queued for later" hidden={!!edit && rows.length === 1}>
          {view !== "rows" && (
            <Button className={styles.followHeading} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
              {rows.length} queued messages
              {expanded ? <ChevronDown aria-hidden /> : <ChevronRight aria-hidden />}
            </Button>
          )}
          {view !== "collapsed" && (
            <ol>
              {rows.map((row, index) => (
                <li key={row.message_id} hidden={edit?.id === row.message_id}>
                  <small>{index + 1}</small>
                  <Row row={row} number={index + 1} layout={layout} queue={queue} />
                </li>
              ))}
            </ol>
          )}
        </section>
      )}
    </>
  );
}
