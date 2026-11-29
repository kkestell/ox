import type { Defaults, Harness, Option } from "./protocol";

// SavedDraft is a new-session draft as the page keeps it across a reload:
// the prompt typed so far and the settings the user chose. choice is absent
// while the draft follows oxd's defaults.
export type SavedDraft = { workspace_id: string; text: string; choice?: Defaults; worktree: boolean };

export const draftsKey = "ox.drafts";

const isString = (value: unknown): value is string => typeof value === "string";

function parseChoice(value: unknown): Defaults | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { harness, model, effort, permission_mode } = value as Record<string, unknown>;
  if (![harness, model, effort, permission_mode].every(isString)) return undefined;
  return { harness, model, effort, permission_mode } as Defaults;
}

// parseDrafts reads the stored drafts, keeping each well-formed one and
// dropping the rest. A malformed choice is dropped, so its draft follows the
// defaults.
export function parseDrafts(raw: string | null): SavedDraft[] {
  let value: unknown;
  try {
    value = JSON.parse(raw ?? "[]");
  } catch {
    return [];
  }
  if (!Array.isArray(value)) return [];
  const drafts: SavedDraft[] = [];
  for (const item of value) {
    if (typeof item !== "object" || item === null) continue;
    const { workspace_id, text, choice, worktree } = item as Record<string, unknown>;
    if (!isString(workspace_id) || !isString(text) || typeof worktree !== "boolean") continue;
    drafts.push({ workspace_id, text, choice: parseChoice(choice), worktree });
  }
  return drafts;
}

// offered is whether the catalog offers every setting of choice. A model with
// no effort levels takes an empty effort.
export function offered(choice: Defaults, harnesses: Record<string, Harness>, modes: Option[]): boolean {
  const model = harnesses[choice.harness]?.models.find((m) => m.id === choice.model);
  return (
    model !== undefined &&
    (model.efforts.length === 0 ? choice.effort === "" : model.efforts.some((e) => e.id === choice.effort)) &&
    modes.some((m) => m.id === choice.permission_mode)
  );
}
