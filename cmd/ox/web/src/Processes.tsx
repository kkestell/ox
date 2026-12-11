import { Square, Terminal, TriangleAlert } from "lucide-react";
import { IconButton } from "./Button.tsx";
import { stopProcess } from "./calls.ts";
import { EmptyState } from "./EmptyState.tsx";
import styles from "./Processes.module.css";
import type { ShellProcess } from "./protocol.ts";
import { Spinner } from "./Spinner.ts";
import { useOx } from "./store.ts";

type ActiveProcess = Exclude<ShellProcess, { state: "exited" | "signaled" }>;

export function useActiveProcesses(id?: string) {
  const rows = useOx((s) => (s.load && s.load.id === id && "processes" in s.load ? s.load.processes : undefined));
  return rows?.filter((p) => p.state !== "exited" && p.state !== "signaled");
}

export const processesLabel = (count: number) => (count ? `Processes · ${count} running` : "Processes");

export function ProcessesControl({
  count,
  pressed,
  onClick,
}: {
  count: number;
  pressed?: boolean;
  onClick: () => void;
}) {
  return (
    <IconButton
      icon={Terminal}
      label={processesLabel(count)}
      disabled={!count}
      aria-pressed={pressed}
      onClick={onClick}
    />
  );
}

export function ProcessScreen({ id }: { id: string }) {
  const active = useActiveProcesses(id);
  const ready = useOx((s) => s.link === "connected" && s.load?.id === id && s.load.status === "loaded");
  const failed = useOx((s) => (s.load?.id === id && s.load.status === "failed" ? s.load.message : undefined));
  if (failed !== undefined) return <EmptyState icon={TriangleAlert} title="Can’t Load Session" description={failed} />;
  if (!active) return null;
  return active.length ? (
    <ProcessList id={id} active={active} ready={ready} />
  ) : (
    <EmptyState icon={Terminal} title="No Running Processes" />
  );
}

function ProcessList({ id, active, ready }: { id: string; active: ActiveProcess[]; ready: boolean }) {
  return (
    <section aria-label="Shell processes" className={styles.panel}>
      <ul>
        {active.map((p) => {
          const description = p.description?.trim();
          const label = description || p.command;
          return (
            <li key={p.process_id}>
              <div className={styles.details}>
                {description && <span className={styles.description}>{description}</span>}
                <code className={styles.command} title={p.command}>
                  {p.command}
                </code>
              </div>
              <IconButton
                icon={p.state === "stopping" ? Spinner : Square}
                label={`${p.state === "stopping" ? "Stopping" : "Stop"} process: ${label}`}
                className={p.state === "stopping" ? "spin" : undefined}
                disabled={!ready || p.state === "stopping"}
                onClick={() => stopProcess(id, p.process_id)}
              />
            </li>
          );
        })}
      </ul>
    </section>
  );
}
