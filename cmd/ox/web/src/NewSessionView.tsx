import { createEffect, createSignal, Show } from "solid-js";
import { createImageDrop } from "./Attachments";
import { PromptBox } from "./Composer";
import { Disconnected } from "./connection";
import type { SavedDraft } from "./drafts";
import { useOx } from "./ox";
import type { Defaults } from "./protocol";
import { type ModelChoice, ModelPicker, Select } from "./SettingsFields";
import type { Outgoing } from "./sessionControl";
import { SubmittedPrompt } from "./Transcript";

// A draft's ID names its control on this page alone, so a count suffices.
let drafts = 0;

// Repository is whether a draft's workspace can have worktrees: unknown until
// workspace/get answers. A refused question runs the session in the workspace,
// as Ox.app does; one the lost connection cut off is asked again.
type Repository = "unknown" | "asking" | "repository" | "none";

// A draft lives on the page through navigation and reconnect, under a control
// of its own. Once oxd records the session it creates, created holds the
// session's ID until the page lists the session and drops the draft. A saved
// draft seeds its text and settings.
export function createDraft(workspaceId: string, ox: ReturnType<typeof useOx>, saved?: SavedDraft) {
  const id = `draft-${++drafts}`;
  const control = ox.control(id);
  const [created, setCreated] = createSignal<string>();
  if (saved) control.setText(saved.text);
  const [chosen, setChoice] = createSignal<Defaults | undefined>(saved?.choice);
  const choice = () => chosen() ?? ox.state.defaults;
  const [worktree, setWorktree] = createSignal(saved?.worktree ?? true);
  const [repository, setRepository] = createSignal<Repository>("unknown");
  const askRepository = () => {
    if (repository() !== "unknown") return;
    setRepository("asking");
    ox.repository(workspaceId).then(
      (answer) => setRepository(answer ? "repository" : "none"),
      (e: Error) => setRepository(e instanceof Disconnected ? "unknown" : "none"),
    );
  };
  // saved is the draft's mirror for storage; a draft with no text has none.
  const mirror = (): SavedDraft | undefined =>
    control.text().trim() === ""
      ? undefined
      : { workspace_id: workspaceId, text: control.text(), choice: chosen(), worktree: worktree() };
  // create creates the draft's session, whose control takes the first prompt
  // and what the draft's composer holds by then.
  const create = (harness: string, settings: Omit<Defaults, "harness">, inWorktree: boolean) =>
    control.create(workspaceId, harness, settings, inWorktree, (sessionId: string, prompt: Outgoing) => {
      ox.control(sessionId).adopt(prompt, { text: control.text(), images: control.images() });
      setCreated(sessionId);
    });
  return {
    workspaceId,
    id,
    control,
    chosen,
    choice,
    setChoice,
    worktree,
    setWorktree,
    repository,
    askRepository,
    created,
    send() {
      const selected = choice();
      if (
        !selected ||
        repository() === "unknown" ||
        repository() === "asking" ||
        !control.canCreate() ||
        !control.sendable()
      )
        return;
      const { harness, ...settings } = selected;
      create(harness, settings, worktree() && repository() === "repository");
    },
    saved: mirror,
  };
}

// locations are where a new session runs: the workspace directory, or a
// worktree of its own.
const local = { id: "local", name: "Local" };
const worktree = { id: "worktree", name: "Worktree" };

export type Draft = ReturnType<typeof createDraft>;

export function NewSessionView(props: { draft: Draft }) {
  const ox = useOx();
  const draft = props.draft;
  // A worktree needs a Git repository with a commit, which oxd says whether
  // the workspace has. The draft keeps the user's choice; the view shows and
  // sends what the workspace offers, once oxd has said.
  createEffect(
    () => ox.ready() && draft.repository() === "unknown",
    (ask) => {
      if (ask) draft.askRepository();
    },
  );
  const known = () => draft.repository() === "repository" || draft.repository() === "none";
  const worktreeOffered = () => draft.repository() === "repository";
  const location = () => (draft.worktree() && worktreeOffered() ? "worktree" : "local");
  const canCreate = () => known() && draft.control.canCreate();
  // The prompt being created shows pending until the view moves to its session.
  const creating = () => {
    return draft.control.creating() ? draft.control.outgoing() : undefined;
  };
  // A draft keeps its permission mode through a change of harness, since
  // every harness takes every mode.
  const pick = (value: ModelChoice) => {
    const choice = draft.choice();
    if (choice) draft.setChoice({ ...choice, ...value });
  };
  const create = (event: SubmitEvent) => {
    event.preventDefault();
    draft.send();
  };
  const drop = createImageDrop(draft.control, () => true);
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
        <Show when={creating()} keyed>
          {(prompt) => (
            <div class="transcript">
              <section class="queue" aria-label="Pending">
                <SubmittedPrompt prompt={prompt} />
              </section>
            </div>
          )}
        </Show>
      </div>
      <Show when={draft.control.error()}>{(error) => <p role="alert">{error()}</p>}</Show>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: a drop attaches images, which Attach Image and a paste attach from the keyboard. */}
      <div
        class="composer"
        onDragOver={drop.handlers.onDragOver}
        onDragLeave={drop.handlers.onDragLeave}
        onDrop={drop.handlers.onDrop}
      >
        <PromptBox
          control={draft.control}
          onSubmit={create}
          dragging={drop.dragging()}
          autofocus
          settings={
            <Show when={draft.choice()}>
              {(choice) => (
                <>
                  <ModelPicker
                    harnesses={ox.state.harnesses}
                    value={choice()}
                    disabled={!draft.control.canCreate()}
                    onChange={pick}
                  />
                  <Select
                    name="permission_mode"
                    label="Permission mode"
                    options={ox.state.permission_modes}
                    value={choice().permission_mode}
                    disabled={!draft.control.canCreate()}
                    onChange={(mode) => draft.setChoice({ ...choice(), permission_mode: mode })}
                  />
                </>
              )}
            </Show>
          }
        >
          {(form) => (
            <button
              type="submit"
              form={form}
              class="icon send"
              aria-label="Send"
              title="Send"
              disabled={!canCreate() || !draft.control.sendable()}
            />
          )}
        </PromptBox>
        <div class="status-line">
          <Select
            name="worktree"
            label="Location"
            options={worktreeOffered() ? [local, worktree] : [local]}
            value={location()}
            disabled={!canCreate()}
            onChange={(location) => draft.setWorktree(location === "worktree")}
          />
        </div>
      </div>
    </>
  );
}
