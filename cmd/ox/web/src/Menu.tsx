import { Check, ChevronRight } from "lucide-react";
import { useLayoutEffect, useRef } from "react";
import styles from "./Menu.module.css";
import { menuPosition, type Point } from "./menu.ts";

export type MenuItem = {
  id?: string;
  label: string;
  onSelect?: () => void;
  checked?: boolean;
  detail?: string;
  chevron?: boolean;
};

export type MenuGroup = { id: string; label: string; items: readonly MenuItem[] };

export function Menu({
  label,
  at,
  items,
  onClose,
}: {
  label: string;
  at: Point;
  items: readonly (MenuItem | MenuGroup)[];
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const menu = ref.current!;
    const previous = document.activeElement;
    menu.showPopover();
    const viewport = visualViewport!;
    const position = () => {
      menu.style.maxHeight = `${viewport.height}px`;
      const { x, y } = menuPosition(at, menu.getBoundingClientRect(), viewport);
      menu.style.left = `${x}px`;
      menu.style.top = `${y}px`;
    };
    position();
    viewport.addEventListener("resize", position);
    viewport.addEventListener("scroll", position);
    (menu.querySelector<HTMLButtonElement>("button:enabled") ?? menu).focus({ preventScroll: true });
    const outside = (event: PointerEvent) => {
      if (!menu.contains(event.target as Node)) onClose();
    };
    const keydown = (event: KeyboardEvent) => {
      if (event.key === "Escape" || event.key === "Tab") {
        event.preventDefault();
        onClose();
      }
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", keydown);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", keydown);
      viewport.removeEventListener("resize", position);
      viewport.removeEventListener("scroll", position);
      menu.hidePopover();
      if (previous instanceof HTMLElement) previous.focus({ preventScroll: true });
    };
  }, [at, onClose]);
  const renderItem = ({ id, label, onSelect, checked, detail, chevron }: MenuItem) => (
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
      <span>{label}</span>
      {detail && <span className={styles.detail}>{detail}</span>}
      {checked && <Check aria-hidden />}
      {chevron && <ChevronRight aria-hidden />}
    </button>
  );
  return (
    <div
      ref={ref}
      popover="manual"
      role="menu"
      aria-label={label}
      tabIndex={-1}
      className={styles.menu}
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
    </div>
  );
}
