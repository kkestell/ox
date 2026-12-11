import { Check, ChevronDown, ChevronRight, type LucideIcon, Square, Terminal, TriangleAlert, X } from "lucide-react";
import { useCallback, useState } from "react";
import { IconButton } from "./Button.tsx";
import { stopProcess } from "./calls.ts";
import { classNames } from "./classNames.ts";
import { formatElapsed, useClock } from "./clock.ts";
import { EmptyState } from "./EmptyState.tsx";
import { Menu } from "./Menu.tsx";
import { type Point, useMenuTrigger } from "./menu.ts";
import styles from "./Processes.module.css";
import type { ShellProcess } from "./protocol.ts";
import { Spinner } from "./Spinner.ts";
import { useOx } from "./store.ts";

const finished = (p: ShellProcess) => p.state === "exited" || p.state === "signaled";

function useProcesses(id?: string) {
  return useOx((s) => (s.load && s.load.id === id && "processes" in s.load ? s.load.processes : undefined));
}

export function useActiveProcesses(id?: string) {
  return useProcesses(id)?.filter((p) => !finished(p));
}

export const processesLabel = (count: number) => (count ? `Processes · ${count} running` : "Processes");

export function ProcessesControl({
  count,
  pressed,
  disabled,
  onClick,
}: {
  count: number;
  pressed?: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <IconButton
      icon={Terminal}
      label={processesLabel(count)}
      aria-pressed={pressed}
      disabled={disabled}
      onClick={onClick}
    />
  );
}

// processOrder puts running processes first, in the order oxd gives, then
// finished ones, the latest to finish first.
export function processOrder(processes: readonly ShellProcess[]): ShellProcess[] {
  const ended = (p: ShellProcess) => ("finished_at" in p ? Date.parse(p.finished_at) : 0);
  return [...processes.filter((p) => !finished(p)), ...processes.filter(finished).sort((a, b) => ended(b) - ended(a))];
}

type Status = "running" | "stopping" | "exited" | "failed" | "stopped";

export function processStatus(p: ShellProcess): Status {
  switch (p.state) {
    case "waiting":
    case "background":
      return "running";
    case "stopping":
      return "stopping";
    case "exited":
      return p.stopped ? "stopped" : p.exit_code === 0 ? "exited" : "failed";
    case "signaled":
      return p.stopped ? "stopped" : "failed";
  }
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
    <ProcessList id={id} processes={processOrder(processes)} ready={ready} />
  ) : (
    <EmptyState icon={Terminal} title="No Processes" />
  );
}

// ProcessList lists a session's processes, each led by a status icon and
// ending with how long it has run, or ran. Right click or long press on a
// process opens its menu, whose Stop is enabled while the process runs.
function ProcessList({ id, processes, ready }: { id: string; processes: ShellProcess[]; ready: boolean }) {
  const [menu, setMenu] = useState<{ process_id: string; at: Point }>();
  const closeMenu = useCallback(() => setMenu(undefined), []);
  const shown = menu && processes.find((p) => p.process_id === menu.process_id);
  if (menu && !shown) setMenu(undefined);
  // A running process's time counts by the second; finished ones are fixed.
  const now = useClock(processes.some((p) => !finished(p)) ? 1_000 : 3_600_000);
  return (
    <section aria-label="Shell processes" className={styles.panel}>
      <ul>
        {processes.map((p) => (
          <ProcessRow
            key={p.process_id}
            process={p}
            now={now}
            onMenu={(at) => setMenu({ process_id: p.process_id, at })}
          />
        ))}
      </ul>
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
function ProcessRow({ process: p, now, onMenu }: { process: ShellProcess; now: number; onMenu?: (at: Point) => void }) {
  const trigger = useMenuTrigger(onMenu);
  const [open, setOpen] = useState(false);
  const description = p.description?.trim();
  const status = processStatus(p);
  const { label, icon: Icon } = statusIcons[status];
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <li {...trigger}>
      <span role="img" aria-label={label} className={classNames(styles.status, styles[status])}>
        <Icon aria-hidden className={Icon === Spinner ? "spin" : undefined} />
      </span>
      <button type="button" className={styles.line} aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className={classNames(styles.title, !description && styles.mono, !description && open && styles.full)}>
          {description || p.command}
        </span>
        <Chevron aria-hidden className={styles.chevron} />
      </button>
      <span className={styles.time} title={`Started ${new Date(p.started_at).toLocaleString()}`}>
        {formatElapsed(("finished_at" in p ? Date.parse(p.finished_at) : now) - Date.parse(p.started_at))}
      </span>
      {description && open && <code className={classNames(styles.command, styles.full)}>{p.command}</code>}
    </li>
  );
}
