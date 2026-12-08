import { createEffect, createMemo, createSignal, createStore, onSettled, Show, untrack } from "solid-js";
import { createImageDrop } from "./Attachments";
import { Composer } from "./Composer";
import type { Sent } from "./chat";
import { Disconnected } from "./connection";
import { loadDrafts, nextDraftSlot, type SavedDraft, saveDrafts } from "./drafts";
import { Icon, type SymbolName } from "./Icon";
import {
  type Catalog,
  type NewSessionForm,
  newSessionForm,
  offered,
  type Repository,
  settleRepository,
} from "./newSession";
import { directoryName, useOx } from "./ox";
import { type MenuEntry, NewSessionMenus, PullDown } from "./SettingsFields";
import { draftLabel } from "./sidebarModel";
import { SubmittedPrompt } from "./Transcript";
import { StatusLine } from "./Usage";

type Ox = ReturnType<typeof useOx>;

// NewSession is a new-session draft, from when the user starts it until its
// session is created, the user discards it, or its workspace is removed. Its
// text, images, error, and creation live in its control. Once oxd creates
// its session, created holds the session's ID and sent prompt until the page
// lists the session.
function createNewSession(ox: Ox, slot: string, initial: NewSessionForm) {
  const control = ox.draftControl();
  const [form, setForm] = createSignal(initial);
  const [repository, setRepository] = createSignal<Repository>("unknown");
  const [created, setCreated] = createSignal<{ sessionId: string; sent: Sent }>();
  // askRepository asks whether the workspace is in a repository. When oxd
  // cannot say, as for a workspace removed meanwhile, the session runs in the
  // workspace directory. A question the lost connection cut off stays
  // unknown, to be asked on the next.
  const askRepository = () => {
    const workspace = form().workspace_id;
    const probe = { kind: "asking" } as const;
    setRepository(probe);
    ox.repository(workspace).then(
      (answer) => {
        setRepository((current) => settleRepository(current, probe, answer));
      },
      (e: Error) => {
        setRepository((current) => settleRepository(current, probe, e instanceof Disconnected ? "unknown" : false));
      },
    );
  };
  const offersWorktree = () => repository() === true;
  return {
    id: slot,
    control,
    form,
    repository,
    askRepository,
    offersWorktree,
    created,
    // label is the draft's sidebar title, or undefined while the sidebar does
    // not list it: its prompt holds neither text nor an image, nor is being
    // created.
    label: () => {
      const pending = control.creating() ? control.outgoing() : created()?.sent.prompt;
      if (control.sendable()) return draftLabel(control.text());
      return pending ? draftLabel(pending.text) : undefined;
    },
    // edit replaces the form while no creation is in flight. A new workspace
    // takes a new question about its repository.
    edit(next: NewSessionForm) {
      if (control.creating() || created()) return;
      const moved = next.workspace_id !== form().workspace_id;
      setForm(next);
      if (moved) setRepository("unknown");
    },
    canCreate: () => typeof repository() === "boolean" && !created() && control.canCreate(),
    // create sends the draft's prompt in session/create with its settings,
    // and a worktree only when the user chose one in a repository. The new
    // session takes the draft's composer as it stands then.
    create() {
      if (typeof repository() !== "boolean" || created() || !control.canCreate()) return;
      control.create(form(), form().worktree && offersWorktree(), (sessionId, sent) => {
        ox.control(sessionId).adopt(sent, control.composer());
        setCreated({ sessionId, sent });
      });
    },
  };
}

export type NewSession = ReturnType<typeof createNewSession>;

