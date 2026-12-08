import assert from "node:assert/strict";
import { test } from "node:test";
import { command, matchingSkills } from "./src/skills.ts";

const skills = ["review", "pipeline", "research", "sweep"].map((name) => ({ name }));
const names = (draft) => matchingSkills(draft, skills).map((s) => s.name);

test("a slash token matches names with or without the prefix, ignoring case", () => {
  assert.deepEqual(
    names("/"),
    skills.map((s) => s.name),
  );
  assert.deepEqual(
    names("/ox:"),
    skills.map((s) => s.name),
  );
  assert.deepEqual(names("/RE"), ["review", "research"]);
  assert.deepEqual(names("/ox:rev"), ["review"]);
  assert.deepEqual(names("/missing"), []);
});

test("only a whole draft of one slash token matches", () => {
  for (const draft of ["hello", " /", "/review ", "/review\n", "/review args", "say /review"])
    assert.deepEqual(names(draft), []);
});

test("a skill's command leaves room for arguments", () => {
  assert.equal(command(skills[0]), "/ox:review ");
});
