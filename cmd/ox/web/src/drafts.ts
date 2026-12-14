import { storedKeys } from "./attachment.ts";
import { type Editor, type LoadImages, nonblank } from "./composer.ts";
import type { Defaults } from "./protocol.ts";

export type NewSessionForm = Defaults & { workspace_id: string; worktree: boolean };
export type Draft = Editor & {
  readonly id: string;
  readonly created: number;
  readonly form: NewSessionForm;
  readonly creating?: boolean;
};
export type Drafts = ReadonlyMap<string, Draft>;
export const temporaryDraft = (draft: Draft) => !nonblank(draft) && !draft.reading?.size;
export type Target = { readonly kind: "draft" | "session"; readonly id: string };
export type Probe = { readonly id: string; readonly workspace_id: string } & (
  | { readonly status: "loading" }
  | { readonly status: "loaded"; readonly repository: boolean }
  | { readonly status: "failed"; readonly error: string }
);
// Match firstLine in internal/server/title.go, including Go's Unicode whitespace and rune limit.
export function draftTitle(draft: Draft) {
  const line = draft.text.match(/\P{White_Space}(?:[^\n]*\P{White_Space})?/u)?.[0];
  if (!line) return "New Session";
  const runes = Array.from(line);
  if (runes.length <= 48) return line;
  const prefix = runes.slice(0, 47).join("");
  return `${prefix.replace(/\p{White_Space}+$/u, "")}…`;
}

export function storedDraft(draft: Draft) {
  const { created, form, text, items } = draft;
  return nonblank(draft) ? { created, form, text, images: storedKeys(items) } : undefined;
}

export function decodeDraft(id: string, saved: string | null, load: LoadImages): Draft | undefined {
  let entry: {
    created?: unknown;
    form?: Partial<Record<keyof NewSessionForm, unknown>>;
    text?: unknown;
    images?: unknown;
  } | null;
  try {
    entry = JSON.parse(saved ?? "null");
  } catch {
    return;
  }
  if (
    !id ||
    typeof entry?.text !== "string" ||
    typeof entry.created !== "number" ||
    !Number.isFinite(entry.created) ||
    !entry.form
  )
    return;
  const { workspace_id, harness, model, effort, permission_mode, worktree } = entry.form;
  if (
    typeof workspace_id !== "string" ||
    typeof harness !== "string" ||
    typeof model !== "string" ||
    typeof effort !== "string" ||
    typeof permission_mode !== "string" ||
    typeof worktree !== "boolean"
  )
    return;
  const draft = {
    id,
    created: entry.created,
    form: { workspace_id, harness, model, effort, permission_mode, worktree },
    text: entry.text,
    items: load(entry.images),
  };
  return nonblank(draft) ? draft : undefined;
}
