import type { Catalog, Defaults, ModelEffort, Option, Settings } from "./protocol.ts";

export type Configuration = Settings & { pending?: ModelEffort };
export type ModelSelection = { field: "model"; value: string; harness: string };
export type Selection = ModelSelection | { field: "effort" | "permission_mode"; value: string };
export type Choice<S extends Selection = Selection> = { selection: S; name: string; checked: boolean };
export type SettingMenu<S extends Selection = Selection> = { label: string; choices: Choice<S>[]; enabled: boolean };
export type SettingsView = {
  harness: string;
  fields: {
    model: SettingMenu<ModelSelection>;
    effort: SettingMenu;
    permission_mode: SettingMenu;
  };
  enabled: boolean;
  pending: boolean;
};

const offeredModel = (catalog: Catalog | undefined, harness: string, model: string) =>
  catalog?.harnesses[harness]?.models.find((m) => m.id === model);

export function efforts(catalog: Catalog | undefined, harness: string, model: string): readonly Option[] {
  return offeredModel(catalog, harness, model)?.efforts ?? [];
}

export function draftEffort(catalog: Catalog | undefined, { harness, model, effort }: Defaults): string {
  const offered = offeredModel(catalog, harness, model);
  if (!offered || offered.efforts?.some((option) => option.id === effort)) return effort;
  return offered.efforts?.[0]?.id ?? "";
}

export function harnessLabel(harness: string): string {
  switch (harness) {
    case "agy":
      return "Antigravity CLI";
    case "claude":
      return "Claude Code";
    case "pi":
      return "Pi";
    default:
      return harness;
  }
}

// Filtering keeps harness and catalog order, omitting groups with no matches.
export function matchingModels(choices: readonly Choice<ModelSelection>[], query: string) {
  const needle = query.trim().toLowerCase();
  const groups = new Map<string, Choice<ModelSelection>[]>();
  for (const choice of choices) {
    const harness = choice.selection.harness;
    if (!choice.name.toLowerCase().includes(needle) && !harnessLabel(harness).toLowerCase().includes(needle)) continue;
    const group = groups.get(harness);
    if (group) group.push(choice);
    else groups.set(harness, [choice]);
  }
  return Array.from(groups, ([harness, models]) => ({ harness, models }));
}

function sameSelection(a: Selection, b: Selection): boolean {
  return (
    a.field === b.field &&
    a.value === b.value &&
    (a.field !== "model" || (b.field === "model" && a.harness === b.harness))
  );
}

function projectSettings(
  catalog: Catalog | undefined,
  chosen: Defaults,
  enabled: boolean,
  allHarnesses: boolean,
  pending: boolean,
): SettingsView {
  const models = (allHarnesses ? Object.keys(catalog?.harnesses ?? {}).sort() : [chosen.harness]).flatMap((harness) =>
    (catalog?.harnesses[harness]?.models ?? []).map(
      (model): Choice<ModelSelection> => ({
        selection: { field: "model", value: model.id, harness },
        name: model.name,
        checked: harness === chosen.harness && model.id === chosen.model,
      }),
    ),
  );
  const flat = (field: "effort" | "permission_mode", options: readonly Option[]): Choice[] =>
    options.map((option) => ({
      selection: { field, value: option.id },
      name: option.name,
      checked: option.id === chosen[field],
    }));
  const menu = <S extends Selection>(field: keyof Settings, choices: Choice<S>[], minimum = 1): SettingMenu<S> => ({
    choices,
    label: choices.find((choice) => choice.checked)?.name ?? chosen[field],
    enabled: enabled && choices.length >= minimum,
  });
  return {
    harness: chosen.harness,
    fields: {
      model: menu("model", models),
      effort: menu("effort", flat("effort", efforts(catalog, chosen.harness, chosen.model)), 2),
      permission_mode: menu("permission_mode", flat("permission_mode", catalog?.permission_modes ?? [])),
    },
    enabled,
    pending,
  };
}

export function settingMenus(
  catalog: Catalog | undefined,
  harness: string,
  configuration: Configuration,
  enabled: boolean,
  configuring = false,
): SettingsView {
  return projectSettings(
    catalog,
    { ...configuration, ...configuration.pending, harness },
    enabled,
    false,
    configuring || !!configuration.pending,
  );
}

export function draftSettingMenus(catalog: Catalog | undefined, defaults: Defaults, enabled: boolean): SettingsView {
  return projectSettings(catalog, defaults, enabled, true, false);
}

export function canChoose(view: SettingsView, selection: Selection): boolean {
  const menu: SettingMenu = view.fields[selection.field];
  return menu.enabled && menu.choices.some((choice) => !choice.checked && sameSelection(choice.selection, selection));
}

export function chooseDraftSettings(
  catalog: Catalog | undefined,
  defaults: Defaults,
  selection: Selection,
): Defaults | undefined {
  if (!canChoose(draftSettingMenus(catalog, defaults, true), selection)) return;
  if (selection.field !== "model") return { ...defaults, [selection.field]: selection.value };
  const chosen = { ...defaults, harness: selection.harness, model: selection.value };
  return { ...chosen, effort: draftEffort(catalog, chosen) };
}
