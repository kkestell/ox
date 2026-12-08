import { untrack } from "solid-js";
import { createImageDrop } from "./Attachments";
import { type Session, useOx } from "./ox";
import { SessionComposer } from "./SessionComposer";
import type { SessionSnapshot } from "./snapshot";
import { createFollow, TranscriptLog } from "./Transcript";

// SessionView shows a session's transcript over its composer.
export function SessionView(props: { session: Session; snapshot: SessionSnapshot }) {
  const ox = useOx();
  // The pane keys this view by session, so the control is stable for its
  // lifetime.
  const control = ox.control(untrack(() => props.session.id));
  const follow = createFollow(control);
  const drop = createImageDrop(control, () => !ox.archived(props.session));
  return (
    <>
      <TranscriptLog
        session={props.session}
        snapshot={props.snapshot}
        control={control}
        follow={follow}
        drop={drop.handlers}
      />
      <SessionComposer
        session={props.session}
        snapshot={props.snapshot}
        control={control}
        follow={follow}
        drop={drop}
      />
    </>
  );
}
