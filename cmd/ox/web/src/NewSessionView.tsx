import { createSignal, Show } from "solid-js";
import { createImageDrop } from "./Attachments";
import type { Listing } from "./Changes";
import { PromptBox } from "./Composer";
import type { SavedDraft } from "./drafts";
import { newID } from "./id";
import { useOx } from "./ox";
import { type Defaults, notRepository } from "./protocol";
import { SubmittedPrompt } from "./SessionView";
import { type ModelChoice, ModelPicker, Select } from "./SettingsFields";

// A submitted draft lives on the page through navigation and reconnect. Its
// composer belongs to the same control that the new session will use.
// A saved draft seeds its text and settings.
export function createDraft(workspaceId: string, ox: ReturnType<typeof useOx>, saved?: SavedDraft) {
  const id = newID();
  const control = ox.control(id);
  if (saved) control.setText(saved.text);
  const [chosen, setChoice] = createSignal<Defaults | undefined>(saved?.choice);
  const choice = () => chosen() ?? ox.state.defaults;
  const [worktree, setWorktree] = createSignal(saved?.worktree ?? true);
  // saved is the draft's mirror for storage; a draft with no text has none.
  const mirror = (): SavedDraft | undefined =>
    control.text().trim() === ""
      ? undefined
      : { workspace_id: workspaceId, text: control.text(), choice: chosen(), worktree: worktree() };
  return { workspaceId, id, control, chosen, choice, setChoice, worktree, setWorktree, saved: mirror };
}

// locations are where a new session runs: the workspace directory, or a
// worktree of its own.
const local = { id: "local", name: "Local" };
const worktree = { id: "worktree", name: "Worktree" };

export type Draft = ReturnType<typeof createDraft>;

export function NewSessionView(props: { draft: Draft; listing: Listing; onCreated(): void }) {
  const ox = useOx();
  const draft = props.draft;
  // A worktree needs a Git repository, which the listing's error says the
  // workspace is not. The draft keeps the user's choice; the view shows and
  // sends what the workspace offers.
  const worktreeOffered = () => props.listing.error() !== notRepository;
  const location = () => (draft.worktree() && worktreeOffered() ? "worktree" : "local");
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
    const choice = draft.choice();
    if (!choice) return;
    const { harness, ...settings } = choice;
    draft.control.create(draft.workspaceId, harness, settings, location() === "worktree", props.onCreated);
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
              disabled={!draft.control.canCreate() || !draft.control.sendable()}
            />
          )}
        </PromptBox>
        <div class="status-line">
          <Select
            name="worktree"
            label="Location"
            options={worktreeOffered() ? [local, worktree] : [local]}
            value={location()}
            disabled={!draft.control.canCreate()}
            onChange={(location) => draft.setWorktree(location === "worktree")}
          />
        </div>
      </div>
    </>
  );
}