// createNewSessions holds the page's new-session drafts, oldest first, and
// keeps those the sidebar lists across reloads.
export function createNewSessions(ox: Ox, storageError: (message: string) => void) {
  const [state, setState] = createStore<{ drafts: NewSession[] }>({ drafts: [] });
  const drafts = () => state.drafts;
  const [loaded, setLoaded] = createSignal(false);
  const find = (id: string | undefined) => drafts().find((d) => d.id === id);
  const drop = (draft: NewSession) => {
    setState((s) => {
      s.drafts = s.drafts.filter((d) => d.id !== draft.id);
    });
    draft.control.dispose();
  };

  let previous: SavedDraft[] = [];
  onSettled(() => {
    loadDrafts().then(
      (saved) => {
        previous = saved;
        const restored = saved.flatMap((s) => {
          if (!s.text.trim() && !s.images.length) return [];
          const draft = createNewSession(ox, s.id, s.form);
          draft.control.setText(s.text);
          draft.control.restoreImages(s.images);
          return [draft];
        });
        setState((s) => {
          s.drafts.unshift(...restored);
        });
        setLoaded(true);
      },
      (error: Error) => storageError(`Could not load drafts: ${error.message}`),
    );
  });

  // A draft whose workspace is gone ends, and a restored draft's settings
  // follow the defaults when the catalog no longer offers them. Before the
  // first workspace list arrives the store is empty, so neither is known.
  createEffect(
    () => (ox.ready() ? drafts().filter((d) => !ox.listsWorkspace(d.form().workspace_id)) : []),
    (removed) => {
      for (const d of removed) drop(d);
    },
  );
  createEffect(
    () => {
      const catalog = ox.state;
      return ox.ready() ? drafts().filter((d) => !offered(d.form(), catalog)) : [];
    },
    (stale) => {
      const defaults = ox.state.defaults;
      if (!defaults) return;
      for (const d of stale) d.edit({ ...d.form(), ...defaults });
    },
  );

  // Storage holds the drafts the sidebar lists, saved one write at a time.
  let saving = Promise.resolve();
  createEffect(
    () =>
      loaded()
        ? drafts().flatMap((d): SavedDraft[] =>
            d.control.sendable() && !d.created()
              ? [{ id: d.id, form: d.form(), text: d.control.text(), images: [...d.control.images()] }]
              : [],
          )
        : undefined,
    (saved) => {
      if (!saved) return;
      saving = saving
        .then(async () => {
          await saveDrafts(saved, previous);
          previous = saved;
        })
        .catch((error: Error) => storageError(`Could not save drafts: ${error.message}`));
    },
  );

  return {
    list: drafts,
    loaded,
    find,
    // open returns an empty draft to show. The shown draft serves while the
    // sidebar does not list it, moving to workspace when one is given.
    // Otherwise a new draft starts in workspace, or else in the shown draft's
    // or session's, or else the first.
    open(shown: { draft?: NewSession; workspace?: string }, workspace?: string): NewSession | undefined {
      const defaults = ox.state.defaults;
      const workspaces = ox.workspaces();
      if (!defaults || !workspaces.length) return undefined;
      const current = shown.draft;
      if (current && current.label() === undefined) {
        if (workspace && workspaces.some((w) => w.id === workspace))
          current.edit({ ...current.form(), workspace_id: workspace });
        return current;
      }
      const wanted = workspace ?? current?.form().workspace_id ?? shown.workspace;
      const id = workspaces.find((w) => w.id === wanted)?.id ?? workspaces[0].id;
      let slot: string;
      try {
        slot = nextDraftSlot();
      } catch (error) {
        storageError(`Could not open draft: ${(error as Error).message}`);
        return undefined;
      }
      const draft = createNewSession(ox, slot, newSessionForm(id, defaults));
      setState((s) => {
        s.drafts.push(draft);
      });
      return draft;
    },
    // canDiscard is whether the user can discard a draft: no creation is in
    // flight.
    canDiscard: (draft: NewSession) => !draft.control.creating(),
    discard(draft: NewSession) {
      if (!draft.control.creating()) drop(draft);
    },
    // leave ends a draft the selection left with nothing in it.
    leave(draft: NewSession) {
      if (draft.label() === undefined && !draft.control.creating()) drop(draft);
    },
    // done ends a created draft once the page lists its session.
    done: drop,
  };
}

export type NewSessions = ReturnType<typeof createNewSessions>;

