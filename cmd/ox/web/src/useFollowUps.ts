import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import { byteCount, readImages } from "./attachment.ts";
import { changeFollowUp } from "./calls.ts";
import { editPatch, type QueueChanges, queueEditor } from "./composer.ts";
import type { Layout } from "./layout.ts";
import type { FollowUp, FollowUpPatch } from "./protocol.ts";

const lost = "Follow-up is no longer queued; edits weren't sent";
type Edit = QueueChanges & { id: string; restoreFocus: () => void; reading?: boolean; error?: string };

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
      setEditing({ id: row.message_id, added: [], removed: [], restoreFocus });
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
  const update = (fn: (current: Edit) => Edit) => {
    // A file read can finish after Cancel and even after the same row reopens.
    setEditing((current) => (current && current.restoreFocus === editing?.restoreFocus ? fn(current) : current));
  };
  async function attach(files: File[]) {
    if (!editing || editing.reading || !editable) return;
    update((old) => ({ ...old, reading: true, error: undefined }));
    try {
      const images = await readImages(files, byteCount(editing.added));
      update((old) => ({ ...old, added: [...old.added, ...images], reading: false }));
    } catch (e) {
      update((old) => ({ ...old, error: (e as Error).message, reading: false }));
    }
  }
  const patch = editing && row && editPatch(row, editing.text, editing.removed, editing.added);
  const edit = editing &&
    row && {
      ...queueEditor(layout, row, editing),
      id: editing.id,
      number: index + 1,
      session,
      editor,
      error: editing.error,
      reading: editing.reading,
      disabled: !editable,
      cancel: pending ? undefined : close,
      save: editable && !editing.reading && patch ? () => void change(row, patch) : undefined,
      onEdit: (text: string) => update((old) => ({ ...old, text })),
      onFiles: attach,
      onRemove: (key: string) =>
        update((old) =>
          row.images?.includes(key)
            ? { ...old, removed: [...old.removed, key] }
            : { ...old, added: old.added.filter((image) => image.key !== key) },
        ),
    };
  return { rows, edit, editable, removable, error, open, remove: (row: FollowUp) => void change(row) };
}

export type Queue = ReturnType<typeof useFollowUps>;
export type QueueEditor = NonNullable<Queue["edit"]>;
