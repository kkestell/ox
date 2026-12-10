import { Terminal } from "lucide-react";
import { useState } from "react";
import { Button } from "./Button.tsx";
import { stopProcess } from "./calls.ts";
import { Disclosure } from "./Disclosure.tsx";
import styles from "./Processes.module.css";
import type { ShellProcess } from "./protocol.ts";
import { useOx } from "./store.ts";

function status(p: ShellProcess) {
  switch (p.state) {
    case "waiting":
      return "Running";
    case "background":
      return "Background";
    case "stopping":
      return "Stopping";
    case "exited":
      return `${p.stopped ? "Stopped · " : ""}Exit ${p.exit_code}`;
    case "signaled":
      return `${p.stopped ? "Stopped · " : ""}Signal ${p.signal}`;
  }
}
const running = (p: ShellProcess) => p.state === "waiting" || p.state === "background" || p.state === "stopping";

export function Processes({ id }: { id: string }) {
  const rows = useOx((s) => (s.load?.id === id && "processes" in s.load ? s.load.processes : undefined));
  const ready = useOx((s) => s.link === "connected" && s.load?.id === id && s.load.status === "loaded");
  const [open, setOpen] = useState(false);
  if (!rows?.length) return null;
  const count = rows.filter(running).length;
  const title = `Processes · ${count} running`;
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
              {rows.map((p) => (
                <li key={p.process_id}>
                  <span>
                    <code>{p.command}</code>
                    <small>
                      {status(p)} · {p.process_id}
                    </small>
                  </span>
                  {running(p) && (
                    <Button
                      aria-label={`Stop process: ${p.command} (${p.process_id})`}
                      disabled={!ready || p.state === "stopping"}
                      onClick={() => stopProcess(id, p.process_id)}
                    >
                      Stop
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          ),
        }}
      />
    </section>
  );
}
