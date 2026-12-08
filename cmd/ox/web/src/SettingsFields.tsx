import type { JSX } from "@solidjs/web";
import { createMemo, createSignal, createUniqueId, For, Match, Show, Switch } from "solid-js";
import { HarnessIcon } from "./HarnessIcon";
import { Icon, type SymbolName } from "./Icon";
import { type Catalog, choiceName, choose, efforts, type NewSessionForm, type SettingMenu } from "./newSession";
import type { Option } from "./protocol";
import { Spinner } from "./Spinner";

// MenuEntry is one entry of a pull-down menu: a choice that shows a checkmark
// when chosen, an action, a divider, a section's title, or a submenu.
export type MenuEntry =
  | {
      kind: "choice";
      key?: string;
      label: string;
      checked: boolean;
      disabled?: boolean;
      icon?: SymbolName;
      onChoose(): void;
    }
  | { kind: "action"; label: string; disabled?: boolean; icon?: SymbolName; onChoose(): void }
  | { kind: "divider" }
  | { kind: "section"; title: string }
  | { kind: "submenu"; label: string; disabled?: boolean; entries: MenuEntry[] };

// focusItem moves focus among a menu's enabled items: by step from the
// focused one, or to the first.
function focusItem(menu: HTMLElement, step: number) {
  const items = [...menu.querySelectorAll<HTMLElement>(":scope > [role^=menuitem]:not([aria-disabled=true])")];
  const at = items.indexOf(document.activeElement as HTMLElement);
  items[at < 0 ? 0 : (at + step + items.length) % items.length]?.focus();
}

// MenuList is a menu's entries in a popover anchored to anchor. Up and Down
// move among its items, Right and Return open a submenu, and Left closes one.
// Choosing an item closes every menu.
function MenuList(props: {
  id: string;
  label: string;
  anchor: string;
  entries: MenuEntry[];
  sub?: boolean;
  ref(menu: HTMLDivElement): void;
  onOpen?(open: boolean): void;
  onDone(): void;
}) {
  let menu!: HTMLDivElement;
  return (
    <div
      ref={(el) => {
        menu = el;
        props.ref(el);
      }}
      id={props.id}
      popover="auto"
      role="menu"
      aria-label={props.label}
      class={["pull-down", { sub: props.sub }]}
      style={{ "position-anchor": props.anchor }}
      onToggle={(event) => {
        props.onOpen?.(event.newState === "open");
        if (event.newState === "open") focusItem(menu, 0);
      }}
      onKeyDown={(event) => {
        if (event.target instanceof HTMLElement && event.target.parentElement !== menu) return;
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          focusItem(menu, event.key === "ArrowDown" ? 1 : -1);
        } else if (event.key === "ArrowLeft" && props.sub) {
          event.preventDefault();
          menu.hidePopover();
        }
      }}
    >
      <For
        each={props.entries}
        keyed={(entry) =>
          entry.kind === "divider"
            ? "divider"
            : entry.kind === "section"
              ? `section:${entry.title}`
              : entry.kind === "choice"
                ? `choice:${entry.key ?? entry.label}`
                : `${entry.kind}:${entry.label}`
        }
      >
        {(entry) => <MenuRow entry={entry()} onDone={props.onDone} />}
      </For>
    </div>
  );
}

function MenuRow(props: { entry: MenuEntry; onDone(): void }) {
  const choose = (onChoose: () => void, disabled?: boolean) => {
    if (disabled) return;
    props.onDone();
    onChoose();
  };
  return (
    <Switch>
      <Match when={props.entry.kind === "divider"}>
        <hr />
      </Match>
      <Match when={props.entry.kind === "section" && props.entry}>
        {(section) => <p class="section">{section().title}</p>}
      </Match>
      <Match when={props.entry.kind === "submenu" && props.entry}>
        {(submenu) => <Submenu entry={submenu()} onDone={props.onDone} />}
      </Match>
      <Match when={props.entry.kind === "choice" && props.entry}>
        {(item) => (
          <button
            type="button"
            role="menuitemradio"
            tabindex="-1"
            aria-checked={item().checked ? "true" : "false"}
            aria-disabled={item().disabled ? "true" : undefined}
            onPointerMove={(event) => event.currentTarget.focus()}
            onClick={() => choose(item().onChoose, item().disabled)}
          >
            <ItemLabel checked={item().checked} icon={item().icon} label={item().label} />
          </button>
        )}
      </Match>
      <Match when={props.entry.kind === "action" && props.entry}>
        {(item) => (
          <button
            type="button"
            role="menuitem"
            tabindex="-1"
            aria-disabled={item().disabled ? "true" : undefined}
            onPointerMove={(event) => event.currentTarget.focus()}
            onClick={() => choose(item().onChoose, item().disabled)}
          >
            <ItemLabel checked={false} icon={item().icon} label={item().label} />
          </button>
        )}
      </Match>
    </Switch>
  );
}

// ItemLabel is a menu item's checkmark column, icon, and label.
function ItemLabel(props: { checked: boolean; icon?: SymbolName; label: string }) {
  return (
    <>
      <span class="check">
        <Show when={props.checked}>
          <Icon name="checkmark" />
        </Show>
      </span>
      <Show when={props.icon}>{(icon) => <Icon name={icon()} />}</Show>
      <span class="label">{props.label}</span>
    </>
  );
}

