import { Check, ChevronDown, Hand, type LucideIcon, Search, Shield, ShieldCheck, Zap } from "lucide-react";
import { type CSSProperties, type MouseEvent, useCallback, useEffect, useId, useState } from "react";
import { IconButton } from "./Button.tsx";
import { HarnessIcon } from "./HarnessIcon.tsx";
import type { Layout } from "./layout.ts";
import { Menu } from "./Menu.tsx";
import { Popover } from "./Popover.tsx";
import styles from "./SettingsControl.module.css";
import { Spinner } from "./Spinner.ts";
import {
  type Choice,
  harnessLabel,
  type ModelSelection,
  matchingModels,
  type Selection,
  type SettingMenu,
  type SettingsView,
} from "./settings.ts";

const permissionIcons: Record<string, LucideIcon> = { manual: Hand, auto: ShieldCheck, yolo: Zap };
const permissionIcon = (mode: string) => permissionIcons[mode] ?? Shield;

// SettingsControl shows the session's model and effort, which open the model
// picker, and its permission mode, which opens a menu of modes.
export function SettingsControl({
  view,
  active,
  layout,
  onChoose,
}: {
  view: SettingsView;
  active: boolean;
  layout: Layout;
  onChoose: (selection: Selection) => void;
}) {
  const [open, setOpen] = useState<{ at: Element; popover: "model" | "permission_mode" }>();
  const close = useCallback(() => setOpen(undefined), []);
  // A change in flight leaves the picker usable, though it takes no choice
  // until the change settles; the settings close when they cannot be changed.
  const available = view.enabled || view.pending;
  const canOpen = active && available;
  useEffect(() => {
    if (!canOpen) close();
  }, [canOpen, close]);
  const { model, effort, permission_mode } = view.fields;
  const opener = (popover: "model" | "permission_mode") => (event: MouseEvent<HTMLButtonElement>) => {
    setOpen({ at: event.currentTarget, popover });
  };
  return (
    <div className={styles.control}>
      <button
        type="button"
        aria-label={`Model: ${[model.label, effort.label].filter(Boolean).join(", ")}`}
        aria-description={view.pending ? "Settings pending" : undefined}
        aria-haspopup="dialog"
        aria-expanded={open?.popover === "model"}
        className={styles.trigger}
        disabled={!available}
        onClick={opener("model")}
      >
        <HarnessIcon harness={view.harness} />
        <span className={styles.model} data-fit-truncates>
          {model.label}
        </span>
        {effort.label && <span data-fit-part="effort">{effort.label}</span>}
        {view.pending ? (
          <Spinner role="img" aria-label="Settings pending" className="spin" />
        ) : (
          <ChevronDown aria-hidden />
        )}
      </button>
      <IconButton
        icon={permissionIcon(permission_mode.choices.find((c) => c.checked)?.selection.value ?? permission_mode.label)}
        label={`Permission Mode: ${permission_mode.label}`}
        aria-haspopup="menu"
        aria-expanded={open?.popover === "permission_mode"}
        className={styles.permission}
        disabled={!permission_mode.enabled}
        onClick={opener("permission_mode")}
      />
      {open && canOpen && open.popover === "model" && (
        <ModelPicker view={view} at={open.at} searchFirst={layout === "desktop"} onClose={close} onChoose={onChoose} />
      )}
      {open && canOpen && open.popover === "permission_mode" && (
        <Menu
          label="Permission Mode"
          at={open.at}
          onClose={close}
          items={permission_mode.choices.map(({ selection, name, checked }) => ({
            id: selection.value,
            label: name,
            icon: permissionIcon(selection.value),
            checked,
            onSelect: () => onChoose(selection),
          }))}
        />
      )}
    </div>
  );
}

