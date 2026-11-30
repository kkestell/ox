import { createEffect, createSignal, untrack } from "solid-js";
import { Disconnected } from "./connection";
import { useOx } from "./ox";

// Polled is a repeated request's latest answer: its value or its error.
export type Polled<T> = { kind: "value"; value: T } | { kind: "error"; message: string };

// createPoll runs request now and then every `every` ticks of the page's clock
// while the page is connected, and returns its latest answer, undefined until
// the first.
// Only an answer replaces it; a lost connection (Disconnected) keeps the last
// one, since the page reports the lost connection. One request is in flight at
// a time, so answers apply in the order sent.
export function createPoll<T>(request: () => Promise<T>, every = 1) {
  const ox = useOx();
  const [polled, setPolled] = createSignal<Polled<T>>();
  let inFlight = false;
  // ticks counts the clock's ticks since the last request.
  let ticks = every;
  createEffect(ox.clock, () => {
    if (ticks < every) ticks++;
    if (ticks < every || inFlight || !untrack(ox.ready)) return;
    ticks = 0;
    inFlight = true;
    request()
      .then(
        (value) => setPolled({ kind: "value", value }),
        (e: Error) => {
          if (!(e instanceof Disconnected)) setPolled({ kind: "error", message: e.message });
        },
      )
      .finally(() => {
        inFlight = false;
      });
  });
  return polled;
}
