import { expect, test } from "bun:test";
import {
  filterGroups,
  matches,
  modelGroups,
  type Offered,
  settingsAfter,
} from "../../src/web/offer";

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

test("a session on its way to a model shows that model's efforts, once known", () => {
  const choices = (...values: string[]) =>
    values.map((value) => ({ value, name: value }));
  const models = [
    { id: "small", name: "Small", efforts: choices("low", "high") },
    { id: "deep", name: "Deep", efforts: choices("high", "max") },
    { id: "plain", name: "Plain", efforts: [] },
  ];
  const settings = [
    {
      id: "model",
      name: "Model",
      value: "small",
      choices: choices("small", "deep", "plain"),
    },
    {
      id: "effort",
      name: "Effort",
      value: "low",
      choices: choices("low", "high"),
    },
  ];
  const offer = { state: "offered", models } as const;
  const asking = { state: "asking" } as const;
  const after = (pending: Record<string, string>, known: Offered = offer) =>
    settingsAfter(settings, pending, known).map(({ value, choices }) => [
      value,
      choices.length,
    ]);
  expect(after({}, asking)).toEqual([
    ["small", 3],
    ["low", 2],
  ]);
  expect(after({ effort: "high" }, asking)).toEqual([
    ["small", 3],
    ["high", 2],
  ]);
  expect(after({ model: "deep" }, asking)).toEqual([["deep", 3]]);
  expect(after({ model: "plain" })).toEqual([["plain", 3]]);
  // Deep doesn't take low, so what it will run at is up to the agent.
  expect(after({ model: "deep" })).toEqual([
    ["deep", 3],
    ["", 2],
  ]);
  expect(after({ model: "deep", effort: "max" })).toEqual([
    ["deep", 3],
    ["max", 2],
  ]);
  const high = settings.map((setting) =>
    setting.id === "effort" ? { ...setting, value: "high" } : setting,
  );
  expect(settingsAfter(high, { model: "deep" }, offer)[1]?.value).toBe("high");
});
