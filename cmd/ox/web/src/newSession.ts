// A new-session draft's settings and a session's setting menus, the port of
// OxKit's NewSession.swift and the Store's settingMenus.
import type { Defaults, Harness, Option, Settings, SettingsPatch } from "./protocol";

export type Catalog = { harnesses: Record<string, Harness>; permission_modes: Option[]; defaults: Defaults };

// NewSessionForm is what the user chooses for a new session. The model
// changes only through choose, which keeps the effort valid for it.
export type NewSessionForm = Defaults & { workspace_id: string; worktree: boolean };

export type RepositoryProbe = { kind: "asking" };
export type Repository = "unknown" | RepositoryProbe | boolean;

// A response settles only the request that asked for it, even after A–B–A workspace changes.
export const settleRepository = (
  current: Repository,
  probe: RepositoryProbe,
  result: boolean | "unknown",
): Repository => (current === probe ? result : current);

export const newSessionForm = (workspaceId: string, defaults: Defaults): NewSessionForm => ({
  workspace_id: workspaceId,
  ...defaults,
  worktree: true,
});

// efforts are the chosen model's effort levels.
export const efforts = (form: Pick<Defaults, "harness" | "model">, catalog: Pick<Catalog, "harnesses">): Option[] =>
  catalog.harnesses[form.harness]?.models.find((m) => m.id === form.model)?.efforts ?? [];

// choose picks a harness's model. The effort stays when the new model offers
// it, else becomes the model's first, else empty.
export function choose(
  form: NewSessionForm,
  harness: string,
  model: string,
  catalog: Pick<Catalog, "harnesses">,
): NewSessionForm {
  const next = { ...form, harness, model };
  const offered = efforts(next, catalog);
  if (!offered.some((e) => e.id === next.effort)) next.effort = offered[0]?.id ?? "";
  return next;
}

// SettingMenu is one of a session's settings as a menu: its choices, the
// current one, whether a change to it is pending, and whether it can change
// now. A current value the catalog no longer offers is one of the choices.
export type SettingMenu = {
  field: keyof Settings;
  title: string;
  choices: Option[];
  current: string;
  pending: boolean;
  enabled: boolean;
};

// settingMenus are a session's model, effort, and permission mode menus,
// showing oxd's settings with its pending model and effort change and then
// the change in flight laid over them. A field is pending while its change is
// in flight, or while oxd holds a change to it for the harness to apply.
// Effort changes only with two or more efforts to choose from.
export function settingMenus(
  harness: string,
  catalog: Pick<Catalog, "harnesses" | "permission_modes">,
  settings: Settings,
  held: { model: string; effort: string } | undefined,
  inFlight: SettingsPatch | undefined,
  enabled: boolean,
): SettingMenu[] {
  const shown: Settings = { ...settings, ...held, ...inFlight };
  const pending = new Set<keyof Settings>();
  for (const key of Object.keys(inFlight ?? {}) as (keyof Settings)[]) pending.add(key);
  if (held && held.model !== settings.model) pending.add("model");
  if (held && held.effort !== settings.effort) pending.add("effort");
  const models = catalog.harnesses[harness]?.models ?? [];
  const offered = efforts({ harness, model: shown.model }, catalog);
  const menu = (field: keyof Settings, title: string, choices: Option[], on: boolean): SettingMenu => {
    const current = shown[field];
    const all =
      current === "" || choices.some((c) => c.id === current) ? choices : [...choices, { id: current, name: current }];
    return { field, title, choices: all, current, pending: pending.has(field), enabled: on };
  };
  return [
    menu(
      "model",
      "Model",
      models.map(({ id, name }) => ({ id, name })),
      enabled,
    ),
    menu("effort", "Effort", offered, enabled && offered.length >= 2),
    menu("permission_mode", "Permission Mode", catalog.permission_modes, enabled),
  ];
}

// choiceName is the name of a menu's current choice.
export const choiceName = (menu: SettingMenu | undefined) =>
  menu && (menu.choices.find((c) => c.id === menu.current)?.name ?? menu.current);

// offered is whether the catalog offers every setting of a saved form. A
// model with no effort levels takes an empty effort.
export function offered(form: Defaults, catalog: Pick<Catalog, "harnesses" | "permission_modes">): boolean {
  const model = catalog.harnesses[form.harness]?.models.find((m) => m.id === form.model);
  return (
    model !== undefined &&
    (model.efforts.length === 0 ? form.effort === "" : model.efforts.some((e) => e.id === form.effort)) &&
    catalog.permission_modes.some((m) => m.id === form.permission_mode)
  );
}
