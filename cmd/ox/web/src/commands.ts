import type { Catalog, Skill } from "./protocol.ts";

type Commands = Readonly<Catalog["commands"]>;
export type CommandMatch = Skill & { key: string; range: [number, number] };
type Section = { label: "Commands" | "Skills"; options: CommandMatch[] };

export function slashToken(text: string): string | undefined {
  return /^\/[^\s]*$/.test(text) ? text.slice(1).toLowerCase() : undefined;
}

export function matchingCommands(query: string, commands: Commands, skills: readonly Skill[]): Section[] {
  function section(label: Section["label"], entries: readonly Skill[]): Section {
    return {
      label,
      options: entries.flatMap((entry) => {
        const start = entry.name.toLowerCase().indexOf(query);
        return start < 0 ? [] : [{ ...entry, key: `${label}-${entry.name}`, range: [start, start + query.length] }];
      }),
    };
  }
  return [section("Commands", commands), section("Skills", skills)].filter(({ options }) => options.length);
}

export function commandToken(text: string, commands: Commands, skills: readonly Skill[]) {
  const name = /^\/(\S+)/.exec(text)?.[1];
  if (!name) return;
  if (commands.some((entry) => entry.name === name)) return { kind: "command", text: `/${name}` } as const;
  if (skills.some((entry) => entry.name === name)) return { kind: "skill", text: `/${name}` } as const;
  return undefined;
}

export function selectedCommand(options: readonly CommandMatch[], key?: string) {
  return options.find((option) => option.key === key) ?? options[0];
}
export function moveCommand(options: readonly CommandMatch[], selected: CommandMatch, step: number) {
  return options[(options.indexOf(selected) + step + options.length) % options.length];
}
