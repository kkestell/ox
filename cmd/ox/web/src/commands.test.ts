import { expect, it } from "vitest";
import { commandToken, matchingCommands, moveCommand, selectedCommand, slashToken } from "./commands.ts";

const commands = [
  { name: "clear", description: "Start fresh model context" },
  { name: "compact", description: "Compact the current conversation" },
];
const skills = [{ name: "Cleanup", description: "Clean up", argument_hint: "<file>" }];

it("opens only for a whole slash query, and matches anywhere in each section's names", () => {
  for (const text of ["text /", "/clear ", "/clear\n", "hello", " /", "/a b"]) expect(slashToken(text)).toBeUndefined();
  expect(slashToken("/")).toBe("");
  expect(matchingCommands(slashToken("/EA")!, commands, skills)).toEqual([
    { label: "Commands", options: [{ ...commands[0], key: "Commands-clear", range: [2, 4] }] },
    { label: "Skills", options: [{ ...skills[0], key: "Skills-Cleanup", range: [2, 4] }] },
  ]);
  expect(matchingCommands("", commands, [])[0].options.map((o) => o.name)).toEqual(["clear", "compact"]);
  expect(matchingCommands("missing", commands, skills)).toEqual([]);
});

it("draws only a complete, leading catalog name, with or without arguments", () => {
  expect(commandToken("/clear", commands, skills)).toEqual({ kind: "command", text: "/clear" });
  expect(commandToken("/Cleanup\nnotes", commands, skills)).toEqual({ kind: "skill", text: "/Cleanup" });
  for (const text of ["/clearer", "/cle", "/cleanup", " /clear", "text /clear"]) {
    expect(commandToken(text, commands, skills)).toBeUndefined();
  }
});

it("keeps the highlighted option across groups and wraps in either direction", () => {
  const options = matchingCommands("", commands, [commands[0]]).flatMap((group) => group.options);
  expect(selectedCommand(options, "Skills-clear")).toBe(options[2]);
  expect(selectedCommand(options, "missing")).toBe(options[0]);
  expect(moveCommand(options, options[0], -1)).toBe(options[2]);
  expect(moveCommand(options, options[2], 1)).toBe(options[0]);
});
