import { Check, ChevronRight, type LucideIcon } from "lucide-react";
import type { KeyboardEvent } from "react";
import { classNames } from "./classNames.ts";
import type { Layout } from "./layout.ts";
import styles from "./Menu.module.css";
import type { Point } from "./menu.ts";
import { Picker } from "./Picker.tsx";
import { type ElementAnchor, Popover } from "./Popover.tsx";

export type MenuItem = {
  id?: string;
  label: string;
  icon?: LucideIcon;
  onSelect?: () => void;
  checked?: boolean;
  detail?: string;
  chevron?: boolean;
};

export type MenuGroup = { id: string; label: string; items: readonly MenuItem[] };

type MenuProps = {
  label: string;
  items: readonly (MenuItem | MenuGroup)[];
  onClose: () => void;
} & (
  | { at: Point | ElementAnchor; layout?: never; className?: string }
  | { at: HTMLElement; layout: Layout; className?: never }
);

export function Menu({ label, className, at, layout, items, onClose }: MenuProps) {
  const renderItem = ({ id, label, icon: Icon, onSelect, checked, detail, chevron }: MenuItem) => (
    <button
      key={id ?? label}
      type="button"
      {...(checked === undefined ? { role: "menuitem" } : { role: "menuitemradio", "aria-checked": checked })}
      disabled={!onSelect}
      onClick={() => {
        onClose();
        onSelect?.();
      }}
    >
      {Icon && <Icon aria-hidden />}
      <span className={styles.label}>{label}</span>
      {detail && <span className={styles.detail}>{detail}</span>}
      {checked && <Check aria-hidden />}
      {chevron && <ChevronRight aria-hidden />}
    </button>
  );
  const rows = items.map((entry) =>
    "items" in entry ? (
      // biome-ignore lint/a11y/useSemanticElements: menu item groups are not form fieldsets.
      <div key={entry.id} role="group" aria-label={entry.label}>
        <div className={styles.heading} aria-hidden>
          {entry.label}
        </div>
        {entry.items.map(renderItem)}
      </div>
    ) : (
      renderItem(entry)
    ),
  );
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing || event.altKey || event.metaKey || event.ctrlKey) return;
    const enabled = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled"));
    const index = enabled.indexOf(document.activeElement as HTMLButtonElement);
    let next: HTMLButtonElement | undefined;
    switch (event.key) {
      case "ArrowDown":
        next = enabled[(index + 1) % enabled.length];
        break;
      case "ArrowUp":
        next = enabled[(index + enabled.length - 1) % enabled.length];
        break;
      case "Home":
        next = enabled[0];
        break;
      case "End":
        next = enabled.at(-1);
        break;
      case "Tab":
        event.preventDefault();
        onClose();
        return;
      default:
        if (!/^\p{L}$/u.test(event.key)) return;
        next = [...enabled.slice(index + 1), ...enabled.slice(0, index + 1)].find((button) =>
          button.textContent.toLocaleLowerCase().startsWith(event.key.toLocaleLowerCase()),
        );
    }
    event.preventDefault();
    next?.focus();
  };
  if (layout)
    return (
      <Picker
        layout={layout}
        at={{ element: at, align: "start" }}
        label={label}
        initialFocus="[aria-checked=true]"
        onClose={onClose}
      >
        {layout === "desktop" && <h2 className={styles.heading}>{label}</h2>}
        <div role="menu" aria-label={label} className={styles.menu} onKeyDown={onKeyDown}>
          {rows}
        </div>
      </Picker>
    );
  return (
    <Popover
      label={label}
      role="menu"
      at={at}
      initialFocus="button:enabled"
      className={classNames(styles.menu, className)}
      onClose={onClose}
      onKeyDown={onKeyDown}
    >
      {rows}
    </Popover>
  );
}
