import { ChevronsUpDown, Folder, FolderPlus, LoaderCircle } from "lucide-react";
import { type DragEvent, useId } from "react";
import type { Agent, AgentId, SessionId, SessionPhase } from "./session";
import { Approvals } from "./Approvals";
import { Button } from "./Button";
import { Composer } from "./Composer";
import styles from "./Detail.module.css";
import type { Draft } from "./groups";
import { keepFocus } from "./keyboard";
import { Menu } from "./Menu";
import { sendable } from "./model";
import { ModelPicker } from "./ModelPicker";
import { ModePicker } from "./ModePicker";
import {
  missingModel,
  modelGroups,
  narrowSettings,
  settingsAfter,
  settingsOf,
} from "./offer";
import { Queue } from "./Queue";
import { Steers } from "./Steers";
import { store, useGroups, useStore } from "./store";
import { Transcript } from "./Transcript";
import { limitsOf } from "./usage";
import { UsageBars } from "./UsageBars";

const placeholders: Record<SessionPhase, string> = {
  stored: "Ask anything",
  opening: "Opening…",
  ready: "Ask anything",
  running: "Steer this turn",
  closing: "Closing…",
};

/**
 * Makes an element take the files dropped on it, or none without `onDrop`.
 * Left to the browser, a dropped file would replace the page.
 */
function dropTarget(onDrop: ((files: readonly File[]) => void) | undefined) {
  const withFiles =
    (then: (data: DataTransfer) => void) => (event: DragEvent) => {
      if (!event.dataTransfer.types.includes("Files")) return;
      event.preventDefault();
      then(event.dataTransfer);
    };
  return {
    onDragOver: withFiles((data) => {
      data.dropEffect = onDrop ? "copy" : "none";
    }),
    onDrop: withFiles((data) => onDrop?.([...data.files])),
  };
}

/** The agent `id`, called by its ID if urd no longer runs it. */
const agentOf = (agents: readonly Agent[], id: AgentId): Agent =>
  agents.find((agent) => agent.id === id) ?? { id, name: id };

/** The detail while what it shows is on its way. */
function DetailLoading() {
  return (
    <div className={styles.loading} role="status">
      <LoaderCircle aria-label="Loading" className="spin" />
    </div>
  );
}

/**
 * A listed session: its conversation and where to continue it. The composer
 * shows whether or not the history has arrived, so what the user typed can
 * always be read and copied.
 */
export function SessionDetail({ id }: { id: SessionId }) {
  // From the listing, not the watched session, whose entries change with
  // every streamed chunk; only the transcript shows them.
  const phase = useStore(
    (state) => state.server?.sessions.get(id)?.phase ?? null,
  );
  const archived = useStore(
    (state) => state.server?.sessions.get(id)?.archived ?? false,
  );
  const mode = useStore(
    (state) => state.server?.sessions.get(id)?.mode ?? "manual",
  );
  /** Which history the transcript shows, or null until it has arrived. */
  const history = useStore((state) =>
    state.server?.watched?.id === id ? state.server.resets : null,
  );
  const linked = useStore((state) => state.link === "open");
  const composed = useStore((state) => state.composing.get(id));
  // The composer holds it instead, and what was composed comes back after it.
  const edit = useStore((state) => state.editing.get(id));
  const prompt = edit ?? composed;
  const images = prompt?.images ?? [];
  const sending = prompt?.pending === true;
  const settings = useStore(
    (state) => state.server?.sessions.get(id)?.settings,
  );
  const pending = useStore((state) => state.server?.sessions.get(id)?.pending);
  const refused = useStore(
    (state) => state.server?.sessions.get(id)?.refused ?? null,
  );
  const limits = useStore((state) => {
    const session = state.server?.sessions.get(id);
    if (!state.server || !session || session.archived) return undefined;
    const { agent, settings, pending } = session;
    return limitsOf(state.server.usage, agent, settings, pending);
  });
  const on = useStore((state) => state.server?.sessions.get(id)?.agent);
  const cwd = useStore((state) => state.server?.sessions.get(id)?.cwd);
  const agents = useStore((state) => state.server?.agents) ?? [];
  const chosen = useStore((state) => state.server?.chosen) ?? [];
  const offer = useStore((state) =>
    on === undefined ? undefined : state.offers.get(on),
  );
  if (
    phase === null ||
    settings === undefined ||
    pending === undefined ||
    on === undefined ||
    cwd === undefined
  ) {
    return null;
  }
  const agent = agentOf(agents, on);
  const next = settingsAfter(settings, pending, offer);
  const picking = narrowSettings(next, on, chosen);
  const models =
    picking.find((setting) => setting.id === "model")?.choices ?? [];
  const running = phase === "running";
  const change = (to: { text: string } | { images: readonly File[] }) =>
    edit ? store.revise(id, to) : store.compose(id, to);
  const drop = dropTarget(
    sending ? undefined : (files) => change({ images: [...images, ...files] }),
  );
  return (
    <div className={styles.detail} {...drop}>
      {history === null ? (
        <DetailLoading />
      ) : (
        // Keyed by history: a replaced one starts over at its end, and
        // inherits nothing of the last one's scrolling.
        <Transcript key={`${id}/${history}`} session={id} />
      )}
      <div className={styles.bottom}>
        <div className={styles.waiting}>
          <Steers session={id} />
          <Approvals session={id} />
          <Queue session={id} />
        </div>
        {refused !== null && (
          <p role="status" className={styles.notice}>
            Can’t change settings: {refused}
          </p>
        )}
        {edit && (
          <div role="status" className={styles.notice}>
            <p>
              Editing a queued prompt. If its turn begins first, it goes as it
              was.
            </p>
            <Button disabled={sending} onClick={() => store.cancelEdit(id)}>
              Cancel
            </Button>
          </div>
        )}
        <Composer
          // Anew for each, so the keyboard goes to it.
          key={edit?.prompt}
          text={prompt?.text ?? ""}
          images={images}
          directory={cwd}
          placeholder={
            archived
              ? "This session is archived."
              : edit
                ? "Edit the queued prompt"
                : placeholders[phase]
          }
          readOnly={sending}
          sendLabel={edit ? "Save" : running ? "Steer" : "Send"}
          sendDisabled={archived || !linked || sending}
          onChange={change}
          onSubmit={() => void (edit ? store.saveEdit(id) : store.send(id))}
          onQueue={
            running && !edit ? () => void store.send(id, true) : undefined
          }
          onStop={running && linked ? () => void store.cancel(id) : undefined}
        />
        <div className={styles.strip}>
          <div className={styles.pickers}>
            <ModelPicker
              agent={agent}
              groups={[{ agent, models, note: null }]}
              settings={picking}
              disabled={archived || !linked}
              onOpen={() => void store.askAgent(on)}
              onModel={(_, model) => void store.switchModel(id, model)}
              onEffort={(effort) => void store.configure(id, "effort", effort)}
            />
            {/* Any time: it decides the calls that come after. */}
            <ModePicker
              mode={mode}
              disabled={archived || !linked}
              onPick={(picked) => void store.setMode(id, picked)}
            />
          </div>
          {limits && <UsageBars limits={limits} />}
        </div>
      </div>
    </div>
  );
}

