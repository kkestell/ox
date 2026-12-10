import { type KeyboardEventHandler, type ReactNode, useLayoutEffect, useRef } from "react";
import { classNames } from "./classNames.ts";
import { menuPosition, type Point } from "./menu.ts";
import styles from "./Popover.module.css";

// Popover floats its content at a point, or at an element's top-left corner
// wherever the element moves, kept inside the visual viewport. It closes on
// Escape or a press outside it, returning focus to whatever held it before, and
// when focus moves outside it, leaving focus there. It first focuses the
// element initialFocus selects, or itself.
export function Popover({
  label,
  role,
  at,
  initialFocus,
  className,
  onClose,
  onKeyDown,
  children,
}: {
  label: string;
  role: "menu" | "dialog";
  at: Point | Element;
  initialFocus?: string;
  className?: string;
  onClose: () => void;
  onKeyDown?: KeyboardEventHandler<HTMLDivElement>;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const focus = useRef(initialFocus);
  useLayoutEffect(() => {
    const popover = ref.current!;
    const previous = document.activeElement;
    popover.showPopover();
    const viewport = visualViewport!;
    // The anchor is in client coordinates, which iOS Safari scrolls with the
    // page while the keyboard is up; fixed positions and the visual viewport's
    // offsets do not move. The popover's own origin relates the two.
    const position = () => {
      popover.style.maxHeight = `${viewport.height}px`;
      popover.style.left = "0px";
      popover.style.top = "0px";
      const origin = popover.getBoundingClientRect();
      const anchor = at instanceof Element ? at.getBoundingClientRect() : at;
      const { x, y } = menuPosition({ x: anchor.x - origin.x, y: anchor.y - origin.y }, origin, viewport);
      popover.style.left = `${x}px`;
      popover.style.top = `${y}px`;
    };
    position();
    const resize = new ResizeObserver(position);
    resize.observe(popover);
    // The anchor moves when the content beside it changes size.
    if (at instanceof Element && at.parentElement) resize.observe(at.parentElement);
    viewport.addEventListener("resize", position);
    viewport.addEventListener("scroll", position);
    const first = focus.current ? popover.querySelector<HTMLElement>(focus.current) : null;
    (first ?? popover).focus({ preventScroll: true });
    const outside = (event: PointerEvent) => {
      if (!popover.contains(event.target as Node)) onClose();
    };
    const keydown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      onClose();
    };
    let restore = true;
    const focusout = (event: FocusEvent) => {
      if (!(event.relatedTarget instanceof Node) || popover.contains(event.relatedTarget)) return;
      restore = false;
      onClose();
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", keydown);
    popover.addEventListener("focusout", focusout);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", keydown);
      popover.removeEventListener("focusout", focusout);
      viewport.removeEventListener("resize", position);
      viewport.removeEventListener("scroll", position);
      resize.disconnect();
      popover.hidePopover();
      if (restore && previous instanceof HTMLElement) previous.focus({ preventScroll: true });
    };
  }, [at, onClose]);
  return (
    // biome-ignore lint/a11y: the role, menu or dialog, takes a label and key handling.
    <div
      ref={ref}
      popover="manual"
      role={role}
      aria-label={label}
      tabIndex={-1}
      className={classNames(styles.popover, className)}
      onKeyDown={onKeyDown}
    >
      {children}
    </div>
  );
}
