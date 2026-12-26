import { useEffect, useRef, useState } from "react";
import type { Answer } from "./model";
import { store } from "./store";

/**
 * What `ask` last answered, or null before it has. It asks again each time
 * `scan` changes, but for null, and keeps the last answer until the next. An
 * answer that a later one overtook is dropped, as is one the connection took
 * with it.
 */
export function useAnswer<T>(
  ask: () => Promise<Answer<T>>,
  scan: number | null,
) {
  const [answer, setAnswer] = useState<Answer<T> | null>(null);
  const latest = useRef(ask);
  latest.current = ask;
  const asked = useRef(0);
  const shown = useRef(0);
  useEffect(() => {
    if (scan === null) return;
    asked.current += 1;
    const turn = asked.current;
    void latest.current().then((next) => {
      if (turn < shown.current || store.state.link !== "open") return;
      shown.current = turn;
      setAnswer(next);
    });
  }, [scan]);
  return answer;
}
