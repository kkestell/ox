// The settings while they are open: which models and efforts the user picks from
// and child sessions can run on, whether agents have a key to search the web with,
// the MCP servers whose tools they get, what pairs a device, and where other
// devices can open the page. No DOM here.

import type { Offered } from "./offer";
import type { AgentId } from "./session";
import type { Sharing } from "../shared/api";
import type {
  HarnessModel,
  McpServer,
  McpServerDraft,
  Purpose,
} from "../shared/oxd";

/** What oxd answers when asked for the code that pairs a device. */
export type Pairing =
  | { state: "asking" }
  /** Null if oxd has no port for devices. */
  | { state: "read"; code: string | null }
  | { state: "failed"; message: string };

/** The models ticked, by `keyOf`, each with the efforts ticked. */
export type Ticked = ReadonlyMap<string, HarnessModel>;

/** The models the user chose for one purpose. */
export type Chosen = {
  /** Those oxd had when the settings opened, or null until it says. */
  saved: readonly HarnessModel[] | null;
  /** Those chosen now, with the change on its way to oxd if `saving`. */
  ticked: Ticked;
  saving: boolean;
  /** Why they can't be read or the last change was not saved. */
  error: string | null;
};

/** The user's key for Brave Search, which the page never sees. */
export type SearchKey = {
  /** Whether oxd has one, or null until it says. */
  saved: boolean | null;
  /** Whether a change is on its way to oxd. */
  saving: boolean;
  /** Why oxd can't say, or the last change was not made. */
  error: string | null;
};

/** The user's MCP servers. */
export type Servers = {
  /** Those oxd has, by name, or null until it says. */
  saved: readonly McpServer[] | null;
  /** Whether a change is on its way to oxd. */
  changing: boolean;
  /** Why oxd can't say, or the last one wasn't switched or removed. */
  error: string | null;
};

/** An MCP server as the user types it. */
export type ServerForm = {
  name: string;
  command: string;
  /** One argument per line. */
  args: string;
  variables: readonly {
    name: string;
    /** Empty if it is `saved`, until the user types another. */
    value: string;
    /** Whether oxd has a value for it. */
    saved: boolean;
  }[];
};

export const blankServer: ServerForm = {
  name: "",
  command: "",
  args: "",
  variables: [],
};

/** The form to edit `server`. */
export function formOf({ name, command, args, env }: McpServer): ServerForm {
  return {
    name,
    command,
    args: args.join("\n"),
    variables: env.map((name) => ({ name, value: "", saved: true })),
  };
}

/** The server to save for `form`, without its blank lines and variables. */
export function drafted(form: ServerForm): McpServerDraft {
  const args = form.args.split("\n").map((arg) => arg.trim());
  const variables = form.variables
    .map(({ name, value, saved }) => {
      return [name.trim(), saved && value === "" ? null : value] as const;
    })
    .filter(([name]) => name !== "");
  return {
    name: form.name.trim(),
    command: form.command.trim(),
    args: args.filter((arg) => arg !== ""),
    env: Object.fromEntries(variables),
  };
}

export type Settings = {
  /** Tells one opening of the settings from the next. */
  id: number;
  chosen: Readonly<Record<Purpose, Chosen>>;
  searchKey: SearchKey;
  servers: Servers;
  pairing: Pairing;
  /** Null until the server says. */
  sharing: Sharing | null;
};

/** A model to tick. */
export type Row = {
  model: HarnessModel;
  /** Whether it was ticked before, but its agent no longer offers it. */
  gone: boolean;
};

export function keyOf({ harness, id }: HarnessModel) {
  return JSON.stringify([harness, id]);
}

/** The settings as they open, with nothing known yet. */
export function opened(id: number): Settings {
  const unread: Chosen = {
    saved: null,
    ticked: new Map(),
    saving: false,
    error: null,
  };
  return {
    id,
    chosen: { sessions: unread, children: unread },
    searchKey: { saved: null, saving: false, error: null },
    servers: { saved: null, changing: false, error: null },
    pairing: { state: "asking" },
    sharing: null,
  };
}

/**
 * The models of `agent` to choose from: those `saved` when the settings opened,
 * then the others of its `offer` in the agent's order. Ticking one moves none.
 */
export function rowsOf(
  { saved }: Chosen,
  offer: Offered | undefined,
  agent: AgentId,
): Row[] {
  const offered = new Map(
    (offer?.state === "offered" ? offer.models : []).map((model) => {
      const own = { harness: agent, ...model };
      return [keyOf(own), own] as const;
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

/** `ticked` with `model` ticked at all its efforts, or no longer ticked. */
export function toggleModel(ticked: Ticked, model: HarnessModel): Ticked {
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
  model: HarnessModel,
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
