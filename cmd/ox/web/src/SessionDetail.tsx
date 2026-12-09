import { useRef } from "react";
import { Composer } from "./Composer.tsx";
import { interruptSession, sendPrompt, sessionAction } from "./calls.ts";
import type { Layout } from "./layout.ts";
import styles from "./SessionDetail.module.css";
import { canUnarchive } from "./sidebar.ts";
import { composer, listedSession, store, useOx } from "./store.ts";
import { Transcript } from "./Transcript.tsx";

export function SessionDetail({
  id,
  layout,
  visible,
  dialogOpen,
}: {
  id: string;
  layout: Layout;
  visible: boolean;
  dialogOpen: boolean;
}) {
  const loaded = useOx((s) => s.load?.id === id && "transcript" in s.load);
  const session = useOx((s) => listedSession(s, id));
  const draft = useOx((s) => composer(s, id));
  const unarchive = useOx((s) => !!session && !!s.listing && canUnarchive(s.listing, session));
  const storageError = useOx((s) => s.composerStorageError);
  const jump = useRef<() => void>(undefined);
  return (
    <div className={styles.detail}>
      <Transcript id={id} jump={jump} />
      {loaded && session && (
        <Composer
          session={session}
          draft={draft}
          layout={layout}
          active={visible && !dialogOpen}
          storageError={!!storageError}
          onEdit={(text) => store.editComposer(id, text)}
          onSend={() => {
            if (sendPrompt(id)) jump.current?.();
          }}
          onStop={() => interruptSession(id)}
          onUnarchive={unarchive ? () => sessionAction("unarchive", session) : undefined}
        />
      )}
    </div>
  );
}
