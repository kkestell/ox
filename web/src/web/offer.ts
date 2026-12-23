// The models a draft's agent offers, and what the draft picked of them. No DOM
// here.

import type { AgentId, SessionSummary } from "./session";
import type { Model, Setting } from "../shared/urd";

/** A model, and one of the efforts it takes, or null if it takes none. */
type Picked = { model: Model; effort: string | null };

export type Offer =
  /** The agent has yet to answer. */
  | { state: "asking" }
  /** `picked` is one of `models`, or null for an agent that offers no choice. */
  | { state: "offered"; models: readonly Model[]; picked: Picked | null }
  | { state: "failed"; message: string };

/**
 * An offer of `models` with `model` picked, or the first if it isn't among
 * them, on `effort` if the model takes it, or else the model's first.
 */
export function offerOf(
  models: readonly Model[],
  model: string | undefined,
  effort: string | null | undefined,
): Offer {
  const found = models.find(({ id }) => id === model) ?? models[0];
  if (found === undefined) return { state: "offered", models, picked: null };
  const taken =
    found.efforts.find(({ value }) => value === effort) ?? found.efforts[0];
  const picked = { model: found, effort: taken?.value ?? null };
  return { state: "offered", models, picked };
}

/** The value of each setting last chosen for a session of the user's with `agent`. */
export function lastPicked(
  sessions: Iterable<SessionSummary>,
  agent: AgentId,
): Record<string, string> {
  const last = [...sessions]
    .filter((session) => session.agent === agent && session.parent === null)
    .reduce<SessionSummary | null>(
      (a, b) => (a !== null && a.updatedAt > b.updatedAt ? a : b),
      null,
    );
  const settings: Record<string, string> = Object.fromEntries(
    (last?.settings ?? []).map(({ id, value }) => [id, value]),
  );
  return { ...settings, ...last?.pending };
}

/** What `offer` has to pick from, as settings. */
export function settingsOf(offer: Offer): Setting[] {
  if (offer.state !== "offered" || offer.picked === null) return [];
  const { model, effort } = offer.picked;
  const choices = offer.models.map(({ id, name }) => ({ value: id, name }));
  const settings = [{ id: "model", name: "Model", value: model.id, choices }];
  if (effort !== null) {
    const choices = [...model.efforts];
    settings.push({ id: "effort", name: "Effort", value: effort, choices });
  }
  return settings;
}

/** The value of each setting `offer` has picked. */
export function valuesOf(offer: Offer): Record<string, string> {
  return Object.fromEntries(
    settingsOf(offer).map(({ id, value }) => [id, value]),
  );
}

/** `offer` with `value` picked for `setting`, both from `settingsOf`. */
export function pick(offer: Offer, setting: string, value: string): Offer {
  if (offer.state !== "offered" || offer.picked === null) return offer;
  const { model, effort } = offer.picked;
  return setting === "model"
    ? offerOf(offer.models, value, effort)
    : offerOf(offer.models, model.id, value);
}
