import { createMemo, createSignal, flush, onSettled } from "solid-js";
import { began, ended, type FollowState, holdsBottom, moved, opened, type Place, rests } from "./follow";
import { extend, fit, hold, laidOut, newWindow, release, startOf } from "./rowWindow";

// Reactive follow state; the scroll view registers its bottom action, which
// the composer also invokes on a send or answer.
export function createFollow() {
  const [state, setState] = createSignal<FollowState>("following");
  let returnToBottom = () => {};
  return {
    state,
    holdsBottom: createMemo(() => holdsBottom(state())),
    rests: createMemo(() => rests(state())),
    began: () => setState(began(state())),
    ended(gap: number) {
      const next = ended(gap);
      setState(next);
      return holdsBottom(next);
    },
    opened: () => setState(opened(state())),
    moved(old: Place, next: Place) {
      const result = moved(state(), old, next);
      setState(result.state);
      return result.bottom;
    },
    returned: () => setState("following"),
    attach(action: () => void) {
      returnToBottom = action;
    },
    toBottom() {
      returnToBottom();
    },
  };
}
export type Follow = ReturnType<typeof createFollow>;

export function createRowWindow(count: () => number, minimum: number) {
  const [state, setState] = createSignal(newWindow(minimum));
  const start = createMemo(() => startOf(state(), count()));
  return {
    start,
    fit: (height: number, viewport: number) => setState(fit(state(), height, viewport, count())),
    hold: () => setState(hold(state(), count())),
    release: () => setState(release(state(), count())),
    ended: (place: Place) => setState(extend(state(), place, count())),
    laidOut(old: Place, next: Place) {
      const result = laidOut(state(), old, next);
      setState(result.window);
      return result.top;
    },
  };
}

// The browser distinguishes a scroll intent (a wheel, key, touch or drag)
// from movement of this scroller. Only actual movement starts a gesture:
// a nested horizontal scroller or zoom can consume an intent without moving.
export function createTranscriptScroll(machine: Follow, windowing: ReturnType<typeof createRowWindow>) {
  let log!: HTMLDivElement;
  let content!: HTMLDivElement;
  // No place means a pin is due when the transcript next has a layout.
  let old: Place | undefined;
  let intent = false;
  let touching = false;
  let scrollbar = false;
  let scrollMoved = false;
  let intentFrame = 0;
  const place = (): Place => ({
    top: log.scrollTop,
    height: content.offsetHeight,
    gap: content.offsetHeight - log.clientHeight - log.scrollTop,
  });
  const sync = (held: boolean) => {
    flush();
    if (held !== machine.holdsBottom()) {
      if (machine.holdsBottom()) windowing.release();
      else windowing.hold();
      flush();
    }
  };
  const pin = () => {
    if (log.clientHeight > 0) {
      log.scrollTop = log.scrollHeight;
      old = place();
    } else old = undefined;
    return old;
  };
  const clearIntent = () => {
    cancelAnimationFrame(intentFrame);
    intent = false;
  };
  const intend = () => {
    intent = true;
    const held = machine.holdsBottom();
    machine.began();
    sync(held);
    cancelAnimationFrame(intentFrame);
    // Hold the window before the browser scrolls so a concurrent layout
    // cannot pin it back. An unconsumed input releases it again.
    intentFrame = requestAnimationFrame(() => {
      intentFrame = requestAnimationFrame(() => {
        intent = false;
        if (!scrollMoved && machine.state() === "scrolling") returnToBottom();
      });
    });
  };
  const returnToBottom = () => {
    const held = machine.holdsBottom();
    machine.returned();
    sync(held);
    clearIntent();
    scrollMoved = false;
    flush();
    pin();
  };
  machine.attach(returnToBottom);
  const moved = (scroll: boolean) => {
    // An open file hides the transcript, not its reading position. Keep
    // the last laid-out place while away, or pin on reveal while following.
    if (log.clientHeight === 0) {
      if (machine.holdsBottom()) old = undefined;
      return;
    }
    const previous = old ?? pin();
    if (!previous) return;
    const next = place();
    const held = machine.holdsBottom();
    const tracked = scroll && next.top !== previous.top && (intent || touching || scrollbar);
    const offsetChanged =
      next.top !== previous.top && Math.abs(next.top + next.gap - previous.top - previous.gap) < 0.5;
    if (tracked) {
      machine.began();
      flush();
    }
    const bottom = machine.moved(previous, next);
    const top = windowing.laidOut(previous, next);
    sync(held);
    // Layout can clamp scrollTop while following. That is not a user scroll.
    if (tracked || (offsetChanged && !machine.holdsBottom())) scrollMoved = true;
    else if (machine.holdsBottom()) scrollMoved = false;
    old = next;
    if (machine.holdsBottom()) windowing.fit(next.height, log.clientHeight);
    if (bottom) pin();
    else if (top !== undefined) {
      log.scrollTop = top;
      old = place();
    }
  };
  const finish = () => {
    if (log.clientHeight === 0 || machine.holdsBottom() || !scrollMoved) return;
    scrollMoved = false;
    clearIntent();
    // A single untracked displacement can be a browser clamp during an
    // intermediate layout (e.g. pending prompt replaced by a taken prompt).
    // A real jump to the top or a second upward movement already goes away.
    if (machine.state() === "displaced") {
      returnToBottom();
      return;
    }
    const held = machine.holdsBottom();
    const bottom = machine.ended(place().gap);
    sync(held);
    if (bottom) returnToBottom();
    else windowing.ended(place());
  };
  onSettled(() => {
    pin();
    const observer = new ResizeObserver(() => moved(false));
    observer.observe(log);
    observer.observe(content);
    log.addEventListener("scrollend", finish);
    const released = () => {
      scrollbar = false;
    };
    window.addEventListener("pointerup", released);
    return () => {
      clearIntent();
      window.removeEventListener("pointerup", released);
      observer.disconnect();
      log.removeEventListener("scrollend", finish);
      machine.attach(() => {});
    };
  });
  return {
    log(el: HTMLDivElement) {
      log = el;
    },
    content(el: HTMLDivElement) {
      content = el;
    },
    opened() {
      const held = machine.holdsBottom();
      machine.opened();
      sync(held);
    },
    onScroll: () => moved(true),
    onTouchStart: () => {
      touching = true;
    },
    onTouchEnd: () => {
      touching = false;
    },
    onPointerDown(event: PointerEvent) {
      scrollbar = event.target === log && event.clientX >= log.getBoundingClientRect().left + log.clientWidth;
    },
    onWheel(event: WheelEvent) {
      if (event.ctrlKey || !event.deltaY) return;
      if (event.deltaY < 0 && log.scrollTop <= 0) {
        // Already at the top: no scroll event will come. Earlier history
        // can still be reached if the view is away.
        if (machine.rests()) windowing.ended(place());
      } else intend();
    },
    onKeyDown(event: KeyboardEvent) {
      if (event.target !== log) return;
      if (["ArrowUp", "PageUp", "Home", "ArrowDown", "PageDown", "End", " "].includes(event.key)) intend();
    },
  };
}
