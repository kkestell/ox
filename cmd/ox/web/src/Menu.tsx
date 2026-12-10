import { Check, ChevronRight, type LucideIcon } from "lucide-react";
import { classNames } from "./classNames.ts";
import styles from "./Menu.module.css";
import type { Point } from "./menu.ts";
import { Popover } from "./Popover.tsx";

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

export function Menu({
  label,
  className,
  at,
  items,
  onClose,
}: {
  label: string;
  className?: string;
  at: Point | Element;
  items: readonly (MenuItem | MenuGroup)[];
  onClose: () => void;
}) {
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
  return (
    <Popover
      label={label}
      role="menu"
      at={at}
      initialFocus="button:enabled"
      className={classNames(styles.menu, className)}
      onClose={onClose}
      onKeyDown={(event) => {
        const enabled = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled"));
        const index = enabled.indexOf(document.activeElement as HTMLButtonElement);
        let next: number;
        switch (event.key) {
          case "ArrowDown":
            next = (index + 1) % enabled.length;
            break;
          case "ArrowUp":
            next = (index + enabled.length - 1) % enabled.length;
            break;
          case "Home":
            next = 0;
            break;
          case "End":
            next = enabled.length - 1;
            break;
          case "Tab":
            event.preventDefault();
            onClose();
            return;
          default:
            return;
        }
        event.preventDefault();
        enabled[next]?.focus();
      }}
    >
      {items.map((entry) =>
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
      )}
    </Popover>
  );
}
