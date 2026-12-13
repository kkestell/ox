import {
  Check,
  ChevronDown,
  ChevronRight,
  type LucideIcon,
  Square,
  SquareTerminal,
  TriangleAlert,
  X,
} from "lucide-react";
import { useCallback, useState } from "react";
import { IconButton } from "./Button.tsx";
import { stopProcess } from "./calls.ts";
import { classNames } from "./classNames.ts";
import { formatElapsed, useClock } from "./clock.ts";
import { EmptyState } from "./EmptyState.tsx";
import { Menu } from "./Menu.tsx";
import { type Point, useMenuTrigger } from "./menu.ts";
import styles from "./Processes.module.css";
import { finished, processGroups, processStatus, type Status, useProcessBadge } from "./processes.ts";
import type { ShellProcess } from "./protocol.ts";
import { Spinner } from "./Spinner.ts";
import { listedSession, useOx } from "./store.ts";

function useProcesses(id?: string) {
  return useOx((s) => (s.load && s.load.id === id && "processes" in s.load ? s.load.processes : undefined));
}

export function ProcessesControl({ id, pressed, onClick }: { id?: string; pressed?: boolean; onClick: () => void }) {
  const starts = useOx((s) => (id ? listedSession(s, id)?.process_starts : undefined));
  const count = useProcessBadge(starts);
  return (
    <IconButton
      icon={SquareTerminal}
      label={count ? `Processes · ${count} running` : "Processes"}
      badge={count}
      aria-pressed={pressed}
      disabled={!id}
      onClick={onClick}
    />
  );
}

// Each status has an icon: the spinner while the process runs or stops, then
// a check, a cross, or a stop square once it ends.
const statusIcons: Record<Status, { label: string; icon: LucideIcon }> = {
  running: { label: "Running", icon: Spinner },
  stopping: { label: "Stopping", icon: Spinner },
  exited: { label: "Exited", icon: Check },
  failed: { label: "Failed", icon: X },
  stopped: { label: "Stopped", icon: Square },
};

export function ProcessScreen({ id }: { id: string }) {
  const processes = useProcesses(id);
  const ready = useOx((s) => s.link === "connected" && s.load?.id === id && s.load.status === "loaded");
  const failed = useOx((s) => (s.load?.id === id && s.load.status === "failed" ? s.load.message : undefined));
  if (failed !== undefined) return <EmptyState icon={TriangleAlert} title="Can’t Load Session" description={failed} />;
  if (!processes) return null;
  return processes.length ? (
    <ProcessList id={id} processes={processes} ready={ready} />
  ) : (
    <EmptyState icon={SquareTerminal} title="No Processes" />
  );
}

// ProcessList lists a session's running processes, then its finished ones
// under a heading, each led by a status icon and ending with how long it has
// run, or ran. Right click or long press on a process opens its menu, whose
// Stop is enabled while the process runs.
function ProcessList({ id, processes, ready }: { id: string; processes: ShellProcess[]; ready: boolean }) {
  const [menu, setMenu] = useState<{ process_id: string; at: Point }>();
  const closeMenu = useCallback(() => setMenu(undefined), []);
  const shown = menu && processes.find((p) => p.process_id === menu.process_id);
  if (menu && !shown) setMenu(undefined);
  // The list holds which rows are open, so a row stays open when its process
  // finishes and moves under the heading.
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const toggle = (processId: string) =>
    setOpen((was) => {
      const next = new Set(was);
      if (!next.delete(processId)) next.add(processId);
      return next;
    });
  const groups = processGroups(processes);
  // A running process's time counts by the second; finished ones are fixed.
  const now = useClock(groups.running.length ? 1_000 : 3_600_000);
  const rows = (list: ShellProcess[]) => (
    <ul>
      {list.map((p) => (
        <ProcessRow
          key={p.process_id}
          process={p}
          now={now}
          open={open.has(p.process_id)}
          onToggle={() => toggle(p.process_id)}
          onMenu={(at) => setMenu({ process_id: p.process_id, at })}
        />
      ))}
    </ul>
  );
  return (
    <section aria-label="Shell processes" className={styles.panel}>
      {groups.running.length > 0 && rows(groups.running)}
      {groups.finished.length > 0 && (
        <>
          <h2 className={styles.heading}>Finished</h2>
          {rows(groups.finished)}
        </>
      )}
      {menu && shown && (
        <Menu
          label={shown.description?.trim() || shown.command}
          at={menu.at}
          onClose={closeMenu}
          items={[
            {
              label: shown.state === "stopping" ? "Stopping…" : "Stop",
              icon: Square,
              onSelect:
                ready && !finished(shown) && shown.state !== "stopping"
                  ? () => stopProcess(id, shown.process_id)
                  : undefined,
            },
          ]}
        />
      )}
    </section>
  );
}

// ProcessRow shows the process's description on one line; clicking it shows
// the whole command beneath. A process with no description is titled by its
// command, which a click unwraps.
function ProcessRow({
  process: p,
  now,
  open,
  onToggle,
  onMenu,
}: {
  process: ShellProcess;
  now: number;
  open: boolean;
  onToggle: () => void;
  onMenu?: (at: Point) => void;
}) {
  const trigger = useMenuTrigger(onMenu);
  const description = p.description?.trim();
  const status = processStatus(p);
  const { label, icon: Icon } = statusIcons[status];
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <li {...trigger}>
      <div className={styles.head}>
        <Chevron aria-hidden className={styles.chevron} />
        <span role="img" aria-label={label} className={classNames(styles.status, styles[status])}>
          <Icon aria-hidden className={Icon === Spinner ? "spin" : undefined} />
        </span>
        <button type="button" className={styles.line} aria-expanded={open} onClick={onToggle}>
          <span
            className={classNames(
              styles.title,
              finished(p) && styles.done,
              !description && styles.mono,
              !description && open && styles.full,
            )}
          >
            {description || p.command}
          </span>
        </button>
        <span className={styles.time} title={`Started ${new Date(p.started_at).toLocaleString()}`}>
          {formatElapsed(("finished_at" in p ? Date.parse(p.finished_at) : now) - Date.parse(p.started_at))}
        </span>
      </div>
      {description && open && <code className={classNames(styles.command, styles.full)}>{p.command}</code>}
    </li>
  );
}
