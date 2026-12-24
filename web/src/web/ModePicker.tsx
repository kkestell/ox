import { ChevronsUpDown } from "lucide-react";
import { useId } from "react";
import { Button } from "./Button";
import { Menu } from "./Menu";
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
  const id = useId();
  const current = modes.find(({ value }) => value === mode)?.name;
  return (
    <>
      <Button
        className={styles.picker}
        aria-label={`Approvals: ${current}`}
        aria-haspopup="menu"
        popoverTarget={id}
        disabled={disabled}
        title="Manual asks before Ur’s tools change a file, or read, search, move, or start a session outside this session’s current directory. YOLO never asks. Neither limits tools an agent brings itself, as those other than Claude Code and Pi do."
      >
        <span className={styles.name}>Approvals</span>
        {current}
        <ChevronsUpDown aria-hidden />
      </Button>
      <Menu
        id={id}
        label="Approvals"
        align="start"
        items={modes.map(({ value, name }) => ({
          id: value,
          label: name,
          checked: value === mode,
          onSelect: () => onPick(value),
        }))}
      />
    </>
  );
}
