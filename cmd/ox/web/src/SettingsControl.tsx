import { Check, ChevronDown, Hand, type LucideIcon, Search, Shield, ShieldCheck, Zap } from "lucide-react";
import { type CSSProperties, useCallback, useEffect, useId, useState } from "react";
import { Button, IconButton } from "./Button.tsx";
import { HarnessIcon } from "./HarnessIcon.tsx";
import type { Layout } from "./layout.ts";
import { Menu } from "./Menu.tsx";
import { Picker } from "./Picker.tsx";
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
  const [open, setOpen] = useState<{ at: HTMLElement; popover: "model" | "permission_mode" }>();
  const close = useCallback(() => setOpen(undefined), []);
  // A change in flight leaves the picker usable, though it takes no choice
  // until the change settles; the settings close when they cannot be changed.
  const available = view.enabled || view.pending;
  const canOpen = active && available;
  useEffect(() => {
    if (!canOpen) close();
  }, [canOpen, close]);
  const { model, effort, permission_mode } = view.fields;
  const ModeIcon = permissionIcon(
    permission_mode.choices.find((c) => c.checked)?.selection.value ?? permission_mode.label,
  );
  return (
    <>
      <div className={styles.modelControl}>
        <Button
          aria-label={`Model: ${[model.label, effort.label].filter(Boolean).join(", ")}`}
          aria-description={view.pending ? "Settings pending" : undefined}
          aria-haspopup="dialog"
          aria-expanded={open?.popover === "model"}
          className={styles.trigger}
          disabled={!available}
          onClick={(e) => setOpen({ at: e.currentTarget, popover: "model" })}
        >
          <HarnessIcon harness={view.harness} />
          <span className={styles.summary}>
            <span className={styles.model}>{model.label}</span>
            {effort.label && <span className={styles.effortLabel}> {effort.label}</span>}
          </span>
          {view.pending ? (
            <Spinner role="img" aria-label="Settings pending" className="spin" />
          ) : (
            <ChevronDown aria-hidden />
          )}
        </Button>
        {open && canOpen && open.popover === "model" && (
          <ModelPicker view={view} at={open.at} layout={layout} onClose={close} onChoose={onChoose} />
        )}
      </div>
      <IconButton
        className={styles.mode}
        icon={ModeIcon}
        label={`Permission Mode: ${permission_mode.label}`}
        aria-haspopup={layout === "phone" ? "dialog" : "menu"}
        aria-expanded={open?.popover === "permission_mode"}
        disabled={!permission_mode.enabled}
        onClick={(e) => setOpen({ at: e.currentTarget, popover: "permission_mode" })}
      />
      {open && canOpen && open.popover === "permission_mode" && (
        <Menu
          label="Permission mode"
          layout={layout}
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
    </>
  );
}

function ModelPicker({
  view,
  at,
  layout,
  onClose,
  onChoose,
}: {
  view: SettingsView;
  at: HTMLElement;
  layout: Layout;
  onClose: () => void;
  onChoose: (selection: Selection) => void;
}) {
  const id = useId();
  const [query, setQuery] = useState("");
  const { model, effort } = view.fields;
  const groups = matchingModels(model.choices, query);
  const matches = groups.flatMap((group) => group.models);
  const [active, setActive] = useState(() =>
    Math.max(
      0,
      matches.findIndex((c) => c.checked),
    ),
  );
  const current = matches[Math.min(active, matches.length - 1)];
  const optionID = (choice: Choice<ModelSelection>) => `${id}-${choice.selection.harness}-${choice.selection.value}`;
  const choose = (choice: Choice<ModelSelection>) => {
    if (model.enabled && !choice.checked) {
      setActive(matches.indexOf(choice));
      onChoose(choice.selection);
    }
  };
  return (
    <Picker
      layout={layout}
      label="Model"
      at={{ element: at, align: "start" }}
      initialFocus={layout === "desktop" ? "input" : undefined}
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
        {groups.map(({ harness, models }) => (
          // biome-ignore lint/a11y/useSemanticElements: a group of listbox options, not a fieldset.
          <div key={harness} role="group" aria-labelledby={`${id}-${harness}`}>
            <h3 className={styles.heading} id={`${id}-${harness}`}>
              <HarnessIcon harness={harness} />
              {harnessLabel(harness)}
            </h3>
            {models.map((choice) => (
              <div
                key={optionID(choice)}
                id={optionID(choice)}
                ref={choice === current ? (element) => element?.scrollIntoView({ block: "nearest" }) : undefined}
                role="option"
                tabIndex={-1}
                aria-selected={choice.checked}
                aria-label={`${choice.name}, ${harnessLabel(harness)}`}
                aria-disabled={!model.enabled}
                data-active={choice === current}
                className={styles.option}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => choose(choice)}
              >
                <span className={styles.name}>{choice.name}</span>
                {choice.checked && <Check aria-hidden />}
              </div>
            ))}
          </div>
        ))}
      </div>
      {!matches.length && (
        <div role="status" className={styles.empty}>
          No models match.
        </div>
      )}
      {effort.choices.length > 1 && <Effort key={model.label} menu={effort} onChoose={onChoose} />}
    </Picker>
  );
}

function Effort({ menu, onChoose }: { menu: SettingMenu; onChoose: (selection: Selection) => void }) {
  const id = useId();
  const [moved, setMoved] = useState<number>();
  const checked = menu.choices.findIndex((c) => c.checked);
  const position = moved ?? Math.max(0, checked);
  const last = menu.choices.length - 1;
  // One selection per gesture, not a request at every step the thumb crosses.
  const end = () => {
    const choice = moved !== undefined && menu.choices[moved];
    if (choice && menu.enabled && !choice.checked) onChoose(choice.selection);
    setMoved(undefined);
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
        step={1}
        value={position}
        aria-valuetext={moved === undefined ? menu.label : menu.choices[position]?.name}
        disabled={!menu.enabled}
        style={{ "--progress": position / last } as CSSProperties}
        className={styles.slider}
        onChange={(event) => setMoved(event.currentTarget.valueAsNumber)}
        onPointerDown={(event) => event.currentTarget.setPointerCapture(event.pointerId)}
        onPointerUp={end}
        onPointerCancel={() => setMoved(undefined)}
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
