// hiddenDelay is how long a hidden page, which gets no animation frames,
// waits to run.
const hiddenDelay = 50;

export type Scheduler = ReturnType<typeof createScheduler>;

// createScheduler runs run at most once per schedule: on the next animation
// frame while the page is visible, and after hiddenDelay while it is hidden. A
// run scheduled for a frame when the page hides moves to the timer, since the
// frame would never come.
export function createScheduler(run: () => void) {
  let pending: { kind: "frame"; id: number } | { kind: "timer"; id: ReturnType<typeof setTimeout> } | undefined;
  const fire = () => {
    pending = undefined;
    run();
  };
  const cancel = () => {
    if (pending?.kind === "frame") cancelAnimationFrame(pending.id);
    else if (pending) clearTimeout(pending.id);
    pending = undefined;
  };
  const schedule = () => {
    if (pending) return;
    pending =
      document.visibilityState === "visible"
        ? { kind: "frame", id: requestAnimationFrame(fire) }
        : { kind: "timer", id: setTimeout(fire, hiddenDelay) };
  };
  return {
    schedule,
    // visibilityChanged moves a run scheduled for a frame or a timer to the
    // page's new visibility.
    visibilityChanged() {
      if (!pending) return;
      cancel();
      schedule();
    },
    cancel,
  };
}
