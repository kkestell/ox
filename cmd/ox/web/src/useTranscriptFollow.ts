import { useLayoutEffect, useRef, useState } from "react";
import { type Cause, transcriptFollow } from "./follow.ts";
import type { RowKey } from "./transcript.ts";

const scrollKeys = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "]);

export function useTranscriptFollow(open: ReadonlySet<RowKey>) {
  const viewport = useRef<HTMLElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const apply = useRef<(cause: Cause) => void>(undefined);
  const [show, setShow] = useState(false);
  useLayoutEffect(() => {
    const el = viewport.current!;
    const decide = transcriptFollow();
    let hidden = false;
    let shown = false;
    const measure = (cause: Cause) => {
      const height = el.clientHeight;
      if (!height) {
        hidden = true;
        return;
      }
      const { write, show } = decide(
        { height, width: el.clientWidth, content: el.scrollHeight, top: el.scrollTop },
        hidden ? "reveal" : cause,
      );
      hidden = false;
      if (write !== undefined) el.scrollTop = write;
      if (show !== shown) {
        shown = show;
        setShow(show);
      }
    };
    apply.current = measure;
    measure("layout");

    // Wheel and key events precede the browser's scroll step. An input at the
    // limit may not move anything: expire its unused intent after that step.
    let frame = 0;
    const intent = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => {
          frame = 0;
        });
      });
    };
    const listeners = new AbortController();
    const options = { passive: true, signal: listeners.signal };
    el.addEventListener(
      "wheel",
      (e) => {
        if (!e.defaultPrevented && !e.ctrlKey && Math.abs(e.deltaY) > Math.abs(e.deltaX)) intent();
      },
      options,
    );
    el.addEventListener(
      "keydown",
      (e) => {
        if (e.target === el && !e.defaultPrevented && !e.metaKey && !e.ctrlKey && !e.altKey && scrollKeys.has(e.key))
          intent();
      },
      options,
    );
    let touch: Touch | undefined;
    el.addEventListener(
      "touchstart",
      (e) => {
        touch = e.touches[0];
      },
      options,
    );
    el.addEventListener(
      "touchmove",
      (e) => {
        const next = e.touches[0];
        if (
          touch &&
          next &&
          e.touches.length === 1 &&
          Math.abs(next.clientY - touch.clientY) > Math.abs(next.clientX - touch.clientX)
        )
          intent();
        touch = next;
      },
      options,
    );
    let scrollbar = false;
    el.addEventListener(
      "pointerdown",
      (e) => {
        scrollbar =
          e.pointerType === "mouse" && e.target === el && e.clientX >= el.getBoundingClientRect().left + el.clientWidth;
      },
      options,
    );
    const release = () => {
      scrollbar = false;
    };
    el.addEventListener("pointerup", release, options);
    el.addEventListener("pointercancel", release, options);
    const measureMotion = (cause: "layout" | "scroll") => measure(frame || scrollbar ? "reader" : cause);
    el.addEventListener("scroll", () => measureMotion("scroll"), options);
    el.addEventListener("scrollend", () => measure("end"), options);
    const observer = new ResizeObserver(() => measureMotion("layout"));
    observer.observe(el);
    observer.observe(content.current!);
    return () => {
      observer.disconnect();
      listeners.abort();
      cancelAnimationFrame(frame);
      apply.current = undefined;
    };
  }, []);
  const committed = useRef(open);
  useLayoutEffect(() => {
    if (open !== committed.current) apply.current?.("disclosure");
    committed.current = open;
  }, [open]);
  return { viewport, content, show, jump: () => apply.current?.("jump") };
}
