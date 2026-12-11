import { type KeyboardEventHandler, type ReactNode, useLayoutEffect, useRef } from "react";
import { classNames } from "./classNames.ts";
import { menuPosition, type Point } from "./menu.ts";
import styles from "./Popover.module.css";

export type ElementAnchor = { element: HTMLElement; align: "start" | "end" };

function followPoint(popover: HTMLElement, point: Point) {
  const viewport = visualViewport!;
  // Safari scrolls client coordinates with the keyboard; the popover's fixed
  // origin converts the press into visual viewport coordinates.
  const position = () => {
    popover.style.maxHeight = `${viewport.height}px`;
    popover.style.left = "0px";
    popover.style.top = "0px";
    const origin = popover.getBoundingClientRect();
    const { x, y } = menuPosition({ x: point.x - origin.x, y: point.y - origin.y }, origin, viewport);
    popover.style.left = `${x}px`;
    popover.style.top = `${y}px`;
  };
  position();
  const resize = new ResizeObserver(position);
  resize.observe(popover);
  viewport.addEventListener("resize", position);
  viewport.addEventListener("scroll", position);
  return () => {
    resize.disconnect();
    viewport.removeEventListener("resize", position);
    viewport.removeEventListener("scroll", position);
    popover.style.removeProperty("max-height");
    popover.style.removeProperty("left");
    popover.style.removeProperty("top");
  };
}

// Popover floats its content at a point, or at an element's top edge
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
  at: Point | ElementAnchor;
  initialFocus?: string;
  className?: string;
  onClose: () => void;
  onKeyDown?: KeyboardEventHandler<HTMLDivElement>;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const focus = useRef(initialFocus);
  const anchor = "element" in at ? at.element : at;
  useLayoutEffect(() => {
    const popover = ref.current!;
    const previous = document.activeElement;
    popover.showPopover(anchor instanceof HTMLElement ? { source: anchor } : undefined);
    const stop = anchor instanceof HTMLElement ? undefined : followPoint(popover, anchor);
    const first = focus.current ? popover.querySelector<HTMLElement>(focus.current) : null;
    (first ?? popover).focus({ preventScroll: true });
    const onAnchor = (event: Event) => anchor instanceof HTMLElement && anchor.contains(event.target as Node);
    const outside = (event: PointerEvent) => {
      // Keep focus inside until the anchor's click dismisses the open popover.
      if (onAnchor(event)) event.preventDefault();
      else if (!popover.contains(event.target as Node)) onClose();
    };
    const toggle = (event: MouseEvent) => {
      if (!onAnchor(event)) return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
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
    document.addEventListener("click", toggle, true);
    document.addEventListener("keydown", keydown);
    popover.addEventListener("focusout", focusout);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("click", toggle, true);
      document.removeEventListener("keydown", keydown);
      popover.removeEventListener("focusout", focusout);
      stop?.();
      popover.hidePopover();
      if (restore && previous instanceof HTMLElement) previous.focus({ preventScroll: true });
    };
  }, [anchor, onClose]);
  return (
    // biome-ignore lint/a11y: the role, menu or dialog, takes a label and key handling.
    <div
      ref={ref}
      popover="manual"
      data-anchor={"align" in at ? at.align : undefined}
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
