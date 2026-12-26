// Completing the name of the skill a prompt runs. No DOM here.

import type { Skill } from "../shared/oxd";

/** The skills a directory has, once asked. */
export type Listed =
  | { state: "listed"; skills: readonly Skill[] }
  /** oxd couldn't tell, for the reason `message` gives. */
  | { state: "failed"; message: string };

/**
 * What the user has typed of a skill's name in a prompt that is only that: `/`
 * and the start of a name. Null for any other.
 */
export function typedName(text: string) {
  return /^\/([^\s/]*)$/.exec(text)?.[1] ?? null;
}

/** The skills whose names start with `typed`. */
export function completions(skills: readonly Skill[], typed: string) {
  const start = typed.toLowerCase();
  return skills.filter(({ name }) => name.toLowerCase().startsWith(start));
}
