import { TicketCheck, TriangleAlert } from "lucide-react";
import { useEffect, useState } from "react";
import type { Expiry } from "../shared/urd";
import { Button } from "./Button";
import styles from "./ResetBanner.module.css";
import { type ResetAnswer, type ResetNotice, resetNotices } from "./resets";
import { store, useStore } from "./store";

const labels: Record<ResetAnswer, string> = {
  later: "Remind Me on the Last Day",
  done: "Done",
};

const date = { weekday: "short", month: "short", day: "numeric" } as const;
const timed = new Intl.DateTimeFormat(undefined, {
  ...date,
  hour: "numeric",
  minute: "2-digit",
});
/** A date without a time parses as its start in UTC. */
const dated = new Intl.DateTimeFormat(undefined, { ...date, timeZone: "UTC" });

function deadline({ at, day }: Expiry) {
  return day === null ? timed.format(at) : dated.format(new Date(day));
}

function textOf(notice: ResetNotice) {
  const { subscription } = notice;
  if (notice.kind === "failure") {
    return `Ur can’t check for ${subscription} limit resets, so look for one yourself.`;
  }
  const { certain, expires } = notice;
  const news = certain
    ? `You have a ${subscription} limit reset to claim.`
    : `${subscription} is giving out a limit reset, which you have to claim.`;
  return expires === null ? news : `${news} It expires ${deadline(expires)}.`;
}

function Notice({ notice }: { notice: ResetNotice }) {
  const { id, kind, page } = notice;
  const failed = kind === "failure";
  const Icon = failed ? TriangleAlert : TicketCheck;
  return (
    <li className={styles.notice} data-kind={kind}>
      <Icon aria-hidden />
      <p title={failed ? notice.reason : undefined}>{textOf(notice)}</p>
      <div className={styles.actions}>
        <a href={page} target="_blank" rel="noreferrer">
          {!failed && notice.certain ? "Claim It" : "Check Your Account"}
        </a>
        {failed ? (
          <Button onClick={() => store.answerReset(id, "done")}>Dismiss</Button>
        ) : (
          notice.answers.map((answer) => (
            <Button key={answer} onClick={() => store.answerReset(id, answer)}>
              {labels[answer]}
            </Button>
          ))
        )}
      </div>
    </li>
  );
}

/** Over the whole page: the resets the user has to claim before they expire. */
export function ResetBanner() {
  const usage = useStore((state) => state.server?.usage);
  const answers = useStore((state) => state.resetAnswers);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  const notices = resetNotices(usage ?? [], answers, now);
  if (notices.length === 0) return null;
  return (
    <ul aria-label="Limit resets" className={styles.notices}>
      {notices.map((notice) => (
        <Notice key={notice.id} notice={notice} />
      ))}
    </ul>
  );
}
