import { useRef } from "react";
import { SessionApproval } from "./ApprovalCard.tsx";
import { Composer } from "./Composer.tsx";
import { configureSession, interruptSession, sendPrompt, sessionAction } from "./calls.ts";
import { FollowUps } from "./FollowUps.tsx";
import type { Layout } from "./layout.ts";
import { Processes } from "./Processes.tsx";
import { attachmentActions } from "./promptStorage.ts";
import styles from "./SessionDetail.module.css";
import { settingMenus } from "./settings.ts";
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
  const configuration = useOx((s) =>
    s.load?.id === id && "configuration" in s.load ? s.load.configuration : undefined,
  );
  const usageStatus = useOx((s) => (s.load?.id === id && "usageStatus" in s.load ? s.load.usageStatus : undefined));
  const followUps = useOx((s) => (s.load?.id === id && "follow_ups" in s.load ? s.load.follow_ups : undefined));
  const catalog = useOx((s) => s.catalog);
  const ready = useOx((s) => s.load?.id === id && s.load.status === "loaded" && s.link === "connected");
  const connected = useOx((s) => s.link === "connected");
  const unarchive = useOx((s) => !!session && !!s.listing && canUnarchive(s.listing, session));
  const storageError = useOx((s) => s.composerStorageError);
  const jump = useRef<() => void>(undefined);
  return (
    <div className={styles.detail}>
      <Processes key={id} id={id} />
      <Transcript id={id} jump={jump} />
      {loaded && session && (
        <Composer
          target={{
            kind: "session",
            session,
            onStop: () => interruptSession(id),
            onSecondary: ready
              ? (kind) => {
                  if (sendPrompt(id, kind) && kind === "stop_and_send") jump.current?.();
                }
              : undefined,
            onUnarchive: session.archived && unarchive ? () => sessionAction("unarchive", session) : undefined,
          }}
          {...attachmentActions(store, { kind: "session", id })}
          draft={draft}
          layout={layout}
          active={visible && !dialogOpen}
          storageError={!!storageError}
          settings={
            configuration &&
            settingMenus(
              catalog,
              session.harness,
              configuration,
              ready && !session.archived && !draft.pending,
              draft.pending?.kind === "configure",
            )
          }
          onChoose={(selection) => configureSession(id, selection)}
          commandSource={{ catalog, harness: session.harness, context: id, connected }}
          usageStatus={usageStatus}
          followUps={
            followUps && (
              <FollowUps
                key={id}
                id={id}
                rows={followUps}
                layout={layout}
                active={ready && visible && !dialogOpen && !session.archived}
              />
            )
          }
          approval={<SessionApproval id={id} onAnswered={() => jump.current?.()} />}
          onEdit={(text) => store.editComposer(id, text)}
          onSend={() => {
            if (sendPrompt(id)) jump.current?.();
          }}
        />
      )}
    </div>
  );
}
