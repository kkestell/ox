import {
  ChevronRight,
  Clock,
  LoaderCircle,
  type LucideIcon,
  OctagonX,
  SquareTerminal,
  Trash2,
} from "lucide-react";
import {
  type ComponentProps,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import type { JobInfo } from "../shared/oxd";
import { lastTurnFailed } from "./entries";
import { type Hold, jobDetails } from "./jobRows";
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

/** A session row's mark while it has scheduled jobs. */
export function JobsMark() {
  return (
    <span role="img" aria-label="Scheduled jobs" className={styles.scheduled}>
      <Clock aria-hidden />
    </span>
  );
}

/** The number for the session header's process badge. */
export function useSessionProcessCount(id: SessionId) {
  const starts = useStore(
    (state) => state.server?.sessions.get(id)?.processStarts ?? noStarts,
  );
  return useProcessCount(starts);
}

/** A row that opens to show its `children`, with a menu of what it can do. */
function Item({
  icon: Icon,
  iconClass,
  title,
  hint,
  actions,
  open,
  onToggle,
  children,
}: {
  icon: LucideIcon;
  iconClass?: string;
  title: string;
  /** What hovering over the row tells. */
  hint: string;
  actions: ComponentProps<typeof Menu>["items"];
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  const menu = useRef<MenuHandle>(null);
  const body = useId();
  return (
    <li className={styles.item}>
      <button
        type="button"
        className={styles.summary}
        aria-expanded={open}
        aria-controls={body}
        title={hint}
        onClick={onToggle}
        {...menuTrigger(menu)}
      >
        <Icon aria-hidden className={iconClass} />
        <span className={styles.title}>{title}</span>
        <ChevronRight aria-hidden className={styles.chevron} />
      </button>
      <div id={body} className={styles.body}>
        {open && children}
      </div>
      <Menu ref={menu} label={title} items={actions} />
    </li>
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
  const linked = useStore((state) => state.link === "open");
  const running = row.finishedAt === undefined;
  const now = useNow(open && running);
  return (
    <Item
      icon={running ? LoaderCircle : SquareTerminal}
      iconClass={classNames(
        running && "spin",
        processFailed(row) && styles.failed,
      )}
      // The shell tool requires a description, so every command has one.
      title={row.description}
      hint={`Started ${new Date(row.startedAt).toLocaleString()}`}
      actions={[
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
      open={open}
      onToggle={onToggle}
    >
      <p className={styles.detail}>{processDetail(row, now)}</p>
      <pre>{row.command}</pre>
    </Item>
  );
}

/** A scheduled job's row, which opens to show when it runs and what. */
function JobItem({
  session,
  job,
  hold,
  open,
  onToggle,
}: {
  session: SessionId;
  job: JobInfo;
  hold: Hold;
  open: boolean;
  onToggle: () => void;
}) {
  const linked = useStore((state) => state.link === "open");
  const details = jobDetails(job, hold);
  return (
    <Item
      icon={Clock}
      title={job.description}
      hint={details.join("\n")}
      actions={[
        {
          id: "delete",
          label: "Delete",
          icon: Trash2,
          onSelect: linked
            ? () => void store.deleteJob(session, job.id)
            : undefined,
        },
      ]}
      open={open}
      onToggle={onToggle}
    >
      {details.map((line) => (
        <p key={line} className={styles.detail}>
          {line}
        </p>
      ))}
      <pre>{job.command}</pre>
    </Item>
  );
}

/** Rows under a heading, or nothing if there are none. */
function Group<T>({
  title,
  rows,
  children,
}: {
  title: string;
  rows: readonly T[];
  children: (row: T) => ReactNode;
}) {
  if (rows.length === 0) return null;
  return (
    <section aria-label={title}>
      <h3 className={styles.heading}>{title}</h3>
      <ul className={styles.list}>{rows.map(children)}</ul>
    </section>
  );
}

const noJobs: readonly JobInfo[] = [];

/**
 * Session `id`'s scheduled jobs, in the order they were created, and its shell
 * commands: those running, in the order they started, then those finished, the
 * latest first. Nothing shows until the session's state arrives. A row stays
 * open as it moves under Finished.
 */
export function ProcessesPanel({ id }: { id: SessionId }) {
  const processes = useStore((state) =>
    state.server?.watched?.id === id ? state.server.watched.processes : null,
  );
  const jobs = useStore(
    (state) => state.server?.sessions.get(id)?.jobs ?? noJobs,
  );
  const hold = useStore(({ server }): Hold => {
    const session = server?.sessions.get(id);
    if (session?.archived) return "archived";
    const failed =
      server?.watched?.id === id && lastTurnFailed(server.watched.entries);
    return session?.paused || failed ? "stopped" : null;
  });
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  if (processes === null) return null;
  if (processes.length === 0 && jobs.length === 0) {
    return <EmptyState icon={SquareTerminal} title="No Processes" />;
  }
  const { running, finished } = processGroups(processes);
  const toggling = (key: string) => ({
    open: expanded.has(key),
    onToggle: () => {
      const next = new Set(expanded);
      if (!next.delete(key)) next.add(key);
      setExpanded(next);
    },
  });
  const process = (row: ProcessRow) => (
    <ProcessItem
      key={row.processId}
      session={id}
      row={row}
      {...toggling(row.processId)}
    />
  );
  return (
    <div className={styles.groups}>
      <Group title="Scheduled" rows={jobs}>
        {(job) => (
          <JobItem
            key={job.id}
            session={id}
            job={job}
            hold={hold}
            {...toggling(`job ${job.id}`)}
          />
        )}
      </Group>
      <Group title="Running" rows={running}>
        {process}
      </Group>
      <Group title="Finished" rows={finished}>
        {process}
      </Group>
    </div>
  );
}
