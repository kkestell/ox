import {
  ChevronRight,
  LoaderCircle,
  OctagonX,
  SquareTerminal,
} from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type { ProcessRow, SessionId } from "./session";
import { classNames } from "./classNames";
import { EmptyState } from "./EmptyState";
import { Menu, type MenuHandle, menuTrigger } from "./Menu";
import {
  processBadge,
  processDetail,
  processFailed,
  processGroups,
} from "./processRows";
import styles from "./Processes.module.css";
import { store, useStore } from "./store";

/** One empty list, so a selector that finds none returns the same each time. */
const noStarts: readonly number[] = [];

/**
 * How many of the commands that started at `starts` count toward a badge,
 * updating as each crosses the badge's delay.
 */
function useProcessCount(starts: readonly number[]) {
  const [now, setNow] = useState(Date.now);
  const { count, next } = processBadge(starts, now);
  useEffect(() => {
    if (next === null) return;
    const timer = setTimeout(() => setNow(Date.now()), next - Date.now());
    return () => clearTimeout(timer);
  }, [next]);
  return count;
}

/** The time, kept current every second while `ticking`. */
function useNow(ticking: boolean) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!ticking) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [ticking]);
  return now;
}

/** A session row's mark while it has a command that has run a while. */
export function ProcessesMark({ starts }: { starts: readonly number[] }) {
  const count = useProcessCount(starts);
  if (count === 0) return null;
  return (
    <span
      role="img"
      aria-label="Running shell commands"
      className={styles.mark}
    >
      <SquareTerminal aria-hidden />
    </span>
  );
}

/**
 * The header's button for session `id`'s commands, with the number running a
 * while.
 */
export function ProcessesToggle({ id }: { id: SessionId }) {
  const shown = useStore((state) => state.panel === "processes");
  const starts = useStore(
    (state) => state.server?.sessions.get(id)?.processStarts ?? noStarts,
  );
  const count = useProcessCount(starts);
  const label = count > 0 ? `Processes, ${count} running` : "Processes";
  return (
    <button
      type="button"
      className={styles.toggle}
      aria-label={label}
      title={label}
      aria-pressed={shown}
      onClick={() => store.togglePanel(id, "processes")}
    >
      <SquareTerminal aria-hidden />
      {count > 0 && (
        <span aria-hidden className={styles.badge}>
          {count}
        </span>
      )}
    </button>
  );
}

/** A command's row, which opens to show how it is going and what it runs. */
function ProcessItem({
  session,
  row,
  open,
  onToggle,
}: {
  session: SessionId;
  row: ProcessRow;
  open: boolean;
  onToggle: () => void;
}) {
  const menu = useRef<MenuHandle>(null);
  const body = useId();
  const linked = useStore((state) => state.link === "open");
  const running = row.finishedAt === undefined;
  const now = useNow(open && running);
  const Icon = running ? LoaderCircle : SquareTerminal;
  // The shell tool requires a description, so every command has one.
  const title = row.description;
  return (
    <li className={styles.item}>
      <button
        type="button"
        className={styles.summary}
        aria-expanded={open}
        aria-controls={body}
        title={`Started ${new Date(row.startedAt).toLocaleString()}`}
        onClick={onToggle}
        {...menuTrigger(menu)}
      >
        <Icon
          aria-hidden
          className={classNames(
            running && "spin",
            processFailed(row) && styles.failed,
          )}
        />
        <span className={styles.title}>{title}</span>
        <ChevronRight aria-hidden className={styles.chevron} />
      </button>
      <div id={body} className={styles.body}>
        {open && (
          <>
            <p className={styles.detail}>{processDetail(row, now)}</p>
            <pre>{row.command}</pre>
          </>
        )}
      </div>
      <Menu
        ref={menu}
        label={title}
        items={[
          {
            id: "stop",
            label: row.state === "stopping" ? "Stopping…" : "Stop",
            icon: OctagonX,
            onSelect:
              running && row.state !== "stopping" && linked
                ? () => void store.stopProcess(session, row.processId)
                : undefined,
          },
        ]}
      />
    </li>
  );
}

function ProcessGroup({
  session,
  title,
  rows,
  expanded,
  onToggle,
}: {
  session: SessionId;
  title: string;
  rows: readonly ProcessRow[];
  expanded: ReadonlySet<string>;
  onToggle: (id: string) => void;
}) {
  if (rows.length === 0) return null;
  return (
    <section aria-label={title}>
      <h3 className={styles.heading}>{title}</h3>
      <ul className={styles.list}>
        {rows.map((row) => (
          <ProcessItem
            key={row.processId}
            session={session}
            row={row}
            open={expanded.has(row.processId)}
            onToggle={() => onToggle(row.processId)}
          />
        ))}
      </ul>
    </section>
  );
}

/**
 * Session `id`'s shell commands: those running, in the order they started,
 * then those finished, the latest first. Nothing shows until the session's
 * state arrives. A row stays open as it moves under Finished.
 */
export function ProcessesPanel({ id }: { id: SessionId }) {
  const processes = useStore((state) =>
    state.server?.watched?.id === id ? state.server.watched.processes : null,
  );
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  if (processes === null) return null;
  if (processes.length === 0) {
    return <EmptyState icon={SquareTerminal} title="No Processes" />;
  }
  const { running, finished } = processGroups(processes);
  const toggle = (processId: string) => {
    const next = new Set(expanded);
    if (!next.delete(processId)) next.add(processId);
    setExpanded(next);
  };
  return (
    <div className={styles.groups}>
      <ProcessGroup
        session={id}
        title="Running"
        rows={running}
        expanded={expanded}
        onToggle={toggle}
      />
      <ProcessGroup
        session={id}
        title="Finished"
        rows={finished}
        expanded={expanded}
        onToggle={toggle}
      />
    </div>
  );
}
