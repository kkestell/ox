import { Check, ChevronDown, LoaderCircle, Search, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Button, IconButton } from "./Button";
import { classNames } from "./classNames";
import { HarnessIcon } from "./HarnessIcon";
import { keepFocus, keyboardOnScreen } from "./keyboard";
import styles from "./ModelPicker.module.css";
import { filterGroups, type ModelGroup } from "./offer";
import popover from "./Popover.module.css";
import type { Agent, AgentId } from "./session";
import type { Choice, Setting } from "../shared/oxd";

declare module "react" {
  interface CSSProperties {
    /** How far along the effort slider something is, from 0 to 1. */
    "--along"?: number;
  }
}

type Picking = {
  agent: Agent;
  /** The models to pick from, by the agent that offers them. */
  groups: readonly ModelGroup[];
  model: Setting | undefined;
  effort: Setting | undefined;
  onModel: (agent: AgentId, model: string) => void;
  onEffort: (effort: string) => void;
};

const nameOf = ({ value, choices }: Setting) =>
  choices.find((choice) => choice.value === value)?.name ?? value;

/**
 * What a session runs on, its agent, model and effort, as a button that opens
 * a picker of them.
 */
export function ModelPicker({
  settings,
  busy,
  disabled,
  onOpen,
  ...picking
}: Omit<Picking, "model" | "effort"> & {
  settings: readonly Setting[];
  /** What it waits for, if anything. */
  busy?: string | false;
  disabled: boolean;
  onOpen?: () => void;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const model = settings.find((setting) => setting.id === "model");
  const effort = settings.find((setting) => setting.id === "effort");
  const { agent } = picking;
  const modelName = model && nameOf(model);
  const effortName = effort && nameOf(effort);
  const names = [agent.name, modelName, effortName].filter(Boolean);
  return (
    <>
      <Button
        className={styles.trigger}
        aria-label={`Model: ${names.join(", ")}`}
        aria-haspopup="dialog"
        popoverTarget={id}
        onMouseDown={keepFocus}
        disabled={disabled}
      >
        <HarnessIcon agent={agent.id} />
        <span className={styles.model}>{modelName ?? agent.name}</span>
        {effortName && <span>{effortName}</span>}
        {busy ? (
          <LoaderCircle role="img" aria-label={busy} className="spin" />
        ) : (
          <ChevronDown aria-hidden />
        )}
      </Button>
      <div
        id={id}
        popover="auto"
        role="dialog"
        aria-label="Model"
        data-anchor="start"
        className={classNames(popover.popover, styles.picker)}
        onMouseDown={keepFocus}
        onBeforeToggle={(event) => {
          if (event.newState !== "open") return;
          setOpen(true);
          onOpen?.();
        }}
        // Once shown, when its parts can take focus and scroll, and once
        // closed, when the browser has returned focus from them.
        onToggle={({ currentTarget: picker, newState }) => {
          if (newState === "closed") {
            setOpen(false);
            return;
          }
          if (!keyboardOnScreen()) {
            picker.querySelector("input")?.focus({ preventScroll: true });
          }
          picker
            .querySelector("[data-active=true]")
            ?.scrollIntoView({ block: "nearest" });
        }}
      >
        {open && (
          <Picker {...picking} model={model} effort={effort} popoverId={id} />
        )}
      </div>
    </>
  );
}

/** The open picker. The keyboard stays in the search, moving through the models. */
function Picker({
  agent,
  groups,
  model,
  effort,
  onModel,
  onEffort,
  popoverId,
}: Picking & {
  /** The popover it is in, for its Close. */
  popoverId: string;
}) {
  const id = useId();
  const list = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  /** The key of the model the arrows last moved to. */
  const [moved, setMoved] = useState<string | null>(null);
  const keyOf = (of: AgentId, value: string) => `${id}-${of}-${value}`;
  const picked = model && keyOf(agent.id, model.value);
  const shown = filterGroups(groups, query);
  const options = shown.flatMap(({ agent, models }) =>
    models.map(({ value }) => ({
      key: keyOf(agent.id, value),
      pick: () => onModel(agent.id, value),
    })),
  );
  const active =
    options.find(({ key }) => key === moved) ??
    (query === "" ? options.find(({ key }) => key === picked) : undefined) ??
    options[0];
  const move = (step: number) => {
    const from = active ? options.indexOf(active) : 0;
    const next = options.at((from + step) % options.length);
    if (next) setMoved(next.key);
  };
  const slider = effort !== undefined && effort.choices.length > 1;
  // Whatever moves the active model or resizes the list can hide it.
  useEffect(() => {
    list.current
      ?.querySelector("[data-active=true]")
      ?.scrollIntoView({ block: "nearest" });
  }, [active?.key, options.length, slider]);
  return (
    <>
      <div className={styles.search}>
        <Search aria-hidden />
        <input
          type="text"
          role="combobox"
          aria-label="Search models"
          aria-controls={`${id}-models`}
          aria-expanded
          aria-autocomplete="list"
          aria-activedescendant={active?.key}
          placeholder="Search models"
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setMoved(null);
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "ArrowDown") move(1);
            else if (event.key === "ArrowUp") move(-1);
            else if (event.key === "Enter") active?.pick();
            else return;
            event.preventDefault();
          }}
        />
        <IconButton
          icon={X}
          label="Close"
          className={styles.close}
          popoverTarget={popoverId}
          popoverTargetAction="hide"
        />
      </div>
      <div
        ref={list}
        role="listbox"
        id={`${id}-models`}
        aria-label="Models"
        className={styles.models}
      >
        {shown.map(({ agent, models, note }) => (
          <div
            key={agent.id}
            role="group"
            aria-labelledby={`${id}-${agent.id}`}
          >
            <h3 id={`${id}-${agent.id}`} className={styles.heading}>
              <HarnessIcon agent={agent.id} />
              {agent.name}
            </h3>
            {note !== null && <p className={styles.note}>{note}</p>}
            {models.map(({ value, name }) => {
              const key = keyOf(agent.id, value);
              return (
                <button
                  key={key}
                  id={key}
                  type="button"
                  role="option"
                  tabIndex={-1}
                  aria-selected={key === picked}
                  data-active={key === active?.key}
                  className={styles.option}
                  onClick={() => {
                    setMoved(key);
                    onModel(agent.id, value);
                  }}
                >
                  <span className={styles.name}>{name}</span>
                  {key === picked && <Check aria-hidden />}
                </button>
              );
            })}
          </div>
        ))}
      </div>
      {options.length === 0 && query !== "" && (
        <p role="status" className={styles.note}>
          No models match.
        </p>
      )}
      {slider && (
        // Keyed by model, so a drag on one doesn't carry to another.
        <Effort key={picked} setting={effort} onPick={onEffort} />
      )}
    </>
  );
}

