import { type MouseEvent, type PointerEvent, useCallback, useEffect, useRef } from "react";

export type Point = { x: number; y: number };
type Size = { width: number; height: number };

export function menuPosition(
  at: Point,
  size: Size,
  viewport: Size & { offsetLeft?: number; offsetTop?: number },
): Point {
  const place = (p: number, length: number, limit: number, offset: number) => {
    const local = p - offset;
    return offset + Math.max(0, Math.min(limit - length, local + length <= limit ? local : local - length));
  };
  return {
    x: place(at.x, size.width, viewport.width, viewport.offsetLeft ?? 0),
    y: place(at.y, size.height, viewport.height, viewport.offsetTop ?? 0),
  };
}

export function useMenuTrigger(onMenu?: (at: Point) => void) {
  const touch = useRef<{ at: Point; timer: number } | undefined>(undefined);
  const swallowClick = useRef(false);
  const cancel = useCallback(() => {
    clearTimeout(touch.current?.timer);
    touch.current = undefined;
  }, []);
  useEffect(() => cancel, [cancel]);
  if (!onMenu) return {};
  return {
    onContextMenu(event: MouseEvent) {
      event.preventDefault();
      if (touch.current) swallowClick.current = true;
      cancel();
      onMenu({ x: event.clientX, y: event.clientY });
    },
    onPointerDown(event: PointerEvent) {
      cancel();
      swallowClick.current = false;
      if (event.pointerType !== "touch" || !event.isPrimary) return;
      const at = { x: event.clientX, y: event.clientY };
      touch.current = {
        at,
        timer: window.setTimeout(() => {
          swallowClick.current = true;
          onMenu(at);
        }, 500),
      };
    },
    onPointerMove(event: PointerEvent) {
      const at = touch.current?.at;
      if (at && Math.hypot(at.x - event.clientX, at.y - event.clientY) > 10) cancel();
    },
    onPointerUp: cancel,
    onPointerCancel: cancel,
    onClickCapture(event: MouseEvent) {
      if (!swallowClick.current) return;
      swallowClick.current = false;
      event.preventDefault();
      event.stopPropagation();
    },
  };
}
