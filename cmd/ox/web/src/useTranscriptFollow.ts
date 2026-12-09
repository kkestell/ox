import { useLayoutEffect, useRef, useState } from "react";
import { type Cause, transcriptFollow } from "./follow.ts";
import type { RowKey } from "./transcript.ts";

export function useTranscriptFollow(open: ReadonlySet<RowKey>) {
  const viewport = useRef<HTMLElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const apply = useRef<(cause: Cause) => void>(undefined);
  const [show, setShow] = useState(false);
  useLayoutEffect(() => {
    const el = viewport.current!;
    const follow = transcriptFollow();
    let hidden = false;
    let shown = false;
    const writeTop = (top: number) => {
      el.scrollTop = top;
      follow.recordWrite(el.scrollTop);
    };
    const measure = (cause: Cause) => {
      const height = el.clientHeight;
      if (!height) {
        hidden = true;
        return;
      }
      const { write, show } = follow.measure(
        { height, width: el.clientWidth, content: el.scrollHeight, top: el.scrollTop },
        hidden ? "reveal" : cause,
      );
      hidden = false;
      if (write !== undefined) writeTop(write);
      if (show !== shown) {
        shown = show;
        setShow(show);
      }
    };
    apply.current = measure;
    const sample = () => measure("measure");
    sample();
    el.addEventListener("scroll", sample);
    const observer = new ResizeObserver(sample);
    observer.observe(el);
    observer.observe(content.current!);
    return () => {
      observer.disconnect();
      el.removeEventListener("scroll", sample);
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
