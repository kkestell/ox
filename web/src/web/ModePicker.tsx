import { ChevronsUpDown } from "lucide-react";
import styles from "./ModePicker.module.css";
import type { ApprovalMode } from "../shared/urd";

const modes: readonly { value: ApprovalMode; name: string }[] = [
  { value: "manual", name: "Manual" },
  { value: "yolo", name: "YOLO" },
];

/** The picker for a session's approval mode, which is Ur's, not the agent's. */
export function ModePicker({
  mode,
  disabled,
  onPick,
}: {
  mode: ApprovalMode;
  disabled: boolean;
  onPick: (mode: ApprovalMode) => void;
}) {
  return (
    <label
      className={styles.picker}
      title="Manual asks before Ur’s tools change a file, or read, search, move, or start a session outside this session’s current directory. YOLO never asks. Neither limits tools an agent brings itself, as those other than Claude Code and Pi do."
    >
      <span className={styles.name}>Approvals</span>
      <span className={styles.control}>
        <select
          aria-label="Approvals"
          value={mode}
          disabled={disabled}
          onChange={(event) => {
            const picked = modes.find(
              ({ value }) => value === event.target.value,
            );
            if (picked !== undefined) onPick(picked.value);
          }}
        >
          {modes.map(({ value, name }) => (
            <option key={value} value={value}>
              {name}
            </option>
          ))}
        </select>
        <ChevronsUpDown aria-hidden />
      </span>
    </label>
  );
}
