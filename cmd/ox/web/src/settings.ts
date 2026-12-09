import type { Catalog, ModelEffort, Option, Settings } from "./protocol.ts";

export type Configuration = Settings & { pending?: ModelEffort };
export type Selection = { field: keyof Settings; value: string };
export type SettingMenu = {
  field: keyof Settings;
  title: string;
  current: string;
  label: string;
  choices: readonly Option[];
  enabled: boolean;
};
export type SettingsView = { fields: SettingMenu[]; enabled: boolean; pending: boolean };

export function efforts(catalog: Catalog | undefined, harness: string, model: string): readonly Option[] {
  return catalog?.harnesses[harness]?.models.find((m) => m.id === model)?.efforts ?? [];
}

export function settingMenus(
  catalog: Catalog | undefined,
  harness: string,
  configuration: Configuration,
  enabled: boolean,
  configuring = false,
): SettingsView {
  const chosen = { ...configuration, ...configuration.pending };
  const field = (key: keyof Settings, title: string, choices: readonly Option[], minimum = 1): SettingMenu => ({
    field: key,
    title,
    current: chosen[key],
    label: choices.find((choice) => choice.id === chosen[key])?.name ?? chosen[key],
    choices,
    enabled: enabled && choices.length >= minimum,
  });
  return {
    fields: [
      field("model", "Model", catalog?.harnesses[harness]?.models ?? []),
      field("effort", "Effort", efforts(catalog, harness, chosen.model), 2),
      field("permission_mode", "Permission Mode", catalog?.permission_modes ?? []),
    ],
    enabled,
    pending: configuring || !!configuration.pending,
  };
}

export function canChoose(view: SettingsView, { field, value }: Selection): boolean {
  const menu = view.fields.find((m) => m.field === field);
  return !!menu?.enabled && menu.current !== value && menu.choices.some((choice) => choice.id === value);
}
