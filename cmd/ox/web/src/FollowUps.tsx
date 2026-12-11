import { ChevronDown, ChevronRight, Clock, Image, Pencil, X } from "lucide-react";
import { useState } from "react";
import { AttachButton, Attachments, useImageDrop } from "./Attachments.tsx";
import { transferredFiles } from "./attachment.ts";
import { Button, IconButton } from "./Button.tsx";
import styles from "./Composer.module.css";
import { keyAction, queueView } from "./composer.ts";
import type { Layout } from "./layout.ts";
import type { FollowUp } from "./protocol.ts";
import type { Queue, QueueEditor } from "./useFollowUps.ts";

function Row({ row, number, layout, queue }: { row: FollowUp; number: number; layout: Layout; queue: Queue }) {
  const images = row.images?.length ?? 0;
  const imageCount = images > 0 ? `${images} ${images === 1 ? "image" : "images"}` : "";
  const editing = queue.edit?.id === row.message_id;
  const summary = (
    <>
      <span>{row.text}</span>
      {!!images && (
        <small role="img" aria-label={imageCount} className={styles.imageCount}>
          <Image aria-hidden />
          {images}
        </small>
      )}
      {editing && <small>Editing</small>}
    </>
  );
  const label = `Edit queued message ${number}`;
  const editButton = {
    "data-follow-edit": true,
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
        disabled={!queue.removable || editing}
        onClick={() => queue.remove(row)}
      />
    </div>
  );
}

function Editor({ edit }: { edit: QueueEditor }) {
  const drop = useImageDrop(edit.disabled ? undefined : edit.onFiles);
  return (
    <fieldset
      className={styles.followEditor}
      disabled={edit.disabled}
      aria-label="Edit follow-up"
      {...drop.handlers}
      onKeyDown={(e) => {
        if (e.key === "Escape" && !e.nativeEvent.isComposing) {
          e.preventDefault();
          e.stopPropagation();
          if (!e.repeat) edit.cancel?.();
        }
      }}
    >
      {drop.overlay}
      <textarea
        ref={edit.editor}
        aria-label="Follow-up text"
        rows={2}
        value={edit.text}
        onChange={(e) => edit.onEdit(e.target.value)}
        onKeyDown={(e) => {
          if (keyAction("desktop", e.nativeEvent, "send")) {
            e.preventDefault();
            edit.save?.();
          }
        }}
        onPaste={(e) => {
          const files = transferredFiles(e.clipboardData);
          if (files.length) {
            e.preventDefault();
            void edit.onFiles(files);
          }
        }}
      />
      <Attachments
        stored={{ session: edit.session, ids: edit.storedIds }}
        items={edit.items}
        disabled={edit.disabled}
        onRemove={edit.onRemove}
      />
      {edit.budgetError && (
        <div role="alert" className={styles.error}>
          {edit.budgetError}
        </div>
      )}
      <div className={styles.followButtons}>
        <AttachButton disabled={edit.disabled} onFiles={edit.onFiles} />
        <small>esc</small>
        <Button onClick={edit.cancel}>Cancel</Button>
        <small>↵</small>
        <Button variant="prominent" disabled={!edit.save} onClick={edit.save}>
          Save
        </Button>
      </div>
    </fieldset>
  );
}

export function FollowUps({ queue, layout }: { queue: Queue; layout: Layout }) {
  const { rows, edit, error } = queue;
  const [expanded, setExpanded] = useState(false);
  const view = queueView(rows, expanded, !!edit);
  if (expanded && view === "rows" && !edit) setExpanded(false);
  const heading = (
    <>
      <Clock aria-hidden /> Queued · {rows.length}
      {layout === "desktop" && view !== "collapsed" && " · each sends as its own turn when this one ends"}
    </>
  );
  return (
    <>
      {error && (
        <div role="alert" className={styles.error}>
          {error}
        </div>
      )}
      {!!rows.length && (
        <section className={styles.followUps} aria-label="Queued for later">
          {view === "rows" ? (
            <div className={styles.followHeading}>{heading}</div>
          ) : (
            <Button className={styles.followHeading} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
              {heading}
              {expanded ? <ChevronDown aria-hidden /> : <ChevronRight aria-hidden />}
            </Button>
          )}
          {view !== "collapsed" && (
            <ol>
              {rows.map((row, index) => (
                <li key={row.message_id} aria-current={edit?.id === row.message_id ? true : undefined}>
                  <small>{index + 1}</small>
                  {edit?.id === row.message_id && edit.placement === "row" ? (
                    <Editor edit={edit} />
                  ) : (
                    <Row row={row} number={index + 1} layout={layout} queue={queue} />
                  )}
                </li>
              ))}
            </ol>
          )}
          {edit?.placement === "box" && (
            <div className={styles.editBar}>
              <span>Editing queued message {edit.number}</span>
              <Button onClick={edit.cancel} disabled={!edit.cancel}>
                Cancel
              </Button>
            </div>
          )}
        </section>
      )}
    </>
  );
}
