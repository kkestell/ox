import {
  Archive,
  ArrowDown,
  Bell,
  Bot,
  Brain,
  ChevronRight,
  CircleAlert,
  FilePen,
  FilePlus,
  FileText,
  FolderInput,
  FolderSearch,
  Globe,
  Image,
  Info,
  List,
  LoaderCircle,
  type LucideIcon,
  MessageSquare,
  OctagonX,
  Search,
  SquareTerminal,
  Wrench,
} from "lucide-react";
import { memo, type ReactNode, useId, useMemo, useState } from "react";
import { flushSync } from "react-dom";
import type { SessionId } from "./session";
import {
  callKey,
  type Entry,
  type ToolEntry,
  type ToolStatus,
} from "./entries";
import { IconButton } from "./Button";
import { classNames } from "./classNames";
import { SentImages, ShownImage } from "./Images";
import { Markdown } from "./Markdown";
import { store, useStore, useWaiting } from "./store";
import { pendingNotices } from "./translate";
import { ToolBodies } from "./ToolBodies";
import { callView, endedView, type ToolIcon, type ToolView } from "./toolView";
import styles from "./Transcript.module.css";
import { useTranscriptFollow } from "./useTranscriptFollow";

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

const toolIcons: Record<ToolIcon, LucideIcon> = {
  read: FileText,
  write: FilePlus,
  edit: FilePen,
  files: FolderSearch,
  search: Search,
  image: Image,
  web: Globe,
  shell: SquareTerminal,
  directory: FolderInput,
  session: Bot,
  message: MessageSquare,
  stop: OctagonX,
  archive: Archive,
  list: List,
  notify: Bell,
  other: Wrench,
};

/** A row for `view`, which opens if there is more to show. */
function ToolRow({
  view,
  status,
  asking = false,
  onToggle,
}: {
  view: ToolView;
  status: ToolStatus;
  /** Whether it waits for the user's approval. */
  asking?: boolean;
  onToggle: () => void;
}) {
  const active = status === "running" && !asking;
  const Icon = asking ? CircleAlert : toolIcons[view.icon];
  const detail = asking
    ? "Waiting for approval"
    : status === "cancelled"
      ? "Cancelled"
      : view.detail || (status === "failed" ? "Failed" : "");
  const summary = (
    <>
      {active ? (
        <LoaderCircle role="img" aria-label="Running" className="spin" />
      ) : (
        <Icon aria-hidden />
      )}
      <span className={styles.toolLine}>
        <span className={styles.toolTitle}>
          {view.verb}
          {view.subject !== "" && (
            <> {view.code ? <code>{view.subject}</code> : view.subject}</>
          )}
          {view.note !== "" && (
            <span className={styles.toolNote}> {view.note}</span>
          )}
        </span>{" "}
        {!active && detail !== "" && (
          <span
            className={classNames(
              styles.status,
              asking ? styles.asking : styles[status],
            )}
          >
            {detail}
          </span>
        )}
      </span>
    </>
  );
  if (view.bodies.length === 0) {
    return (
      <div className={styles.tool}>
        <span className={styles.slot} />
        {summary}
      </div>
    );
  }
  return (
    <Disclosure summary={summary} onToggle={onToggle}>
      <ToolBodies bodies={view.bodies} />
    </Disclosure>
  );
}

/** A tool call, or the image it shows. */
function Call({ entry, onToggle }: { entry: ToolEntry; onToggle: () => void }) {
  const running = entry.status === "running";
  // Only a call of the turn under way runs, and an ID is unique within one.
  const asking = useStore(
    (state) =>
      running &&
      state.server?.watched?.approvals.some(
        (approval) => approval.call === entry.call,
      ) === true,
  );
  const output = useStore(
    (state) => state.server?.watched?.outputs.get(callKey(entry)) ?? null,
  );
  const directory = useStore((state) => state.server?.watched?.cwd ?? "");
  const view = useMemo(
    () => callView(entry, output, directory),
    [entry, output, directory],
  );
  if (output?.type === "shown") {
    return <ShownImage image={output.image} caption={output.caption} />;
  }
  return (
    <ToolRow
      view={view}
      status={entry.status}
      asking={asking}
      onToggle={onToggle}
    />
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
      return <Call entry={entry} onToggle={onDisclosure} />;
    case "ended": {
      const { exit, stopped } = entry;
      const good = stopped || ("code" in exit && exit.code === 0);
      return (
        <ToolRow
          view={endedView(entry)}
          status={good ? "completed" : "failed"}
          onToggle={onDisclosure}
        />
      );
    }
  }
});

const noEntries: readonly Entry[] = [];

const readEarlier = () => void store.readEarlier();

/** Whether an entry has anything to show: agents can leave a block empty. */
function visible(entry: Entry) {
  if (entry.kind === "user" && entry.images.length > 0) return true;
  if (entry.kind === "ended") return true;
  return "text" in entry ? entry.text.trim() !== "" : entry.kind !== "end";
}

/**
 * The watched session's entries, newest at the bottom. It follows the newest
 * while the reader is at the end, holds still while the reader is not, and
 * has older ones read as the reader scrolls up toward them.
 * Key it by session and history, so each history starts at its end.
 */
export function Transcript({ session }: { session: SessionId }) {
  const all = useStore((state) =>
    state.server?.watched?.id === session
      ? state.server.watched.entries
      : noEntries,
  );
  const entries = useMemo(() => all.filter(visible), [all]);
  const waiting = useWaiting(session);
  const earlier = (all[0]?.id ?? 0) > 0;
  const count = (all.at(-1)?.id ?? -1) + 1;
  const notices = useMemo(
    () => pendingNotices(waiting, count).filter(visible),
    [waiting, count],
  );
  const running = useStore(
    (state) =>
      state.server?.watched?.id === session &&
      state.server.watched.phase === "running",
  );
  const follow = useTranscriptFollow(readEarlier);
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
          {entries.concat(notices).map((entry, index) => (
            <li
              key={
                entry.prompt === undefined ? entry.id : `prompt:${entry.prompt}`
              }
              className={classNames(
                (entry.kind === "tool" || entry.kind === "ended") &&
                  styles.call,
                index >= entries.length && styles.waiting,
              )}
            >
              <Row
                entry={entry}
                streaming={running && entry === last}
                onDisclosure={follow.disclosed}
              />
            </li>
          ))}
        </ol>
        {/* Not a row, so it is never the one held still. */}
        {earlier && (
          <div className={styles.earlier}>
            <LoaderCircle
              role="img"
              aria-label="Loading earlier messages"
              className="spin"
            />
          </div>
        )}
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
