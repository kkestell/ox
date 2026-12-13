import { storedKeys } from "./attachment.ts";
import { type Editor, type LoadImages, nonblank } from "./composer.ts";
import type { Defaults } from "./protocol.ts";

export type NewSessionForm = Defaults & { workspace_id: string; worktree: boolean };
export type Draft = Editor & { readonly id: string; readonly form: NewSessionForm; readonly creating?: boolean };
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
export const draftsKey = "ox.drafts";

export function encodeDrafts(drafts: Drafts) {
  return JSON.stringify(
    Array.from(drafts.values())
      .filter(nonblank)
      .map(({ id, form, text, items }) => ({ id, form, text, images: storedKeys(items) })),
  );
}
export function decodeDrafts(saved: string | null, load: LoadImages): Drafts {
  const drafts = new Map<string, Draft>();
  let entries: unknown;
  try {
    entries = JSON.parse(saved ?? "[]");
  } catch {
    return drafts;
  }
  if (!Array.isArray(entries)) return drafts;
  for (const item of entries) {
    if (!item || typeof item.id !== "string" || !item.id || typeof item.text !== "string" || !item.form) continue;
    const { workspace_id, harness, model, effort, permission_mode, worktree } = item.form;
    if (
      ![workspace_id, harness, model, effort, permission_mode].every((s) => typeof s === "string") ||
      typeof worktree !== "boolean"
    )
      continue;
    const draft = {
      id: item.id,
      form: { workspace_id, harness, model, effort, permission_mode, worktree },
      text: item.text,
      items: load(item.images),
    };
    if (nonblank(draft)) drafts.set(draft.id, draft);
  }
  return drafts;
}
