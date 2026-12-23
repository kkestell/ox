// The settings while they are open: which models and efforts child sessions can
// run on besides their parent's own, and what pairs a device. No DOM here.

import type { AgentId } from "./session";
import type { ChildModel, Model } from "../shared/urd";

/** What an agent answers when asked which models it offers. */
export type Offered =
  | { state: "asking" }
  | { state: "offered"; models: readonly Model[] }
  | { state: "failed"; message: string };

/** What urd answers when asked for the code that pairs a device. */
export type Pairing =
  | { state: "asking" }
  /** Null if urd has no port for devices. */
  | { state: "read"; code: string | null }
  | { state: "failed"; message: string };

/** The models ticked, by `keyOf`, each with the efforts ticked. */
export type Ticked = ReadonlyMap<string, ChildModel>;

export type Settings = {
  /** Tells one opening of the settings from the next. */
  id: number;
  /** The models urd had when the settings opened, or null until it says. */
  saved: readonly ChildModel[] | null;
  /** The models allowed, with the change on its way to urd if `saving`. */
  ticked: Ticked;
  offers: ReadonlyMap<AgentId, Offered>;
  pairing: Pairing;
  saving: boolean;
  /** Why the models can't be read or the last change was not saved. */
  error: string | null;
};

/** A model to tick. */
export type Row = {
  model: ChildModel;
  /** Whether it was ticked before, but its agent no longer offers it. */
  gone: boolean;
};

export function keyOf({ harness, id }: ChildModel) {
  return JSON.stringify([harness, id]);
}

/** The settings of `agents` as they open, with nothing known yet. */
export function opened(id: number, agents: Iterable<AgentId>): Settings {
  const offers = new Map<AgentId, Offered>(
    [...agents].map((agent) => [agent, { state: "asking" }]),
  );
  const ticked = new Map();
  return {
    id,
    saved: null,
    ticked,
    offers,
    pairing: { state: "asking" },
    saving: false,
    error: null,
  };
}

/**
 * The models of `agent` to choose from: those ticked when the settings opened,
 * then the others in the agent's order. Ticking one moves none.
 */
export function rowsOf({ saved, offers }: Settings, agent: AgentId): Row[] {
  const offer = offers.get(agent);
  const offered = new Map(
    (offer?.state === "offered" ? offer.models : []).map((model) => {
      const child = { harness: agent, ...model };
      return [keyOf(child), child] as const;
    }),
  );
  const first = (saved ?? [])
    .filter(({ harness }) => harness === agent)
    .map((model) => {
      const current = offered.get(keyOf(model));
      offered.delete(keyOf(model));
      const gone = current === undefined && offer?.state === "offered";
      return { model: current ?? model, gone };
    });
  const rest = [...offered.values()].map((model) => ({ model, gone: false }));
  return [...first, ...rest];
}

/** Whether the name or ID of `model` has every word of `filter`. */
export function matches({ name, id }: ChildModel, filter: string) {
  const text = `${name} ${id}`.toLowerCase();
  return filter
    .toLowerCase()
    .split(/\s+/)
    .every((word) => text.includes(word));
}

/** `ticked` with `model` ticked at all its efforts, or no longer ticked. */
export function toggleModel(ticked: Ticked, model: ChildModel): Ticked {
  const next = new Map(ticked);
  if (!next.delete(keyOf(model))) next.set(keyOf(model), model);
  return next;
}

/**
 * `ticked` with `effort` of `model`, which is ticked, changed. A model without
 * its last effort is no longer ticked.
 */
export function toggleEffort(
  ticked: Ticked,
  model: ChildModel,
  effort: string,
): Ticked {
  const had = ticked.get(keyOf(model))?.efforts ?? [];
  const has = (value: string) => had.some((choice) => choice.value === value);
  const efforts = model.efforts.filter(({ value }) =>
    value === effort ? !has(value) : has(value),
  );
  const next = new Map(ticked);
  if (efforts.length > 0) next.set(keyOf(model), { ...model, efforts });
  else next.delete(keyOf(model));
  return next;
}
