import type { Skill } from "./protocol.ts";

export type Command = Skill;
export function slashToken(text: string): string | undefined {
  return /^\/[^\s]*$/.test(text) ? text.slice(1).toLowerCase() : undefined;
}
export function matchingCommands(
  token: string | undefined,
  commands: readonly Command[],
  skills: readonly Skill[],
  capable: boolean,
): Command[] {
  if (token === undefined) return [];
  return [...commands, ...(capable ? skills : [])].filter((command) => command.name.toLowerCase().startsWith(token));
}
export const insertCommand = (command: Command) => `/${command.name} `;
export function selectedCommand(options: readonly Command[], name?: string): Command | undefined {
  return options.find((option) => option.name === name) ?? options[0];
}
export function moveCommand(options: readonly Command[], name: string | undefined, step: number): Command | undefined {
  if (!options.length) return;
  const current = options.indexOf(selectedCommand(options, name)!);
  return options[(current + step + options.length) % options.length];
}
