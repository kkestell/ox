import { Show } from "solid-js";
import type { createImageDrop } from "./Attachments";
import { Composer } from "./Composer";
import { settingMenus } from "./newSession";
import { type Session, useOx } from "./ox";
import { SettingsMenus } from "./SettingsFields";
import type { SessionControl } from "./sessionControl";
import type { SessionSnapshot } from "./snapshot";
import type { Follow } from "./Transcript";
import { ContextRing, StatusLine, UsageLine } from "./Usage";

// SessionComposer is a session's composer, with its front approval on a card
// in its box, its settings menu, and below the box a status line with the
// subscription usage and the context in use. An archived session shows
// Unarchive over its box and no status line.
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
  const canUnarchive = () => {
    const parent = props.session.child && ox.session(props.session.child.parent_id);
    return control.canUnarchive() && !(parent && ox.archived(parent));
  };
  const send = () => {
    if (!control.canSend()) return;
    control.send();
    props.follow.toBottom();
  };
  const menus = () =>
    settingMenus(
      props.session.harness,
      ox.state,
      props.snapshot.settings,
      props.snapshot.pending,
      control.inFlight(),
      control.canConfigure(),
    );
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: a drop attaches images, which Attach Image and a paste attach from the keyboard.
    <div
      class="composer-area"
      onDragOver={props.drop.handlers.onDragOver}
      onDragLeave={props.drop.handlers.onDragLeave}
      onDrop={props.drop.handlers.onDrop}
    >
      <Composer
        control={control}
        harness={props.session.harness}
        canSend={control.canSend()}
        onSend={send}
        dragging={props.drop.dragging()}
        archived={archived() ? { canUnarchive: canUnarchive(), onUnarchive: control.unarchive } : undefined}
        onAnswer={() => props.follow.toBottom()}
        settings={
          <SettingsMenus
            harness={props.session.harness}
            menus={menus()}
            onChoose={(menu, id) => control.configure({ [menu.field]: id } as Parameters<typeof control.configure>[0])}
          />
        }
      />
      <StatusLine>
        <Show when={!archived()}>
          <Show when={props.snapshot.usage?.length}>
            <UsageLine windows={props.snapshot.usage ?? []} />
          </Show>
          <Show when={props.snapshot.context}>{(context) => <ContextRing context={context()} />}</Show>
        </Show>
      </StatusLine>
    </div>
  );
}
