import { useState } from "react";
import type { Approval, SessionId } from "./session";
import styles from "./Approvals.module.css";
import { Button } from "./Button";
import { store, useStore } from "./store";
import { ToolBodies } from "./ToolBodies";
import { otherArguments, viewOf } from "./toolView";

/** No approvals, so a selector that reads none returns the same each time. */
const none: readonly Approval[] = [];

/**
 * The session's tool calls waiting for approval, oldest first, each with
 * what it would do and to what, and Allow and Deny. Only the watched session's
 * are known.
 */
export function Approvals({ session }: { session: SessionId }) {
  const approvals = useStore((state) =>
    state.server?.watched?.id === session
      ? state.server.watched.approvals
      : none,
  );
  if (approvals.length === 0) return null;
  return (
    <div className={styles.list}>
      {approvals.map((approval) => (
        <Card key={approval.id} session={session} approval={approval} />
      ))}
    </div>
  );
}

function Card({
  session,
  approval,
}: {
  session: SessionId;
  approval: Approval;
}) {
  const [reason, setReason] = useState("");
  const linked = useStore((state) => state.link === "open");
  const answering = useStore((state) => state.answering.has(approval.id));
  const disabled = !linked || answering;
  const directory = useStore((state) => state.server?.watched?.cwd ?? "");
  const { tool, input, path } = approval;
  const view = viewOf(tool, input, null, directory);
  const others = otherArguments(tool, input);
  const replied = reason.trim() !== "";
  const deny = () => void store.deny(session, approval.id, reason);
  return (
    <section className={styles.card} aria-label={`Approve ${approval.tool}`}>
      <p className={styles.title}>
        {view.verb} {view.code ? <code>{view.subject}</code> : view.subject}
        {view.place !== "" && ` in ${view.place}`}
        {view.place !== "" && view.note !== "" && ","}
        {view.note !== "" && ` ${view.note}`}
      </p>
      {path !== "" && <p className={styles.path}>{path}</p>}
      <ToolBodies bodies={view.bodies} />
      {others.length > 0 && (
        <dl className={styles.fields}>
          {others.map(({ name, value }) => (
            <div key={name}>
              <dt>{name}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      )}
      <div className={styles.actions}>
        <input
          className={styles.reason}
          aria-label="Reason"
          placeholder="Why not? (optional)"
          value={reason}
          disabled={disabled}
          onChange={(event) => setReason(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
            if (replied) deny();
          }}
        />
        <Button disabled={disabled} onClick={deny}>
          Deny
        </Button>
        <Button
          variant="prominent"
          // What is written there would be lost.
          disabled={disabled || replied}
          onClick={() => void store.allow(session, approval.id)}
        >
          Allow
        </Button>
      </div>
    </section>
  );
}