/** A slider over the efforts a model takes. */
function Effort({
  setting: { value, choices },
  onPick,
}: {
  setting: Setting;
  onPick: (effort: string) => void;
}) {
  const id = useId();
  /** Where the user has moved the thumb without letting go. */
  const [moved, setMoved] = useState<number | null>(null);
  const picked = choices.findIndex((choice) => choice.value === value);
  const position = moved ?? Math.max(0, picked);
  const last = choices.length - 1;
  // One pick when the user lets go, not one at every step the thumb crosses.
  const end = () => {
    const choice: Choice | undefined = choices[position];
    if (choice && position !== picked && moved !== null) onPick(choice.value);
    setMoved(null);
  };
  return (
    <div className={styles.effort}>
      <label htmlFor={id} className={styles.heading}>
        Effort
      </label>
      <input
        id={id}
        type="range"
        min={0}
        max={last}
        value={position}
        aria-valuetext={choices[moved ?? picked]?.name}
        style={{ "--along": position / last }}
        onChange={(event) => setMoved(event.currentTarget.valueAsNumber)}
        onPointerUp={end}
        // Safari on an iPhone moves the thumb to a tap only after its release.
        onClick={end}
        onPointerCancel={() => setMoved(null)}
        onKeyUp={end}
      />
      <div className={styles.ticks} aria-hidden>
        {choices.map(({ value, name }, index) => (
          <span key={value} style={{ "--along": index / last }}>
            {name}
          </span>
        ))}
      </div>
    </div>
  );
}
