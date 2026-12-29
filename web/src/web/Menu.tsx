import { Check, type LucideIcon } from "lucide-react";
import {
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type Ref,
  type RefObject,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import { classNames } from "./classNames";
import { menuPosition, type Point } from "./geometry";
import { keepFocus, keyboardOnScreen } from "./keyboard";
import { lacksLongPress, watchLongPress } from "./longPress";
import styles from "./Menu.module.css";
import popover from "./Popover.module.css";

type MenuItem =
  | {
      /** Unique in its menu: what the item acts on, such as a folder's path. */
      id: string;
      label: string;
      icon?: LucideIcon;
      badge?: number;
      /** Absent for an item that is shown but cannot be chosen. */
      onSelect?: (() => void) | undefined;
      /** Set for one of a set of choices: whether it is the current one. */
      checked?: boolean;
    }
  | { id: string; separator: true };

/** Opens a menu that has no button at a point, as a right-click does. */
export type MenuHandle = { openAt(point: Point): void };

/** Props that open `menu` at the pointer on right-click or a long press. */
export function menuTrigger(
  menu: RefObject<MenuHandle | null>,
  mode: "control" | "selectable" = "control",
) {
  // On selectable text, leave links and selections to the browser's menu.
  function native(event: MouseEvent) {
    if (mode !== "selectable") return false;
    if (event.target instanceof Element && event.target.closest("a"))
      return true;
    const selection = window.getSelection();
    return (
      selection &&
      !selection.isCollapsed &&
      selection.containsNode(event.currentTarget, true)
    );
  }
  // WebKit selects the word under a right-click before contextmenu. Only
  // keep that selection if the user had selected text before the press.
  let unselectedPress = false;
  return {
    "data-opens-menu": mode === "control" ? true : undefined,
    onContextMenu(event: MouseEvent) {
      if (native(event)) {
        if (!unselectedPress) return;
        window.getSelection()?.removeAllRanges();
      }
      unselectedPress = false;
      event.preventDefault();
      const point = { x: event.clientX, y: event.clientY };
      const open = () => menu.current?.openAt(point);
      if (event.buttons === 0) {
        open();
        return;
      }
      // Where the menu comes on the press, as on macOS, the release would
      // close it as a press outside. It opens once the release is handled.
      addEventListener("pointerup", () => setTimeout(open), {
        once: true,
        capture: true,
      });
    },
    onPointerDown(event: PointerEvent) {
      unselectedPress =
        mode === "selectable" &&
        (event.button === 2 || event.ctrlKey) &&
        !native(event);
      // A touch on selectable text can start word selection instead of
      // firing contextmenu, even in browsers that fire it on controls.
      if (event.pointerType !== "touch" || native(event)) return;
      if (mode === "control" && !lacksLongPress()) return;
      const point = { x: event.clientX, y: event.clientY };
      const open = () => menu.current?.openAt(point);
      // The release closes the menu as a press outside. Opened again before
      // the next frame, it never looks closed.
      watchLongPress(event, event.currentTarget, open, open);
    },
  };
}

/**
 * A menu in a native popover. The browser closes it on a press outside or
 * Escape, toggles it from a button whose `popoverTarget` is `id`, and returns
 * focus to where it was. Given `align`, it sits beside that button, lined up
 * with its start or end edge; without, `ref`'s `openAt` opens it at a point.
 *
 * It shows `items` as they were when it opened, as menus do: one is open
 * for moments, and an action that no longer applies is refused where it
 * lands.
 */
export function Menu({
  id,
  label,
  items,
  align,
  ref,
}: {
  id?: string;
  label: string;
  items: readonly MenuItem[];
  align?: "start" | "end";
  ref?: Ref<MenuHandle>;
}) {
  const element = useRef<HTMLDivElement>(null);
  /** The items as they were when it opened, while it is open. */
  const [frozen, setFrozen] = useState<readonly MenuItem[] | null>(null);
  useImperativeHandle(ref, () => ({
    openAt(at) {
      const menu = element.current;
      if (!menu) return;
      // Its items are rendered while it is closed, so it has its size now.
      menu.showPopover();
      const { x, y } = menuPosition(at, menu.getBoundingClientRect(), {
        width: innerWidth,
        height: innerHeight,
      });
      menu.style.left = `${x}px`;
      menu.style.top = `${y}px`;
    },
  }));
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Tab") {
      event.preventDefault();
      event.currentTarget.hidePopover();
      return;
    }
    const enabled = [
      ...event.currentTarget.querySelectorAll<HTMLButtonElement>(
        "button:enabled",
      ),
    ];
    const index = enabled.indexOf(document.activeElement as HTMLButtonElement);
    const next = {
      ArrowDown: enabled[(index + 1) % enabled.length],
      ArrowUp: enabled[(index + enabled.length - 1) % enabled.length],
      Home: enabled[0],
      End: enabled.at(-1),
    }[event.key];
    if (next) {
      event.preventDefault();
      next.focus();
    }
  };
  return (
    <div
      ref={element}
      id={id}
      popover="auto"
      role="menu"
      aria-label={label}
      tabIndex={-1}
      data-anchor={align}
      className={classNames(popover.popover, styles.menu)}
      onKeyDown={onKeyDown}
      onMouseDown={keepFocus}
      onBeforeToggle={(event) => {
        if (event.newState === "open") setFrozen(items);
      }}
      // Once shown, when its items can take focus, and once closed, when the
      // browser has returned focus from them.
      onToggle={(event) => {
        const menu = event.currentTarget;
        if (event.newState === "closed") {
          setFrozen(null);
          return;
        }
        const first =
          menu.querySelector<HTMLElement>("[aria-checked=true]") ??
          menu.querySelector<HTMLElement>("button:enabled") ??
          menu;
        if (!keyboardOnScreen()) first.focus({ preventScroll: true });
        // Scroll the menu, and not the page behind it, to show the item.
        const below = first.offsetTop + first.offsetHeight - menu.clientHeight;
        if (first !== menu && below > menu.scrollTop) menu.scrollTop = below;
      }}
    >
      {(frozen ?? items).map((item) => {
        if ("separator" in item) return <hr key={item.id} />;
        const { id, label, icon: Icon, onSelect, checked, badge } = item;
        return (
          <button
            key={id}
            type="button"
            role={checked === undefined ? "menuitem" : "menuitemradio"}
            aria-checked={checked}
            disabled={!onSelect}
            onClick={(event) => {
              event.currentTarget
                .closest<HTMLElement>("[popover]")
                ?.hidePopover();
              onSelect?.();
            }}
          >
            {Icon && <Icon aria-hidden />}
            <span className={styles.label}>{label}</span>
            {badge ? <span>{badge}</span> : null}
            {checked && <Check aria-hidden />}
          </button>
        );
      })}
    </div>
  );
}
