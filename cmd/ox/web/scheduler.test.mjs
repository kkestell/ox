import assert from "node:assert/strict";
import { test } from "node:test";
import { createScheduler } from "./src/scheduler.ts";

// page stands in for the browser's visibility and animation frames: frames
// run only when the test calls frame().
function page(visibilityState) {
  const frames = new Map();
  let next = 0;
  globalThis.document = { visibilityState };
  globalThis.requestAnimationFrame = (callback) => {
    frames.set(++next, callback);
    return next;
  };
  globalThis.cancelAnimationFrame = (id) => frames.delete(id);
  return {
    hide: () => {
      globalThis.document.visibilityState = "hidden";
    },
    frame: () => {
      const callbacks = [...frames.values()];
      frames.clear();
      for (const callback of callbacks) callback();
    },
  };
}

test("a visible page runs once on the next frame, however often it is scheduled", () => {
  const { frame } = page("visible");
  let runs = 0;
  const scheduler = createScheduler(() => runs++);
  scheduler.schedule();
  scheduler.schedule();
  assert.equal(runs, 0);
  frame();
  assert.equal(runs, 1);
});

test("a page that hides before its frame runs on the timer instead", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { hide, frame } = page("visible");
  let runs = 0;
  const scheduler = createScheduler(() => runs++);
  scheduler.schedule();
  hide();
  scheduler.visibilityChanged();
  t.mock.timers.tick(50);
  assert.equal(runs, 1);
  frame();
  scheduler.schedule();
  t.mock.timers.tick(50);
  assert.equal(runs, 2);
});

test("a cancelled run does not run, and the next schedule does", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { frame } = page("visible");
  let runs = 0;
  const scheduler = createScheduler(() => runs++);
  scheduler.schedule();
  scheduler.cancel();
  frame();
  assert.equal(runs, 0);
  scheduler.schedule();
  frame();
  assert.equal(runs, 1);
});