// NewSessionView is a draft: its pending prompt while its session is being
// created, its rows for the workspace and worktree, and its composer.
export function NewSessionView(props: { draft: NewSession; onAddWorkspace?(): void }) {
  const ox = useOx();
  const draft = untrack(() => props.draft);
  const control = draft.control;
  // A shown draft asks whether its workspace is in a repository once oxd can
  // answer.
  createEffect(
    () => ox.ready() && draft.repository() === "unknown",
    (ask) => {
      if (ask) draft.askRepository();
    },
  );
  const pending = createMemo(() => (control.creating() ? control.outgoing() : draft.created()?.sent.prompt));
  const drop = createImageDrop(control, () => true);
  const catalog = (): Catalog | undefined => {
    const { harnesses, permission_modes, defaults } = ox.state;
    return defaults && { harnesses, permission_modes, defaults };
  };
  return (
    <>
      <div
        class="log"
        role="log"
        aria-label="Transcript"
        onDragOver={drop.handlers.onDragOver}
        onDragLeave={drop.handlers.onDragLeave}
        onDrop={drop.handlers.onDrop}
      >
        <Show when={pending()} keyed>
          {(prompt) => (
            <div class="transcript">
              <section class="queue" aria-label="Pending">
                <SubmittedPrompt prompt={prompt} />
              </section>
            </div>
          )}
        </Show>
      </div>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: a drop attaches images, which Attach Image and a paste attach from the keyboard. */}
      <div
        class="composer-area"
        onDragOver={drop.handlers.onDragOver}
        onDragLeave={drop.handlers.onDragLeave}
        onDrop={drop.handlers.onDrop}
      >
        <DraftRows draft={draft} onAddWorkspace={props.onAddWorkspace} />
        <Composer
          control={control}
          harness={draft.form().harness}
          canSend={draft.canCreate()}
          onSend={() => draft.create()}
          dragging={drop.dragging()}
          autofocus
          settings={
            <Show when={catalog()}>
              {(c) => (
                <NewSessionMenus
                  form={draft.form()}
                  catalog={c()}
                  disabled={control.creating() || draft.created() !== undefined}
                  onChange={(form) => draft.edit(form)}
                />
              )}
            </Show>
          }
        />
        <StatusLine />
      </div>
    </>
  );
}

// DraftRows are the draft's choices above the composer: the workspace, and in
// a repository whether the session works in a new worktree or locally. Each
// is a row that opens a menu of its choices.
function DraftRows(props: { draft: NewSession; onAddWorkspace?(): void }) {
  const ox = useOx();
  const draft = props.draft;
  const disabled = () => draft.control.creating() || draft.created() !== undefined;
  const workspace = () => ox.workspaces().find((w) => w.id === draft.form().workspace_id);
  const workspaces = (): MenuEntry[] => [
    ...ox.workspaces().map(
      (w): MenuEntry => ({
        kind: "choice",
        label: directoryName(w.path),
        checked: w.id === draft.form().workspace_id,
        onChoose: () => draft.edit({ ...draft.form(), workspace_id: w.id }),
      }),
    ),
    ...(props.onAddWorkspace
      ? ([
          { kind: "divider" },
          { kind: "action", label: "Add Workspace…", icon: "folder.badge.plus", onChoose: props.onAddWorkspace },
        ] satisfies MenuEntry[])
      : []),
  ];
  const worktrees = (): MenuEntry[] =>
    (
      [
        [true, "New Worktree", "arrow.triangle.branch"],
        [false, "Work Locally", "laptopcomputer"],
      ] as const
    ).map(([value, label, icon]) => ({
      kind: "choice",
      label,
      icon,
      checked: draft.form().worktree === value,
      onChoose: () => draft.edit({ ...draft.form(), worktree: value }),
    }));
  return (
    <div class="draft-rows">
      <PullDown
        name="Workspace"
        class="draft-row"
        busy={typeof draft.repository() !== "boolean"}
        disabled={disabled()}
        entries={workspaces()}
        label={<DraftRow title={workspace() ? directoryName(workspace()?.path ?? "") : "Workspace"} icon="folder" />}
      />
      <Show when={draft.offersWorktree()}>
        <PullDown
          name="Worktree"
          class="draft-row"
          disabled={disabled()}
          entries={worktrees()}
          label={
            <DraftRow
              title={draft.form().worktree ? "New Worktree" : "Work Locally"}
              icon={draft.form().worktree ? "arrow.triangle.branch" : "laptopcomputer"}
            />
          }
        />
      </Show>
    </div>
  );
}

function DraftRow(props: { title: string; icon: SymbolName }) {
  return (
    <>
      <span class="row-icon">
        <Icon name={props.icon} />
      </span>
      <span>{props.title}</span>
      <span class="chevrons">
        <Icon name="chevron.up.chevron.down" />
      </span>
    </>
  );
}
