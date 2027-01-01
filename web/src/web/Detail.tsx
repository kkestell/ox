import {
  ChevronsUpDown,
  Folder,
  FolderPlus,
  LoaderCircle,
  TriangleAlert,
} from "lucide-react";
import { type DragEvent, useId } from "react";
import type { Agent, AgentId, SessionId } from "./session";
import { Approvals } from "./Approvals";
import { Button } from "./Button";
import { Composer, type Mode } from "./Composer";
import styles from "./Detail.module.css";
import { FindBar } from "./FindBar";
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
import { useUnarchive } from "./sessionActions";
import { store, useGroups, useStore } from "./store";
import { StartingTranscript, Transcript } from "./Transcript";
import type { Composed } from "./unsent";
import { contextOf, limitsOf } from "./usage";
import { UsageBars } from "./UsageBars";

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

/** The agent `id`, called by its ID if oxd no longer runs it. */
const agentOf = (agents: readonly Agent[], id: AgentId): Agent =>
  agents.find((agent) => agent.id === id) ?? { id, name: id };

/** Over the composer: what went wrong with what the user did there. */
function ComposerError({ children }: { children: string }) {
  return (
    <p role="status" className={`${styles.notice} ${styles.error}`}>
      <TriangleAlert aria-hidden />
      <span>{children}</span>
    </p>
  );
}

/** After the model picker: how much of its context window a session uses. */
function ContextUse({ percent }: { percent: number }) {
  const label = `${percent}% of the context window used`;
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className={styles.context}
    >
      {percent}%
    </span>
  );
}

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
  const unarchive = useUnarchive(id);
  const composed = useStore((state) => state.composing.get(id));
  // The composer holds it instead, and what was composed comes back after it.
  const edit = useStore((state) => state.editing.get(id));
  const { text, images } = edit ?? composed ?? { text: "", images: [] };
  const sending = useStore((state) => state.sending.has(id));
  const saving = edit?.pending === true;
  const error = useStore((state) => state.errors.get(id));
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
  const context = useStore((state) => {
    const session = state.server?.sessions.get(id);
    return session ? contextOf(session) : null;
  });
  const on = useStore((state) => state.server?.sessions.get(id)?.agent);
  const cwd = useStore((state) => state.server?.sessions.get(id)?.cwd);
  const phone = useStore((state) => state.onePane);
  const finding = useStore((state) => state.find?.path === null);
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
  const change = (to: Partial<Composed>) =>
    edit ? store.revise(id, to) : store.compose(id, to);
  const readOnly = archived || saving;
  const drop = dropTarget(
    readOnly ? undefined : (files) => change({ images: [...images, ...files] }),
  );
  const composing: Mode = archived
    ? { kind: "archived", onUnarchive: unarchive }
    : edit
      ? {
          kind: "edit",
          prompt: edit.prompt,
          onCancel: () => store.cancelEdit(id),
          onSave: () => void store.saveEdit(id),
        }
      : running
        ? {
            kind: "turn",
            onStop: linked ? () => void store.cancel(id) : undefined,
          }
        : { kind: "prompt" };
  return (
    <div className={styles.detail} {...drop}>
      {!phone && <FindBar path={null} />}
      {history === null ? (
        <DetailLoading />
      ) : (
        // Keyed by history: a replaced one starts over at its end, and
        // inherits nothing of the last one's scrolling.
        <Transcript key={`${id}/${history}`} session={id} />
      )}
      {phone && <FindBar path={null} />}
      <div className={styles.bottom} hidden={phone && finding}>
        <div className={styles.waiting}>
          <Approvals session={id} />
        </div>
        {error !== undefined ? (
          <ComposerError>{error}</ComposerError>
        ) : (
          refused !== null && (
            <ComposerError>{`Can’t change settings: ${refused}`}</ComposerError>
          )
        )}
        <Composer
          text={text}
          images={images}
          directory={cwd}
          placeholder={
            archived
              ? ""
              : edit
                ? "Edit queued prompt"
                : running
                  ? "Steer this turn"
                  : "Ask anything"
          }
          readOnly={readOnly}
          mode={composing}
          sendDisabled={readOnly || !linked || (sending && !edit)}
          onChange={change}
          onSubmit={(submit) => void store.send(id, submit)}
        >
          <Queue session={id} />
        </Composer>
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
            {context !== null && <ContextUse percent={context} />}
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
  const starting = draft.pending === "starting";
  const error = useStore((state) => state.errors.get(draft.id));
  const drop = dropTarget(
    pending
      ? undefined
      : (files) =>
          store.editDraft(draft.id, { images: [...draft.images, ...files] }),
  );
  return (
    <div className={styles.detail} {...drop}>
      {starting ? (
        <StartingTranscript text={draft.text} images={draft.images} />
      ) : (
        <div className={styles.spacer} />
      )}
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
        </div>
        {error !== undefined && <ComposerError>{error}</ComposerError>}
        <Composer
          text={starting ? "" : draft.text}
          images={starting ? [] : draft.images}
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
