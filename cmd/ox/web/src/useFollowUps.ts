import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { byteCount, isImage, localId, maxImageBytes, readImages, storedImageURL, tooLarge } from "./attachment.ts";
import { changeFollowUp } from "./calls.ts";
import { editPatch, type QueueChanges, queueEditor } from "./composer.ts";
import type { Layout } from "./layout.ts";
import type { FollowUp, FollowUpPatch } from "./protocol.ts";

const lost = "Follow-up is no longer queued; edits weren't sent";
const sizeError = "Could not check queued image size";
type Edit = QueueChanges & {
  id: string;
  restoreFocus: () => void;
  batches: File[][];
  sizes: ReadonlyMap<string, number | null>;
};

// An immutable retained ID has a size, needs a fetch, or could not be read.
function budget(edit: Edit, retained: string[]): number | string | null {
  let used = byteCount(edit.items);
  for (const id of retained) {
    const size = edit.sizes.get(id);
    if (size === undefined) return id;
    if (size === null) return null;
    used += size;
  }
  return used;
}

async function retainedSize(url: string, signal: AbortSignal) {
  try {
    const response = await fetch(url, { signal });
    return response.ok ? (await response.blob()).size : null;
  } catch {
    return null;
  }
}

export function useFollowUps(session: string, rows: FollowUp[], layout: Layout, active: boolean, waiting: boolean) {
  const [editing, setEditing] = useState<Edit>();
  const [pending, setPending] = useState<string>();
  const [error, setError] = useState<string>();
  const editor = useRef<HTMLTextAreaElement>(null);
  const index = rows.findIndex((row) => row.message_id === editing?.id);
  const row = rows[index];
  if (editing && !row) {
    setEditing(undefined);
    if (pending !== editing.id) setError(lost);
  }
  const removable = active && !pending;
  // Phone edits borrow the message box. Removing a row doesn't need it.
  const editable = removable && !(layout === "phone" && waiting);
  function open(row: FollowUp, trigger?: HTMLButtonElement) {
    if (!editable || editing) return false;
    const focused = document.activeElement;
    const item = trigger?.closest("li");
    // The desktop edit button remounts. A tap need not focus the phone button on WebKit.
    const restoreFocus = () => {
      const target = item ? item.querySelector("[data-follow-edit]") : focused;
      if (target instanceof HTMLElement && target.isConnected) target.focus();
    };
    flushSync(() => {
      setError(undefined);
      setEditing({ id: row.message_id, items: [], removed: [], batches: [], sizes: new Map(), restoreFocus });
    });
    editor.current?.focus();
    editor.current?.closest("fieldset")?.scrollIntoView({ block: "nearest" });
    return true;
  }
  function close() {
    flushSync(() => {
      setEditing(undefined);
      setPending(undefined);
    });
    editing?.restoreFocus();
  }
  async function change(row: FollowUp, patch?: FollowUpPatch) {
    setPending(row.message_id);
    setError(undefined);
    try {
      await changeFollowUp(session, row.message_id, patch);
      if (patch) close();
      else setPending(undefined);
    } catch (e) {
      const reason = (e as Error).message;
      setError(reason === "follow-up is no longer queued" && patch ? lost : reason);
      setPending(undefined);
    }
  }
  const update = (fn: (current: Edit) => Edit) => setEditing((current) => current && fn(current));
  const view = editing && row && queueEditor(layout, row, editing);
  const batch = editing?.batches[0];
  const added = editing?.items.filter(isImage) ?? [];
  // A text/removal-only patch cannot increase the row's size.
  const used = editing && view && (batch || added.length) ? budget(editing, view.storedIds) : 0;
  const missing = typeof used === "string" ? used : undefined;
  useEffect(() => {
    if (!missing) return;
    const controller = new AbortController();
    void retainedSize(storedImageURL(session, missing), controller.signal).then((size) => {
      if (!controller.signal.aborted)
        setEditing((old) => old && { ...old, sizes: new Map(old.sizes).set(missing, size) });
    });
    return () => controller.abort();
  }, [missing, session]);
  useEffect(() => {
    if (!batch || typeof used === "string") return;
    let current = true;
    const result =
      used === null
        ? Promise.resolve(batch.map(({ name }) => ({ key: localId(), name, reason: sizeError })))
        : readImages(batch, used);
    void result.then((items) => {
      if (current)
        setEditing((old) =>
          old?.batches[0] === batch ? { ...old, batches: old.batches.slice(1), items: [...old.items, ...items] } : old,
        );
    });
    return () => {
      current = false;
    };
  }, [batch, used]);
  const budgetError =
    used === null ? sizeError : typeof used === "number" && used > maxImageBytes ? tooLarge : undefined;
  const patch =
    editing &&
    row &&
    !batch &&
    typeof used === "number" &&
    !budgetError &&
    editPatch(row, editing.text, editing.removed, added);
  const edit = editing &&
    row &&
    view && {
      ...view,
      id: editing.id,
      number: index + 1,
      session,
      editor,
      budgetError: added.length ? budgetError : undefined,
      disabled: !editable,
      cancel: pending ? undefined : close,
      save: editable && patch ? () => void change(row, patch) : undefined,
      onEdit: (text: string) => update((old) => ({ ...old, text })),
      onFiles: (files: File[]) => {
        if (files.length && editable)
          update((old) => ({
            ...old,
            batches: [...old.batches, files],
            sizes: new Map([...old.sizes].filter(([, size]) => size !== null)),
          }));
      },
      onRemove: (key: string) =>
        update((old) =>
          row.images?.includes(key)
            ? { ...old, removed: [...old.removed, key] }
            : { ...old, items: old.items.filter((item) => item.key !== key) },
        ),
    };
  return { rows, edit, editable, removable, error, open, remove: (row: FollowUp) => void change(row) };
}

export type Queue = ReturnType<typeof useFollowUps>;
export type QueueEditor = NonNullable<Queue["edit"]>;
