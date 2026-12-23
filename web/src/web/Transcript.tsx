import {
  ArrowDown,
  Brain,
  ChevronRight,
  CircleAlert,
  Info,
  LoaderCircle,
  Wrench,
} from "lucide-react";
import { memo, type ReactNode, useId, useMemo, useState } from "react";
import { flushSync } from "react-dom";
import type { SessionId } from "./session";
import type { Entry, ToolEntry, ToolStatus } from "./entries";
import { IconButton } from "./Button";
import { classNames } from "./classNames";
import { SentImages } from "./Images";
import { Markdown } from "./Markdown";
import { useStore } from "./store";
import styles from "./Transcript.module.css";
import { useTranscriptFollow } from "./useTranscriptFollow";

const toolStatus: Record<ToolStatus, string> = {
  running: "Running",
  completed: "Done",
  failed: "Failed",
  cancelled: "Cancelled",
};

/**
 * A row the reader opens for more, closed at first. Closed, it renders none
 * of its body. `onToggle` runs once the change is in the DOM, so the
 * transcript can hold the reader's place across it.
 */
function Disclosure({
  summary,
  onToggle,
  children,
}: {
  summary: ReactNode;
  onToggle: () => void;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const body = useId();
  return (
    <div className={styles.disclosure}>
      <button
        type="button"
        className={styles.summary}
        aria-expanded={open}
        aria-controls={body}
        onClick={() => {
          flushSync(() => setOpen(!open));
          onToggle();
        }}
      >
        <ChevronRight aria-hidden className={styles.chevron} />
        {summary}
      </button>
      <div id={body} className={styles.body}>
        {open && children}
      </div>
    </div>
  );
}

function ToolSummary({ entry }: { entry: ToolEntry }) {
  const running = entry.status === "running";
  // Only a call of the turn under way runs, and an ID is unique within one.
  const asking = useStore(
    (state) =>
      running &&
      state.server?.watched?.approvals.some(
        ({ call }) => call === entry.call,
      ) === true,
  );
  const active = running && !asking;
  const Icon = asking ? CircleAlert : active ? LoaderCircle : Wrench;
  return (
    <>
      <Icon aria-hidden className={classNames(active && "spin")} />
      <span className={styles.toolTitle}>{entry.title}</span>
      <span
        className={classNames(
          styles.status,
          asking ? styles.asking : styles[entry.status],
        )}
      >
        {asking ? "Waiting for approval" : toolStatus[entry.status]}
      </span>
    </>
  );
}

/**
 * One entry. The transcript reducer keeps an unchanged entry the same
 * object, so a streamed chunk re-renders only the entry it changes, and only
 * the newest entry can be `streaming`.
 */
const Row = memo(function Row({
  entry,
  streaming,
  onDisclosure,
}: {
  entry: Entry;
  streaming: boolean;
  onDisclosure: () => void;
}) {
  switch (entry.kind) {
    case "user":
      return (
        <div className={styles.user}>
          <SentImages images={entry.images} />
          {entry.text.trim() !== "" && (
            <div className={styles.bubble}>{entry.text}</div>
          )}
        </div>
      );
    case "message":
      return (
        <section
          className={styles.message}
          aria-label={`Message from ${entry.from}`}
        >
          <p className={styles.from}>From {entry.from}</p>
          <Markdown text={entry.text} streaming={false} />
        </section>
      );
    case "agent":
      return <Markdown text={entry.text} streaming={streaming} />;
    case "thought":
      return (
        <Disclosure
          summary={
            <>
              <Brain aria-hidden />
              <span>Thinking</span>
            </>
          }
          onToggle={onDisclosure}
        >
          <Markdown
            text={entry.text}
            streaming={streaming}
            className={styles.thought}
          />
        </Disclosure>
      );
    case "notice":
    case "error": {
      const Icon = entry.kind === "error" ? CircleAlert : Info;
      return (
        <div
          className={classNames(
            styles.notice,
            entry.kind === "error" && styles.error,
          )}
        >
          <Icon aria-hidden />
          <span>{entry.text}</span>
        </div>
      );
    }
    case "end":
      return null;
    case "tool":
      if (entry.input === null && entry.output === null) {
        return (
          <div className={styles.tool}>
            <span className={styles.slot} />
            <ToolSummary entry={entry} />
          </div>
        );
      }
      return (
        <Disclosure
          summary={<ToolSummary entry={entry} />}
          onToggle={onDisclosure}
        >
          {entry.input !== null && (
            <section aria-label="Input">
              <pre>{entry.input}</pre>
            </section>
          )}
          {entry.output !== null && (
            <section aria-label="Output">
              <pre>{entry.output}</pre>
            </section>
          )}
        </Disclosure>
      );
  }
});

const noEntries: readonly Entry[] = [];

/** Whether an entry has anything to show: agents can leave a block empty. */
function visible(entry: Entry) {
  if (entry.kind === "user" && entry.images.length > 0) return true;
  return "text" in entry ? entry.text.trim() !== "" : entry.kind !== "end";
}

/**
 * The watched session's entries, newest at the bottom. It follows the newest
 * while the reader is at the end, holds still while the reader is not, and
 * mounts only the newest rows until the reader scrolls up toward older ones.
 * Key it by session and history, so each history starts at its end.
 */
export function Transcript({ session }: { session: SessionId }) {
  const all = useStore((state) =>
    state.server?.watched?.id === session
      ? state.server.watched.entries
      : noEntries,
  );
  const entries = useMemo(() => all.filter(visible), [all]);
  const running = useStore(
    (state) =>
      state.server?.watched?.id === session &&
      state.server.watched.phase === "running",
  );
  const follow = useTranscriptFollow(entries.length);
  const last = entries.at(-1);
  return (
    <div className={styles.frame}>
      <section
        ref={follow.viewport}
        aria-label="Transcript"
        // Focusable, so the keyboard can scroll it.
        tabIndex={0}
        className={styles.transcript}
      >
        <ol ref={follow.content} className={styles.content}>
          {entries.slice(follow.first).map((entry) => (
            <li key={entry.id}>
              <Row
                entry={entry}
                streaming={running && entry === last}
                onDisclosure={follow.disclosed}
              />
            </li>
          ))}
        </ol>
      </section>
      {follow.show && (
        <IconButton
          icon={ArrowDown}
          label="Scroll to Bottom"
          className={styles.jump}
          onClick={follow.jump}
        />
      )}
    </div>
  );
}
