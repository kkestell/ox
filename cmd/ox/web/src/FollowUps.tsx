import { Ellipsis } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { AttachButton, Attachments } from "./Attachments.tsx";
import { type Attachment, byteCount, pastedImages, readImages } from "./attachment.ts";
import { Button } from "./Button.tsx";
import styles from "./Composer.module.css";
import { changeFollowUp } from "./calls.ts";
import { editPatch, sendOnReturn } from "./composer.ts";
import type { Layout } from "./layout.ts";
import { Menu } from "./Menu.tsx";
import { type Point, useMenuTrigger } from "./menu.ts";
import type { FollowUp, FollowUpPatch } from "./protocol.ts";

const lost = "Follow-up is no longer queued; edits weren't sent";

function Row({ row, active, open, remove }: { row: FollowUp; active: boolean; open: () => void; remove: () => void }) {
  const [at, setAt] = useState<Element | Point>();
  const close = useCallback(() => setAt(undefined), []);
  const trigger = useMenuTrigger(active ? setAt : undefined);
  useEffect(() => {
    if (!active) close();
  }, [active, close]);
  return (
    <>
      <Button
        className={styles.followRow}
        disabled={!active}
        aria-haspopup="menu"
        {...trigger}
        onClick={(e) => setAt(e.currentTarget)}
      >
        <span>{row.text}</span>
        {!!row.images?.length && (
          <small>
            {row.images.length} {row.images.length === 1 ? "image" : "images"}
          </small>
        )}
        <Ellipsis aria-hidden />
      </Button>
      {active && at && (
        <Menu
          label="Follow-up Actions"
          at={at}
          onClose={close}
          items={[
            { label: "Edit", onSelect: open },
            { label: "Remove", onSelect: remove },
          ]}
        />
      )}
    </>
  );
}

function Editor({
  id,
  row,
  layout,
  active,
  close,
  save,
}: {
  id: string;
  row: FollowUp;
  layout: Layout;
  active: boolean;
  close: () => void;
  save: (patch: FollowUpPatch) => void;
}) {
  const [text, setText] = useState<string>();
  const [removed, setRemoved] = useState<string[]>([]);
  const [added, setAdded] = useState<Attachment[]>([]);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState<string>();
  const attach = async (files: File[]) => {
    if (!active || reading) return;
    setReading(true);
    setError(undefined);
    try {
      const images = await readImages(files, byteCount(added));
      setAdded((old) => [...old, ...images]);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setReading(false);
    }
  };
  const patch = editPatch(row, text, removed, added);
  const submit = () => {
    if (active && patch && !reading) save(patch);
  };
  return (
    <fieldset
      className={styles.followEditor}
      disabled={!active}
      aria-label="Edit follow-up"
      onKeyDown={(e) => {
        if (e.key === "Escape" && !e.nativeEvent.isComposing) {
          e.preventDefault();
          e.stopPropagation();
          close();
        }
      }}
    >
      <textarea
        aria-label="Follow-up text"
        rows={2}
        value={text ?? row.text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (sendOnReturn(layout, e.key, e.shiftKey, e.nativeEvent.isComposing)) {
            e.preventDefault();
            submit();
          }
        }}
        onPaste={(e) => {
          const files = pastedImages(e.clipboardData);
          if (files.length) {
            e.preventDefault();
            void attach(files);
          }
        }}
      />
      <Attachments
        stored={{ session: id, ids: (row.images ?? []).filter((im) => !removed.includes(im)) }}
        images={added}
        disabled={!active}
        onRemove={(key) => {
          if (row.images?.includes(key)) setRemoved((old) => [...old, key]);
          else setAdded((old) => old.filter((im) => im.key !== key));
        }}
      />
      {error && (
        <div role="alert" className={styles.error}>
          {error}
        </div>
      )}
      <div className={styles.followButtons}>
        <AttachButton disabled={reading || !active} onFiles={attach} />
        <Button onClick={close}>Cancel</Button>
        <Button variant="prominent" disabled={!active || !patch || reading} onClick={submit}>
          Save
        </Button>
      </div>
    </fieldset>
  );
}

export function FollowUps({
  id,
  rows,
  layout,
  active,
}: {
  id: string;
  rows: FollowUp[];
  layout: Layout;
  active: boolean;
}) {
  const [editing, setEditing] = useState<string>();
  const [pending, setPending] = useState<string>();
  const [error, setError] = useState<string>();
  const card = useRef<HTMLElement>(null);
  useEffect(() => {
    if (editing && !rows.some((r) => r.message_id === editing)) {
      setEditing(undefined);
      if (pending !== editing) setError(lost);
    }
  }, [rows, editing, pending]);
  async function change(row: FollowUp, patch?: FollowUpPatch) {
    setPending(row.message_id);
    setError(undefined);
    try {
      await changeFollowUp(id, row.message_id, patch);
      if (patch) setEditing(undefined);
    } catch (e) {
      const reason = (e as Error).message;
      setError(reason === "follow-up is no longer queued" && patch ? lost : reason);
    } finally {
      setPending(undefined);
    }
  }
  return (
    <>
      {error && (
        <div role="alert" className={styles.error}>
          {error}
        </div>
      )}
      {!!rows.length && (
        <section ref={card} className={`${styles.backCard} ${styles.followUps}`} aria-label="Queued for later">
          <strong>Queued for later</strong>
          <ol>
            {rows.map((row) => (
              <li key={row.message_id}>
                {editing === row.message_id ? (
                  <Editor
                    id={id}
                    row={row}
                    layout={layout}
                    active={active && !pending}
                    close={() => setEditing(undefined)}
                    save={(patch) => void change(row, patch)}
                  />
                ) : (
                  <Row
                    row={row}
                    active={active && !pending}
                    remove={() => void change(row)}
                    open={() => {
                      flushSync(() => {
                        setError(undefined);
                        setEditing(row.message_id);
                      });
                      card.current?.querySelector("textarea")?.focus();
                      card.current?.querySelector("fieldset")?.scrollIntoView({ block: "nearest" });
                    }}
                  />
                )}
              </li>
            ))}
          </ol>
        </section>
      )}
    </>
  );
}
