import { useLayoutEffect, useRef, useState } from "react";

export function useLineFit(text: string) {
  const column = useRef<HTMLDivElement>(null);
  const measure = useRef<HTMLSpanElement>(null);
  const [fits, setFits] = useState(true);
  useLayoutEffect(() => {
    const available = column.current;
    const natural = measure.current;
    if (!text || !available || !natural) return;
    const update = () => setFits(natural.getBoundingClientRect().width <= available.getBoundingClientRect().width);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(available);
    observer.observe(natural);
    return () => observer.disconnect();
  }, [text]);
  return { column, measure, fits };
}
