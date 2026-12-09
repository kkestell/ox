import { expect, it } from "vitest";
import { insertCommand, matchingCommands, moveCommand, selectedCommand, slashToken } from "./commands.ts";

const commands = [{ name: "clear" }, { name: "compact" }];
const skills = [{ name: "Check", description: "Review", argument_hint: "<file>" }];
it("matches only whole slash tokens, ignoring case but preserving accepted names", () => {
  for (const text of ["text /", "/clear ", "/clear\n", "hello", " /", "/a b"]) expect(slashToken(text)).toBeUndefined();
  expect(slashToken("/")).toBe("");
  expect(matchingCommands(slashToken("/"), commands, skills, true)).toEqual([...commands, ...skills]);
  expect(matchingCommands(slashToken("/"), commands, skills, false)).toEqual(commands);
  expect(matchingCommands(slashToken("/CH"), commands, skills, true)).toEqual(skills);
  expect(matchingCommands(slashToken("/missing"), commands, skills, true)).toEqual([]);
  expect(insertCommand(skills[0])).toBe("/Check ");
});
it("retains a selected matching entry, otherwise starts at the first, and wraps", () => {
  const options = [...commands, ...skills];
  expect(selectedCommand(options, "compact")).toBe(commands[1]);
  expect(selectedCommand(options, "missing")).toBe(commands[0]);
  expect(moveCommand(options, "clear", -1)).toBe(skills[0]);
  expect(moveCommand(options, "Check", 1)).toBe(commands[0]);
  expect(moveCommand([], undefined, 1)).toBeUndefined();
});
