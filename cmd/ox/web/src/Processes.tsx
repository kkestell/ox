import { Terminal } from "lucide-react";
import { useState } from "react";
import { Button } from "./Button.tsx";
import { stopProcess } from "./calls.ts";
import { Disclosure } from "./Disclosure.tsx";
import styles from "./Processes.module.css";
import { useOx } from "./store.ts";

const status = {
  waiting: "Running",
  background: "Running in background",
  stopping: "Stopping",
};

export function Processes({ id }: { id: string }) {
  const rows = useOx((s) => (s.load?.id === id && "processes" in s.load ? s.load.processes : undefined));
  const ready = useOx((s) => s.link === "connected" && s.load?.id === id && s.load.status === "loaded");
  const [open, setOpen] = useState(false);
  const active = rows?.filter((p) => p.state !== "exited" && p.state !== "signaled");
  if (!active?.length) return null;
  const title = `Processes · ${active.length} running`;
  return (
    <section aria-label="Shell processes" className={styles.panel}>
      <Disclosure
        icon={<Terminal aria-hidden />}
        summary={title}
        toggle={{
          label: title,
          open,
          summaryButton: true,
          onToggle: () => setOpen(!open),
          body: (
            <ul>
              {active.map((p) => (
                <li key={p.process_id}>
                  <span>
                    <code>{p.command}</code>
                    <small>{status[p.state]}</small>
                  </span>
                  <Button
                    aria-label={`Stop process: ${p.command}`}
                    disabled={!ready || p.state === "stopping"}
                    onClick={() => stopProcess(id, p.process_id)}
                  >
                    Stop
                  </Button>
                </li>
              ))}
            </ul>
          ),
        }}
      />
    </section>
  );
}
