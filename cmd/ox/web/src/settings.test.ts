import { expect, it } from "vitest";
import type { Catalog } from "./protocol.ts";
import { canChoose, efforts, settingMenus } from "./settings.ts";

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
  expect(one.fields[1].enabled).toBe(false);
  expect(canChoose(one, { field: "model", value: "one" })).toBe(false);
  expect(canChoose(one, { field: "model", value: "many" })).toBe(true);
  expect(canChoose(one, { field: "permission_mode", value: "auto" })).toBe(true);
  const pending = settingMenus(catalog, "pi", { ...defaults, pending: { model: "many", effort: "high" } }, true);
  expect(pending.pending).toBe(true);
  expect(pending.fields[0].label).toBe("Many");
  expect(pending.fields[1]).toMatchObject({ label: "High", enabled: true, choices: [low, high] });
  expect(canChoose(pending, { field: "effort", value: "low" })).toBe(true);
  expect(canChoose(pending, { field: "model", value: "one" })).toBe(true);
  const missing = settingMenus(catalog, "pi", { ...defaults, model: "unknown" }, true);
  expect(missing.fields[0].label).toBe("unknown");
  expect(missing.fields[1].enabled).toBe(false);
  expect(canChoose(missing, { field: "model", value: "unknown" })).toBe(false);
  const disabled = settingMenus(catalog, "pi", defaults, false, true);
  expect(disabled.pending).toBe(true);
  expect(disabled.fields.every((field) => !field.enabled)).toBe(true);
});
