import { expect, test } from "bun:test";
import { completions, typedName } from "../../src/web/skills";

test("only a prompt that is the start of a command completes", () => {
  expect(typedName("/")).toBe("");
  expect(typedName("/sh")).toBe("sh");
  for (const text of [
    "",
    "sh",
    " /sh",
    "/ship ",
    "/ship 2",
    "/sh\n",
    "/tmp/",
  ]) {
    expect(typedName(text)).toBeNull();
  }
});

test("a name completes from its start, in either case", () => {
  const skills = ["Shape", "plan", "ship"].map((name) => ({
    name,
    description: "Not a ship",
    hint: "",
  }));
  const names = (typed: string) =>
    completions(skills, typed).map(({ name }) => name);
  expect(names("")).toEqual(["Shape", "plan", "ship"]);
  expect(names("sh")).toEqual(["Shape", "ship"]);
  expect(names("Ship")).toEqual(["ship"]);
  expect(names("hip")).toEqual([]);
});
