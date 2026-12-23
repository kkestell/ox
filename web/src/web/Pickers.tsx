import { ChevronsUpDown } from "lucide-react";
import type { Agent, AgentId } from "./session";
import type { Configured } from "./model";
import styles from "./Pickers.module.css";
import type { ApprovalMode, Setting } from "./urd";

type Choice = { value: string; name: string; disabled?: boolean };

/**
 * A native select beside its name. The browser supplies the menu, the
 * keyboard, and finding a choice by typing.
 */
function Picker({
  name,
  value,
  choices,
  disabled,
  onPick,
}: {
  name: string;
  value: string;
  choices: readonly Choice[];
  disabled: boolean;
  onPick: (value: string) => void;
}) {
  return (
    <label className={styles.picker}>
      <span className={styles.name}>{name}</span>
      <span className={styles.control}>
        <select
          aria-label={name}
          value={value}
          disabled={disabled}
          onChange={(event) => onPick(event.target.value)}
        >
          {choices.map((choice) => (
            <option
              key={choice.value}
              value={choice.value}
              disabled={choice.disabled}
            >
              {choice.name}
            </option>
          ))}
        </select>
        <ChevronsUpDown aria-hidden />
      </span>
    </label>
  );
}

/**
 * A picker for each of `settings`, showing the one `changing` as it will be. A
 * value the agent no longer offers shows, disabled, rather than one the
 * session is not on.
 */
export function SettingsPickers({
  settings,
  changing,
  disabled,
  onPick,
}: {
  settings: readonly Setting[];
  changing?: Configured | undefined;
  disabled: boolean;
  onPick: (setting: string, value: string) => void;
}) {
  return settings.map(({ id, name, value, choices }) => {
    const shown = changing?.setting === id ? changing.value : value;
    return (
      <Picker
        key={id}
        name={name}
        value={shown}
        choices={
          choices.some((choice) => choice.value === shown)
            ? choices
            : [...choices, { value: shown, name: shown, disabled: true }]
        }
        disabled={disabled}
        onPick={(picked) => onPick(id, picked)}
      />
    );
  });
}

/** The picker for a draft's agent, among those urd runs. */
export function AgentPicker({
  agents,
  agent,
  disabled,
  onPick,
}: {
  agents: readonly Agent[];
  agent: AgentId;
  disabled: boolean;
  onPick: (agent: AgentId) => void;
}) {
  return (
    <Picker
      name="Agent"
      value={agent}
      choices={[
        ...agents.map(({ id, name }) => ({ value: id, name })),
        // One urd no longer runs shows, disabled, as settings do.
        ...(agents.some(({ id }) => id === agent)
          ? []
          : [{ value: agent, name: agent, disabled: true }]),
      ]}
      disabled={disabled}
      onPick={onPick}
    />
  );
}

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
      title="Manual asks before Ur’s tools change a file, or read, search, or start a session outside this session’s directory. YOLO never asks. Neither limits tools an agent brings itself, as those other than Claude Code and Pi do."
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