function ModelPicker({
  view,
  at,
  searchFirst,
  onClose,
  onChoose,
}: {
  view: SettingsView;
  at: Element;
  searchFirst: boolean;
  onClose: () => void;
  onChoose: (selection: Selection) => void;
}) {
  const id = useId();
  const [query, setQuery] = useState("");
  const matches = matchingModels(view.fields.model.choices, query);
  const [active, setActive] = useState(() =>
    Math.max(
      0,
      matches.findIndex((c) => c.checked),
    ),
  );
  const current = matches[Math.min(active, matches.length - 1)];
  const optionID = (choice: Choice<ModelSelection>) => `${id}-${choice.selection.harness}-${choice.selection.value}`;
  const choose = (choice: Choice<ModelSelection>) => {
    if (!choice.checked) onChoose(choice.selection);
  };
  return (
    <Popover
      label="Model"
      role="dialog"
      at={at}
      initialFocus={searchFirst ? "input" : undefined}
      className={styles.picker}
      onClose={onClose}
    >
      <div className={styles.search}>
        <Search aria-hidden />
        <input
          type="text"
          role="combobox"
          aria-label="Search models"
          aria-controls={`${id}-models`}
          aria-expanded={matches.length > 0}
          aria-autocomplete="list"
          aria-activedescendant={current ? optionID(current) : undefined}
          placeholder="Search models"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setActive(0);
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              if (matches.length) {
                const step = event.key === "ArrowDown" ? 1 : matches.length - 1;
                setActive(((current ? matches.indexOf(current) : 0) + step) % matches.length);
              }
            } else if (event.key === "Enter" && current) {
              event.preventDefault();
              choose(current);
            }
          }}
        />
      </div>
      <div role="listbox" id={`${id}-models`} aria-label="Models" className={styles.models}>
        {matches.map((choice, index) => (
          <div
            key={optionID(choice)}
            id={optionID(choice)}
            ref={choice === current ? (element) => element?.scrollIntoView({ block: "nearest" }) : undefined}
            role="option"
            tabIndex={-1}
            aria-selected={choice.checked}
            aria-label={`${choice.name}, ${harnessLabel(choice.selection.harness)}`}
            aria-disabled={!view.fields.model.enabled}
            data-active={choice === current}
            className={styles.option}
            onMouseDown={(event) => event.preventDefault()}
            onMouseMove={() => setActive(index)}
            onClick={() => choose(choice)}
          >
            <HarnessIcon harness={choice.selection.harness} />
            <span className={styles.name}>{choice.name}</span>
            {choice.checked && <Check aria-hidden />}
          </div>
        ))}
      </div>
      {matches.length === 0 && (
        <div role="status" className={styles.empty}>
          No models match.
        </div>
      )}
      {view.fields.effort.choices.length > 1 && <Effort menu={view.fields.effort} onChoose={onChoose} />}
    </Popover>
  );
}

// Effort is a slider over the model's efforts. Moving the thumb chooses
// nothing until the gesture ends: the pointer lifts, anywhere, or the key is
// released.
// The moved position holds until the chosen effort changes.
function Effort({ menu, onChoose }: { menu: SettingMenu; onChoose: (selection: Selection) => void }) {
  const id = useId();
  const [moved, setMoved] = useState<{ index: number; from: string }>();
  const last = menu.choices.length - 1;
  const checked = menu.choices.findIndex((c) => c.checked);
  const dragged = moved?.from === menu.label ? moved.index : undefined;
  const position = dragged ?? Math.max(0, checked);
  const end = () => {
    if (dragged === undefined || !menu.enabled) return;
    const choice = menu.choices[dragged]!;
    if (choice.checked) setMoved(undefined);
    else onChoose(choice.selection);
  };
  // A pointer may lift outside the slider.
  useEffect(() => {
    if (dragged === undefined) return;
    const cancel = () => setMoved(undefined);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", cancel);
    return () => {
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", cancel);
    };
  });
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
        step={1}
        value={position}
        aria-valuetext={dragged === undefined && checked < 0 ? menu.label : menu.choices[position]!.name}
        aria-disabled={!menu.enabled}
        style={{ "--progress": position / last } as CSSProperties}
        className={styles.slider}
        onChange={(event) => {
          if (menu.enabled) setMoved({ index: event.target.valueAsNumber, from: menu.label });
        }}
        onKeyUp={end}
      />
      <div className={styles.ticks} aria-hidden>
        {menu.choices.map((choice, index) => (
          <span key={choice.selection.value} style={{ "--step": index / last } as CSSProperties}>
            {choice.name}
          </span>
        ))}
      </div>
    </div>
  );
}
