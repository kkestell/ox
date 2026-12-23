import { expect, test } from "bun:test";
import { filterGroups, matches, modelGroups } from "../../src/web/offer";

test("a filter finds each of its words, in any order and case", () => {
  const model = "GLM 5 openrouter/z-ai/glm-5";
  for (const filter of ["", "glm", "openrouter glm", " GLM  5 "])
    expect(matches(model, filter)).toBe(true);
  expect(matches(model, "glm openai")).toBe(false);
});

test("models list by agent, an agent without them says why, and a filter can name the agent", () => {
  const model = (id: string) => ({ id, name: id.toUpperCase(), efforts: [] });
  const agents = ["claude", "pi", "off", "slow"].map((id) => ({
    id,
    name: id,
  }));
  const groups = modelGroups(
    agents,
    new Map([
      ["claude", { state: "offered", models: [model("opus")] } as const],
      [
        "pi",
        { state: "offered", models: [model("glm"), model("opus")] } as const,
      ],
      ["off", { state: "failed", message: "Not logged in" } as const],
    ]),
  );
  const listed = (filter: string) =>
    filterGroups(groups, filter).map(({ agent, models, note }) => [
      agent.id,
      note ?? models.map(({ value }) => value),
    ]);
  const rest = [
    ["off", "Not logged in"],
    ["slow", "Loading models…"],
  ];
  expect(listed("")).toEqual([
    ["claude", ["opus"]],
    ["pi", ["glm", "opus"]],
    ...rest,
  ]);
  expect(listed("pi opus")).toEqual([["pi", ["opus"]], ...rest]);
  expect(listed("glm")).toEqual([["pi", ["glm"]], ...rest]);
});
