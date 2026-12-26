import { expect, test } from "bun:test";
import {
  filterGroups,
  matches,
  modelGroups,
  narrow,
  narrowSettings,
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
  const agents = ["claude", "ox", "off", "slow"].map((id) => ({
    id,
    name: id,
  }));
  const offers = new Map([
    ["claude", { state: "offered", models: [model("opus")] } as const],
    [
      "ox",
      { state: "offered", models: [model("glm"), model("opus")] } as const,
    ],
    ["off", { state: "failed", message: "Not logged in" } as const],
  ]);
  const groups = modelGroups(agents, offers, []);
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
    ["ox", ["glm", "opus"]],
    ...rest,
  ]);
  expect(listed("ox opus")).toEqual([["ox", ["opus"]], ...rest]);
  expect(listed("glm")).toEqual([["ox", ["glm"]], ...rest]);

  // An agent with none of the models the user chose goes, whatever it says.
  const chosen = [{ harness: "ox", ...model("opus") }];
  expect(modelGroups(agents, offers, chosen)).toMatchObject([
    { agent: { id: "ox" }, models: [{ value: "opus" }] },
  ]);
});

test("a session can pick from the models and efforts chosen, and shows what it is on", () => {
  const choices = (...values: string[]) =>
    values.map((value) => ({ value, name: value }));
  const settings = (model: string, effort: string) => [
    {
      id: "model",
      name: "Model",
      value: model,
      choices: choices("small", "deep", "plain"),
    },
    {
      id: "effort",
      name: "Effort",
      value: effort,
      choices: choices("low", "high", "max"),
    },
  ];
  const chosen = [
    { harness: "ox", id: "deep", name: "Deep", efforts: choices("high") },
    { harness: "claude", id: "plain", name: "Plain", efforts: [] },
  ];
  const left = (model: string, effort: string) =>
    narrowSettings(settings(model, effort), "ox", chosen).map(({ choices }) =>
      choices.map(({ value }) => value),
    );
  expect(left("deep", "high")).toEqual([["deep"], ["high"]]);
  expect(left("deep", "low")).toEqual([["deep"], ["low", "high"]]);
  expect(left("small", "low")).toEqual([["small", "deep"], ["low"]]);
  const all = settings("small", "low");
  expect(narrowSettings(all, "ox", [])).toEqual(all);
  // One whose agent the user chose no models of keeps what it is on.
  const others = chosen.filter(({ harness }) => harness === "claude");
  expect(
    narrowSettings(all, "ox", others).map(({ choices }) => choices.length),
  ).toEqual([1, 1]);
  // With every model chosen of its agent gone, it can pick from them all.
  const gone = [{ harness: "ox", id: "gone", name: "Gone", efforts: [] }];
  expect(narrowSettings(all, "ox", gone)).toEqual(all);
});

test("an agent that dropped every model or effort chosen offers all it has", () => {
  const model = (id: string, ...efforts: string[]) => ({
    id,
    name: id,
    efforts: efforts.map((value) => ({ value, name: value })),
  });
  const models = [model("small", "low", "high"), model("deep", "high")];
  const of = (...chosen: ReturnType<typeof model>[]) =>
    narrow(
      models,
      "ox",
      chosen.map((one) => ({ harness: "ox", ...one })),
    );
  expect(of(model("gone", "low"))).toEqual(models);
  expect(of(model("gone"), model("deep", "high"))).toEqual([
    model("deep", "high"),
  ]);
  expect(of(model("small", "max"))).toEqual([model("small", "low", "high")]);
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
