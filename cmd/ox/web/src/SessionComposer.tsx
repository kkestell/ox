import { For, Show } from "solid-js";
import { ApprovalRequest } from "./ApprovalRequest";
import type { createImageDrop } from "./Attachments";
import { PromptBox } from "./Composer";
import { type Session, useOx } from "./ox";
import type { Settings } from "./protocol";
import { ModelPicker, Select } from "./SettingsFields";
import type { SessionControl } from "./sessionControl";
import type { SessionSnapshot } from "./snapshot";
import type { Follow } from "./Transcript";
import { Usage } from "./Usage";

// SessionComposer is a session's composer: the approvals waiting on the user,
// the prompt box with the session's settings, and below the box a status line
// with the subscription usage. An archived session shows Unarchive instead.
export function SessionComposer(props: {
  session: Session;
  snapshot: SessionSnapshot;
  control: SessionControl;
  follow: Follow;
  drop: ReturnType<typeof createImageDrop>;
}) {
  const ox = useOx();
  const control = props.control;
  const archived = () => ox.archived(props.session);
  // A child of an archived session is unarchived with its parent.
  const parent = () => props.session.child && ox.session(props.session.child.parent_id);
  const parentArchived = () => {
    const p = parent();
    return p !== undefined && ox.archived(p);
  };
  const send = (event: SubmitEvent) => {
    event.preventDefault();
    control.send();
    props.follow.toBottom();
  };
  return (
    <>
      <Show when={control.error()}>{(error) => <p role="alert">{error()}</p>}</Show>
      <Show
        when={!archived()}
        fallback={
          <div class="composer archived">
            <p>{parentArchived() ? "This session is archived with its parent." : "This session is archived."}</p>
            <button
              type="button"
              class="outline"
              disabled={!ox.ready() || parentArchived() || ox.busy(props.session.id)}
              onClick={() => control.unarchive()}
            >
              Unarchive
            </button>
          </div>
        }
      >
        {/* biome-ignore lint/a11y/noStaticElementInteractions: a drop attaches images, which Attach Image and a paste attach from the keyboard. */}
        <div
          class="composer"
          onDragOver={props.drop.handlers.onDragOver}
          onDragLeave={props.drop.handlers.onDragLeave}
          onDrop={props.drop.handlers.onDrop}
        >
          <Show when={control.waiting().length}>
            <section class="pending" aria-label="Waiting on you">
              <For each={control.waiting()}>
                {(approval) => (
                  <ApprovalRequest
                    approval={approval}
                    control={control}
                    answer={(response) => {
                      control.approve(approval.id, response);
                      props.follow.toBottom();
                    }}
                  />
                )}
              </For>
            </section>
          </Show>
          <PromptBox
            control={control}
            onSubmit={send}
            dragging={props.drop.dragging()}
            settings={<SettingsForm harness={props.session.harness} snapshot={props.snapshot} control={control} />}
          >
            {/* Send becomes Stop while the agent works and the composer is
                empty, once Ox has accepted the page's prompt, until a Stop is
                in flight. */}
            {(form) => (
              <Show
                when={control.canStop() && !control.sendable()}
                fallback={
                  <button
                    type="submit"
                    form={form}
                    class="icon send"
                    aria-label="Send"
                    title="Send"
                    disabled={!control.canSend() || !control.sendable()}
                  />
                }
              >
                <button
                  type="button"
                  class="icon stop"
                  aria-label="Stop"
                  title="Stop"
                  onClick={() => control.interrupt()}
                />
              </Show>
            )}
          </PromptBox>
          <div class="status-line">
            <Show when={props.snapshot.usage}>
              {(windows) => <Usage harness={props.session.harness} windows={windows()} />}
            </Show>
          </div>
        </div>
      </Show>
    </>
  );
}

// SettingsForm changes a session's settings through its control. It shows a
// change as pending while it is in flight, and a model and effort change while
// it waits for the turn to end, and the settings in use once it applies.
function SettingsForm(props: { harness: string; snapshot: SessionSnapshot; control: SessionControl }) {
  const ox = useOx();
  const shown = () => ({ ...props.snapshot.settings, ...props.snapshot.pending, ...props.control.requested() });
  const pending = (key: keyof Settings) =>
    props.control.requested()?.[key] !== undefined ||
    (key !== "permission_mode" &&
      props.snapshot.pending !== undefined &&
      props.snapshot.pending[key] !== props.snapshot.settings[key]);
  // A harness the configuration no longer offers has no choices, and its
  // session still shows the settings it has.
  const harness = () => ox.state.harnesses[props.harness] ?? { models: [] };

  // Once the session starts, the picker offers only its harness's models.
  return (
    <>
      <ModelPicker
        harnesses={{ [props.harness]: harness() }}
        value={{ harness: props.harness, model: shown().model, effort: shown().effort }}
        disabled={!props.control.canConfigure()}
        pending={pending("model") || pending("effort")}
        onChange={(value) =>
          value.model !== shown().model
            ? props.control.configure({ model: value.model })
            : props.control.configure({ effort: value.effort })
        }
      />
      <Select
        name="permission_mode"
        label="Permission mode"
        options={ox.state.permission_modes}
        value={shown().permission_mode}
        disabled={!props.control.canConfigure()}
        pending={pending("permission_mode")}
        onChange={(mode) => props.control.configure({ permission_mode: mode })}
      />
    </>
  );
}