// Submenu is an item that opens its entries beside it on hover, a click,
// Right, or Return.
function Submenu(props: { entry: Extract<MenuEntry, { kind: "submenu" }>; onDone(): void }) {
  const id = createUniqueId();
  const anchor = `--${id}`;
  const [open, setOpen] = createSignal(false);
  let sub!: HTMLDivElement;
  const show = () => {
    if (!props.entry.disabled && !sub.matches(":popover-open")) sub.showPopover();
  };
  return (
    <>
      <button
        type="button"
        role="menuitem"
        tabindex="-1"
        aria-haspopup="menu"
        aria-expanded={open() ? "true" : "false"}
        aria-disabled={props.entry.disabled ? "true" : undefined}
        style={{ "anchor-name": anchor }}
        onPointerEnter={(event) => {
          event.currentTarget.focus();
          show();
        }}
        onClick={show}
        onKeyDown={(event) => {
          if (event.key === "ArrowRight" || event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            show();
          }
        }}
      >
        <span class="check" />
        <span class="label">{props.entry.label}</span>
        <Icon name="chevron.right" />
      </button>
      <MenuList
        id={id}
        label={props.entry.label}
        anchor={anchor}
        entries={props.entry.entries}
        sub
        ref={(el) => (sub = el)}
        onOpen={setOpen}
        onDone={props.onDone}
      />
    </>
  );
}

// PullDown is a button showing label that opens a menu of entries above it, a
// SwiftUI Menu in the composer: its label alone, its items in written order.
export function PullDown(props: {
  name: string;
  label: JSX.Element;
  entries: MenuEntry[];
  disabled?: boolean;
  busy?: boolean;
  class?: string;
}) {
  const id = createUniqueId();
  let menu!: HTMLDivElement;
  return (
    <>
      <button
        type="button"
        class={["pull-down-button", props.class]}
        aria-label={props.name}
        aria-haspopup="menu"
        aria-busy={props.busy ? "true" : undefined}
        popovertarget={id}
        disabled={props.disabled}
        style={{ "anchor-name": `--${id}` }}
      >
        {props.label}
      </button>
      <MenuList
        id={id}
        label={props.name}
        anchor={`--${id}`}
        entries={props.entries}
        ref={(el) => (menu = el)}
        onDone={() => menu.hidePopover()}
      />
    </>
  );
}

// SettingsLabel is the composer's settings menu button: the harness's icon,
// the model, the effort beside it in secondary text, and a spinner while a
// change is pending.
export function SettingsLabel(props: { harness: string; model?: string; effort?: string; pending?: boolean }) {
  return (
    <span class="settings-label">
      <HarnessIcon harness={props.harness} />
      <Show when={props.model}>
        <span class="model">{props.model}</span>
      </Show>
      <Show when={props.effort}>
        <span class="effort">{props.effort}</span>
      </Show>
      <Show when={props.pending}>
        <Spinner label="Changing settings" />
      </Show>
    </span>
  );
}

const choices = (options: Option[], current: string, onChoose: (id: string) => void): MenuEntry[] =>
  options.map((o) => ({
    kind: "choice",
    key: o.id,
    label: o.name,
    checked: o.id === current,
    onChoose: () => onChoose(o.id),
  }));

// SettingsMenus are a session's model, effort, and permission mode menus. A
// change in flight shows its requested value and a spinner.
export function SettingsMenus(props: {
  harness: string;
  menus: SettingMenu[];
  onChoose(menu: SettingMenu, id: string): void;
}) {
  const menu = (field: SettingMenu["field"]) => props.menus.find((m) => m.field === field);
  const entries = createMemo((): MenuEntry[] =>
    props.menus.map((m) => ({
      kind: "submenu",
      label: m.title,
      disabled: !m.enabled,
      entries: choices(m.choices, m.current, (id) => {
        if (id !== m.current || m.field === "model") props.onChoose(m, id);
      }),
    })),
  );
  return (
    <PullDown
      name="Settings"
      entries={entries()}
      label={
        <SettingsLabel
          harness={props.harness}
          model={choiceName(menu("model"))}
          effort={choiceName(menu("effort")) || undefined}
          pending={props.menus.some((m) => m.pending)}
        />
      }
    />
  );
}

// NewSessionMenus are a new-session draft's settings menu: the model grouped
// by harness, the effort, and the permission mode. Nothing changes while the
// creation is in flight.
export function NewSessionMenus(props: {
  form: NewSessionForm;
  catalog: Catalog;
  disabled: boolean;
  onChange(form: NewSessionForm): void;
}) {
  const offered = () => efforts(props.form, props.catalog);
  const entries = createMemo((): MenuEntry[] => [
    {
      kind: "submenu",
      label: "Model",
      entries: Object.keys(props.catalog.harnesses)
        .sort()
        .flatMap((harness): MenuEntry[] => [
          { kind: "section", title: harness },
          ...props.catalog.harnesses[harness].models.map(
            (model): MenuEntry => ({
              kind: "choice",
              key: `${harness}:${model.id}`,
              label: model.name,
              checked: props.form.harness === harness && props.form.model === model.id,
              onChoose: () => props.onChange(choose(props.form, harness, model.id, props.catalog)),
            }),
          ),
        ]),
    },
    {
      kind: "submenu",
      label: "Effort",
      disabled: offered().length < 2,
      entries: choices(offered(), props.form.effort, (effort) => props.onChange({ ...props.form, effort })),
    },
    {
      kind: "submenu",
      label: "Permission Mode",
      entries: choices(props.catalog.permission_modes, props.form.permission_mode, (mode) =>
        props.onChange({ ...props.form, permission_mode: mode }),
      ),
    },
  ]);
  return (
    <PullDown
      name="Settings"
      disabled={props.disabled}
      entries={entries()}
      label={
        <SettingsLabel
          harness={props.form.harness}
          model={
            props.catalog.harnesses[props.form.harness]?.models.find((m) => m.id === props.form.model)?.name ??
            props.form.model
          }
          effort={offered().find((e) => e.id === props.form.effort)?.name}
        />
      }
    />
  );
}
