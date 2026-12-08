// The skill menu's completion, the port of OxKit's SkillCompletion.swift.
import type { Skill } from "./protocol";

// slashCommand is how Claude names a skill: /ox:<name>.
export const slashCommand = (skill: Skill) => `/ox:${skill.name}`;

// command is the draft that runs a skill: its slash command and a space for
// its arguments.
export const command = (skill: Skill) => `${slashCommand(skill)} `;

// slashToken is what follows the slash while the whole draft is a slash and a
// token without whitespace, and undefined otherwise.
export function slashToken(draft: string): string | undefined {
  if (!draft.startsWith("/")) return undefined;
  const token = draft.slice(1);
  return /\s/.test(token) ? undefined : token;
}

// matchingSkills are the skills a draft's slash token completes to, in the
// order given: those whose ox:<name> or <name> starts with the token, ignoring
// case. A draft that is not a slash token matches none.
export function matchingSkills(draft: string, skills: Skill[]): Skill[] {
  const token = slashToken(draft)?.toLowerCase();
  if (token === undefined) return [];
  return skills.filter(
    (s) => s.name.toLowerCase().startsWith(token) || slashCommand(s).slice(1).toLowerCase().startsWith(token),
  );
}
