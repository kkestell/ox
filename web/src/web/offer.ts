// The models agents offer, and what a draft picked of them. No DOM here.

import type { Agent, AgentId, SessionSummary } from "./session";
import type { Choice, Model, Setting } from "../shared/urd";

/** What an agent answers when asked which models it offers. */
export type Offered =
  | { state: "asking" }
  | { state: "offered"; models: readonly Model[] }
  | { state: "failed"; message: string };

/** Values by setting ID. */
export type Picks = Readonly<Record<string, string>>;

/**
 * What to run on of `models`: the model `wanted`, or the first if it isn't
 * among them, on the effort `wanted` if the model takes it, or else the
 * model's first. Nothing for an agent that offers no choice.
 */
export function picksOf(models: readonly Model[], wanted: Picks): Picks {
  const model = models.find(({ id }) => id === wanted["model"]) ?? models[0];
  if (model === undefined) return {};
  const effort =
    model.efforts.find(({ value }) => value === wanted["effort"]) ??
    model.efforts[0];
  return { model: model.id, ...(effort && { effort: effort.value }) };
}

/** The value of each setting last chosen for a session of the user's with `agent`. */
export function lastPicked(
  sessions: Iterable<SessionSummary>,
  agent: AgentId,
): Picks {
  const last = [...sessions]
    .filter((session) => session.agent === agent && session.parent === null)
    .reduce<SessionSummary | null>(
      (a, b) => (a !== null && a.updatedAt > b.updatedAt ? a : b),
      null,
    );
  const settings: Picks = Object.fromEntries(
    (last?.settings ?? []).map(({ id, value }) => [id, value]),
  );
  return { ...settings, ...last?.pending };
}

const choicesOf = (models: readonly Model[]): Choice[] =>
  models.map(({ id, name }) => ({ value: id, name }));

/** `picks` of what an agent offers, as the settings of a session on them. */
export function settingsOf(offer: Offered | undefined, picks: Picks) {
  const models = offer?.state === "offered" ? offer.models : [];
  const model = models.find(({ id }) => id === picks["model"]);
  if (model === undefined) return [];
  const choices = choicesOf(models);
  const settings: Setting[] = [
    { id: "model", name: "Model", value: model.id, choices },
  ];
  const effort = picks["effort"];
  if (effort !== undefined) {
    const choices = model.efforts;
    settings.push({ id: "effort", name: "Effort", value: effort, choices });
  }
  return settings;
}

/**
 * A session's `settings` as `pending` will leave them. The efforts of a
 * pending model are in `offer`, its agent's, so none show until that arrives.
 * The model keeps the session's effort if it takes it. If not, the agent will
 * choose, and the value is empty.
 */
export function settingsAfter(
  settings: readonly Setting[],
  pending: Picks,
  offer: Offered | undefined,
): Setting[] {
  const next = settings.map((setting) => ({
    ...setting,
    value: pending[setting.id] ?? setting.value,
  }));
  if (pending["model"] === undefined) return next;
  const models = offer?.state === "offered" ? offer.models : [];
  const choices =
    models.find(({ id }) => id === pending["model"])?.efforts ?? [];
  const wanted =
    pending["effort"] ?? settings.find(({ id }) => id === "effort")?.value;
  const value = choices.find((effort) => effort.value === wanted)?.value ?? "";
  return [
    ...next.filter(({ id }) => id !== "effort"),
    ...(choices.length > 0
      ? [{ id: "effort", name: "Effort", value, choices }]
      : []),
  ];
}

/** An agent's models as a picker lists them. */
export type ModelGroup = {
  agent: Agent;
  models: readonly Choice[];
  /** What to say in place of models the agent has yet to list, or can't. */
  note: string | null;
};

/** The models of each of `agents`, by what it offers. */
export function modelGroups(
  agents: readonly Agent[],
  offers: ReadonlyMap<AgentId, Offered>,
): ModelGroup[] {
  return agents.map((agent) => {
    const offer = offers.get(agent.id);
    if (offer?.state === "offered") {
      return { agent, models: choicesOf(offer.models), note: null };
    }
    const note = offer?.state === "failed" ? offer.message : "Loading models…";
    return { agent, models: [], note };
  });
}

/** Whether `text` has every word of `filter`. */
export function matches(text: string, filter: string) {
  const found = text.toLowerCase();
  return filter
    .toLowerCase()
    .split(/\s+/)
    .every((word) => found.includes(word));
}

/**
 * `groups` with only the models whose agent, name and ID together have every
 * word of `filter`. A group left with nothing to show goes.
 */
export function filterGroups(groups: readonly ModelGroup[], filter: string) {
  return groups
    .map((group) => ({
      ...group,
      models: group.models.filter(({ value, name }) =>
        matches(`${group.agent.name} ${name} ${value}`, filter),
      ),
    }))
    .filter(({ models, note }) => models.length > 0 || note !== null);
}
