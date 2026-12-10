import { expect, it } from "vitest";
import type { Catalog } from "./protocol.ts";
import {
  canChoose,
  chooseDraftSettings,
  draftSettingMenus,
  efforts,
  matchingModels,
  settingMenus,
} from "./settings.ts";

const low = { id: "low", name: "Low" };
const high = { id: "high", name: "High" };
const defaults = { harness: "pi", model: "one", effort: "low", permission_mode: "manual" };
const catalog: Catalog = {
  defaults,
  commands: [],
  ox_tools: { server: "ox", names: [] },
  permission_modes: [
    { id: "manual", name: "Manual" },
    { id: "auto", name: "Auto" },
  ],
  harnesses: {
    ur: { skills: false, models: [{ id: "one", name: "Ur One", efforts: [high] }] },
    empty: { skills: false, models: [] },
    claude: { skills: true, models: [{ id: "one", name: "Claude One", efforts: [low, high] }] },
    pi: {
      skills: true,
      models: [
        { id: "one", name: "One", efforts: [low] },
        { id: "many", name: "Many", efforts: [low, high] },
        { id: "none", name: "None", efforts: null },
      ],
    },
  },
};
it("offers catalog settings from the chosen model and disables unavailable selections", () => {
  expect(efforts(catalog, "pi", "none")).toEqual([]);
  const one = settingMenus(catalog, "pi", defaults, true);
  expect(one.fields.effort.enabled).toBe(false);
  expect(one.fields.model.choices).toEqual([
    { selection: { field: "model", harness: "pi", value: "one" }, name: "One", checked: true },
    { selection: { field: "model", harness: "pi", value: "many" }, name: "Many", checked: false },
    { selection: { field: "model", harness: "pi", value: "none" }, name: "None", checked: false },
  ]);
  expect(canChoose(one, { field: "model", harness: "pi", value: "one" })).toBe(false);
  expect(canChoose(one, { field: "model", harness: "ur", value: "one" })).toBe(false);
  expect(canChoose(one, { field: "model", harness: "pi", value: "many" })).toBe(true);
  expect(canChoose(one, { field: "permission_mode", value: "auto" })).toBe(true);
  const pending = settingMenus(catalog, "pi", { ...defaults, pending: { model: "many", effort: "high" } }, true);
  expect(pending.pending).toBe(true);
  expect(pending.fields.model.label).toBe("Many");
  expect(pending.fields.effort).toMatchObject({
    label: "High",
    enabled: true,
    choices: [
      { selection: { field: "effort", value: "low" }, name: "Low", checked: false },
      { selection: { field: "effort", value: "high" }, name: "High", checked: true },
    ],
  });
  expect(canChoose(pending, { field: "effort", value: "low" })).toBe(true);
  expect(canChoose(pending, { field: "model", harness: "pi", value: "one" })).toBe(true);
  const missing = settingMenus(catalog, "pi", { ...defaults, model: "unknown" }, true);
  expect(missing.fields.model.label).toBe("unknown");
  expect(missing.fields.effort.enabled).toBe(false);
  expect(canChoose(missing, { field: "model", harness: "pi", value: "unknown" })).toBe(false);
  const disabled = settingMenus(catalog, "pi", defaults, false, true);
  expect(disabled.pending).toBe(true);
  expect(Object.values(disabled.fields).every((field) => !field.enabled)).toBe(true);
});

it("lists draft model pairs by harness and derives effort from the selected pair", () => {
  const view = draftSettingMenus(catalog, defaults, true);
  const groups = matchingModels(view.fields.model.choices, "");
  expect(groups.map(({ harness, models }) => [harness, models.map((c) => c.name)])).toEqual([
    ["claude", ["Claude One"]],
    ["pi", ["One", "Many", "None"]],
    ["ur", ["Ur One"]],
  ]);
  expect(view.fields.model.choices.filter((choice) => choice.checked).map((choice) => choice.selection)).toEqual([
    { field: "model", harness: "pi", value: "one" },
  ]);
  const claude = { field: "model", harness: "claude", value: "one" } as const;
  expect(canChoose(view, claude)).toBe(true);
  expect(chooseDraftSettings(catalog, defaults, claude)).toEqual({ ...defaults, harness: "claude" });
  expect(chooseDraftSettings(catalog, defaults, { field: "model", harness: "ur", value: "one" })).toEqual({
    ...defaults,
    harness: "ur",
    effort: "high",
  });
  expect(chooseDraftSettings(catalog, defaults, { field: "model", harness: "pi", value: "none" })).toEqual({
    ...defaults,
    model: "none",
    effort: "",
  });
  expect(chooseDraftSettings(catalog, defaults, { field: "model", harness: "pi", value: "one" })).toBeUndefined();
  expect(chooseDraftSettings(catalog, defaults, { field: "model", harness: "empty", value: "one" })).toBeUndefined();
  expect(chooseDraftSettings(catalog, defaults, { field: "effort", value: "high" })).toBeUndefined();
  expect(chooseDraftSettings(catalog, defaults, { field: "permission_mode", value: "auto" })).toEqual({
    ...defaults,
    permission_mode: "auto",
  });
  expect(canChoose(draftSettingMenus(catalog, defaults, false), claude)).toBe(false);
});

it("matches models by name or harness, ignoring case", () => {
  const { choices } = draftSettingMenus(catalog, defaults, true).fields.model;
  const names = (query: string) =>
    matchingModels(choices, query).flatMap(({ models }) => models.map((choice) => choice.name));
  expect(names("")).toEqual(["Claude One", "One", "Many", "None", "Ur One"]);
  expect(names(" MAN ")).toEqual(["Many"]);
  expect(names("claude")).toEqual(["Claude One"]);
  expect(names("ur")).toEqual(["Ur One"]);
  expect(names("absent")).toEqual([]);
});
