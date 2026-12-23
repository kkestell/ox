import { ChevronsUpDown, Folder, FolderPlus, LoaderCircle } from "lucide-react";
import { useId } from "react";
import type { SessionId, SessionPhase } from "./session";
import { Approvals } from "./Approvals";
import { Button } from "./Button";
import { Composer } from "./Composer";
import styles from "./Detail.module.css";
import type { Draft } from "./groups";
import { Menu } from "./Menu";
import { draftAgent, draftSettings, sendable } from "./model";
import { AgentPicker, ModePicker, SettingsPickers } from "./Pickers";
import { Steers } from "./Steers";
import { store, useGroups, useStore } from "./store";
import { Transcript } from "./Transcript";

const placeholders: Record<SessionPhase, string> = {
  stored: "Ask anything",
  opening: "Opening…",
  ready: "Ask anything",
  running: "Steer this turn",
  closing: "Closing…",
};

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
  const stopped = useStore(
    (state) => state.server?.sessions.get(id)?.stopped ?? false,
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
  const link = useStore((state) => state.link);
  const linked = link === "open";
  const composed = useStore((state) => state.composing.get(id));
  const sending = composed?.pending ?? false;
  const settings = useStore(
    (state) => state.server?.sessions.get(id)?.settings,
  );
  const changing = useStore((state) => state.configuring.get(id));
  if (phase === null || settings === undefined) return null;
  return (
    <div className={styles.detail}>
      {history === null ? (
        // A stopped page never gets it, and says so over the detail.
        link === "stopped" ? (
          <div className={styles.spacer} />
        ) : (
          <DetailLoading />
        )
      ) : (
        // Keyed by history: a replaced one starts over at its end, and
        // inherits nothing of the last one's scrolling.
        <Transcript key={`${id}/${history}`} session={id} />
      )}
      <div className={styles.bottom}>
        <div className={styles.waiting}>
          <Steers session={id} />
          <Approvals session={id} />
        </div>
        {stopped && phase !== "running" && (
          <p role="status" className={styles.notice}>
            Stopped. It takes no messages, and its reports wait, until you send
            a prompt.
          </p>
        )}
        <div className={styles.toolbar}>
          <SettingsPickers
            settings={settings}
            changing={changing}
            disabled={
              (phase !== "ready" && phase !== "stored") ||
              archived ||
              !linked ||
              changing !== undefined
            }
            onPick={(setting, value) =>
              void store.configure(id, setting, value)
            }
          />
          {/* Any time: it decides the calls that come after. */}
          <ModePicker
            mode={mode}
            disabled={archived || !linked}
            onPick={(picked) => void store.setMode(id, picked)}
          />
        </div>
        <Composer
          text={composed?.text ?? ""}
          placeholder={
            archived ? "This session is archived." : placeholders[phase]
          }
          readOnly={sending}
          sendLabel={phase === "running" ? "Steer" : "Send"}
          sendDisabled={
            archived || !linked || sending || changing !== undefined
          }
          onChange={(text) => store.compose(id, text)}
          onSubmit={() => void store.send(id)}
          onStop={
            phase === "running" && linked
              ? () => void store.cancel(id)
              : undefined
          }
        />
      </div>
    </div>
  );
}

/** A session yet to start: where it will run, its settings, and its first prompt. */
export function DraftDetail({ draft }: { draft: Draft }) {
  const places = useGroups() ?? [];
  const linked = useStore((state) => state.link === "open");
  const agents = useStore((state) => state.server?.agents);
  const menu = useId();
  const current = places.find((place) => place.path === draft.cwd);
  const agent = draftAgent(draft, agents);
  const settings = draftSettings(draft, agent);
  const pending = draft.pending !== false;
  return (
    <div className={styles.detail}>
      <div className={styles.spacer} />
      <div className={styles.bottom}>
        <div className={styles.toolbar}>
          <Button
            className={styles.picker}
            aria-label="Workspace"
            aria-haspopup="menu"
            popoverTarget={menu}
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
          {/* Alone, an agent needs no picker, unless the draft's is gone. */}
          {agents !== undefined &&
            (agents.length > 1 ||
              (draft.agent !== null && agent === undefined)) && (
              <AgentPicker
                agents={agents}
                agent={draft.agent ?? agents[0]?.id ?? ""}
                disabled={pending}
                onPick={(picked) => store.chooseAgent(draft.id, picked)}
              />
            )}
          {agent?.status.state === "ready" && settings !== null ? (
            <SettingsPickers
              settings={settings}
              disabled={pending}
              onPick={(setting, value) =>
                store.editDraft(draft.id, {
                  settings: settings.map((each) =>
                    each.id === setting ? { ...each, value } : each,
                  ),
                })
              }
            />
          ) : (
            agent?.status.state === "starting" && (
              <span role="status" className={styles.picker}>
                <LoaderCircle aria-hidden className="spin" />
                Starting {agent.name}…
              </span>
            )
          )}
          <ModePicker
            mode={draft.mode}
            disabled={pending}
            onPick={(mode) => store.editDraft(draft.id, { mode })}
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
          placeholder="What should this session do?"
          readOnly={pending}
          sendDisabled={!sendable(draft, agent) || !linked}
          onChange={(text) => store.editDraft(draft.id, { text })}
          onSubmit={() => void store.submitDraft(draft.id)}
        />
      </div>
    </div>
  );
}