/** A session yet to start: where it will run, its settings, and its first prompt. */
export function DraftDetail({ draft }: { draft: Draft }) {
  const places = useGroups() ?? [];
  const linked = useStore((state) => state.link === "open");
  const agents = useStore((state) => state.server?.agents) ?? [];
  const chosen = useStore((state) => state.server?.chosen) ?? [];
  const menu = useId();
  const current = places.find((place) => place.path === draft.cwd);
  const offers = useStore((state) => state.offers);
  const offer = offers.get(draft.agent);
  const missing = missingModel(offer, draft.picks);
  const ready = useStore((state) => sendable(draft, state));
  const settings = narrowSettings(
    settingsOf(offer, draft.picks),
    draft.agent,
    chosen,
  );
  const limits = useStore(
    (state) =>
      state.server && limitsOf(state.server.usage, draft.agent, settings),
  );
  const pending = draft.pending !== false;
  const drop = dropTarget(
    pending
      ? undefined
      : (files) =>
          store.editDraft(draft.id, { images: [...draft.images, ...files] }),
  );
  return (
    <div className={styles.detail} {...drop}>
      <div className={styles.spacer} />
      <div className={styles.bottom}>
        {missing !== undefined && (
          <p role="status" className={styles.notice}>
            {missing} is no longer available. Choose another model to send this
            draft.
          </p>
        )}
        {offer?.state === "failed" && (
          <div role="status" className={styles.notice}>
            <p>{offer.message}</p>
            <Button
              disabled={pending || !linked}
              onClick={() => store.askModels()}
            >
              Retry
            </Button>
          </div>
        )}
        <div className={styles.toolbar}>
          <Button
            className={styles.picker}
            aria-label="Workspace"
            aria-haspopup="menu"
            popoverTarget={menu}
            onMouseDown={keepFocus}
            disabled={pending}
            title={draft.cwd}
          >
            <Folder aria-hidden />
            {current?.name ?? draft.cwd}
            <ChevronsUpDown aria-hidden />
          </Button>
          <Menu
            id={menu}
            label="Workspace"
            align="start"
            items={[
              ...places.map((place) => ({
                // Absolute, so never the same as the action's id below.
                id: place.path,
                label: place.name,
                checked: place.path === draft.cwd,
                onSelect: () => store.editDraft(draft.id, { cwd: place.path }),
              })),
              {
                id: "add",
                label: "Add Workspace…",
                icon: FolderPlus,
                onSelect: () => store.showAddWorkspace(draft.id),
              },
            ]}
          />
          {draft.pending === "starting" && (
            <span role="status" className={styles.picker}>
              <LoaderCircle aria-hidden className="spin" />
              Starting…
            </span>
          )}
        </div>
        <Composer
          text={draft.text}
          images={draft.images}
          directory={draft.cwd}
          placeholder="What should this session do?"
          readOnly={pending}
          sendDisabled={!ready || !linked}
          onChange={(change) => store.editDraft(draft.id, change)}
          onSubmit={() => void store.submitDraft(draft.id)}
        />
        <div className={styles.strip}>
          <div className={styles.pickers}>
            <ModelPicker
              agent={agentOf(agents, draft.agent)}
              groups={modelGroups(agents, offers, chosen)}
              settings={settings}
              busy={offer?.state === "asking" && "Loading models"}
              disabled={pending}
              onOpen={() => store.askModels()}
              onModel={(agent, model) =>
                store.chooseModel(draft.id, agent, model)
              }
              onEffort={(effort) => store.chooseEffort(draft.id, effort)}
            />
            <ModePicker
              mode={draft.mode}
              disabled={pending}
              onPick={(mode) => store.editDraft(draft.id, { mode })}
            />
          </div>
          {limits && <UsageBars limits={limits} />}
        </div>
      </div>
    </div>
  );
}
