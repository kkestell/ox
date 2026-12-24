import { Hand, type LucideIcon, Zap } from "lucide-react";
import { useId } from "react";
import { IconButton } from "./Button";
import { Menu } from "./Menu";
import type { ApprovalMode } from "../shared/urd";

const modes: Record<ApprovalMode, { name: string; icon: LucideIcon }> = {
  manual: { name: "Manual", icon: Hand },
  yolo: { name: "YOLO", icon: Zap },
};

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
  const { name, icon } = modes[mode];
  const label = `Approvals: ${name}`;
  return (
    <>
      <IconButton
        icon={icon}
        label={label}
        aria-haspopup="menu"
        popoverTarget={id}
        disabled={disabled}
        title={`${label}. Manual asks before Ur’s tools change a file, or read, search, move, or start a session outside this session’s current directory. YOLO never asks. Neither limits tools an agent brings itself, as those other than Claude Code and Pi do.`}
      />
      <Menu
        id={id}
        label="Approvals"
        align="start"
        items={(["manual", "yolo"] as const).map((value) => ({
          id: value,
          label: modes[value].name,
          icon: modes[value].icon,
          checked: value === mode,
          onSelect: () => onPick(value),
        }))}
      />
    </>
  );
}
