import type { Catalog, Defaults, ModelEffort, Option, Settings } from "./protocol.ts";

export type Configuration = Settings & { pending?: ModelEffort };
export type Selection =
  | { field: "model"; value: string; harness: string }
  | { field: "effort" | "permission_mode"; value: string };
type Choice = { selection: Selection; name: string; checked: boolean };
type ChoiceGroup = { heading?: { id: string; label: string }; choices: Choice[] };
export type SettingMenu = {
  field: keyof Settings;
  title: string;
  label: string;
  groups: ChoiceGroup[];
  enabled: boolean;
};
export type SettingsView = { harness: string; fields: SettingMenu[]; enabled: boolean; pending: boolean };

export function efforts(catalog: Catalog | undefined, harness: string, model: string): readonly Option[] {
  return catalog?.harnesses[harness]?.models.find((m) => m.id === model)?.efforts ?? [];
}

function harnessLabel(harness: string): string {
  switch (harness) {
    case "claude":
      return "Claude Code";
    case "pi":
      return "Pi";
    case "ur":
      return "Ur";
    default:
      return harness;
  }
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
  grouped: boolean,
  pending: boolean,
): SettingsView {
  const modelGroups = (grouped ? Object.keys(catalog?.harnesses ?? {}).sort() : [chosen.harness])
    .map((harness) => ({
      heading: grouped ? { id: harness, label: harnessLabel(harness) } : undefined,
      choices: (catalog?.harnesses[harness]?.models ?? []).map(
        (model): Choice => ({
          selection: { field: "model", value: model.id, harness },
          name: model.name,
          checked: harness === chosen.harness && model.id === chosen.model,
        }),
      ),
    }))
    .filter((group) => !grouped || group.choices.length > 0);
  const flat = (field: "effort" | "permission_mode", options: readonly Option[]): ChoiceGroup[] => [
    {
      choices: options.map((option) => ({
        selection: { field, value: option.id },
        name: option.name,
        checked: option.id === chosen[field],
      })),
    },
  ];
  const menu = (field: keyof Settings, title: string, groups: ChoiceGroup[], minimum = 1): SettingMenu => {
    const choices = groups.flatMap((group) => group.choices);
    return {
      field,
      title,
      groups,
      label: choices.find((choice) => choice.checked)?.name ?? chosen[field],
      enabled: enabled && choices.length >= minimum,
    };
  };
  return {
    harness: chosen.harness,
    fields: [
      menu("model", "Model", modelGroups),
      menu("effort", "Effort", flat("effort", efforts(catalog, chosen.harness, chosen.model)), 2),
      menu("permission_mode", "Permission Mode", flat("permission_mode", catalog?.permission_modes ?? [])),
    ],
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
  const menu = view.fields.find((m) => m.field === selection.field);
  return (
    !!menu?.enabled &&
    menu.groups.some((group) =>
      group.choices.some((choice) => !choice.checked && sameSelection(choice.selection, selection)),
    )
  );
}

export function chooseDraftSettings(
  catalog: Catalog | undefined,
  defaults: Defaults,
  selection: Selection,
): Defaults | undefined {
  if (!canChoose(draftSettingMenus(catalog, defaults, true), selection)) return;
  if (selection.field !== "model") return { ...defaults, [selection.field]: selection.value };
  const offered = efforts(catalog, selection.harness, selection.value);
  return {
    ...defaults,
    harness: selection.harness,
    model: selection.value,
    effort: offered.some((option) => option.id === defaults.effort) ? defaults.effort : (offered[0]?.id ?? ""),
  };
}
