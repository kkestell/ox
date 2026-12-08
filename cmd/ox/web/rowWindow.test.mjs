// Mirrors OxKit's WindowTests.
import assert from "node:assert/strict";
import { test } from "node:test";
import { extend, fit, hold, laidOut, newWindow, release, startOf, step } from "./src/rowWindow.ts";

function windowDriver(minimum) {
  let state = newWindow(minimum);
  return {
    start: (count) => startOf(state, count),
    get extending() {
      return state.extending;
    },
    fit: (...args) => {
      state = fit(state, ...args);
    },
    hold: (count) => {
      state = hold(state, count);
    },
    release: (count) => {
      state = release(state, count);
    },
    ended: (place, count) => {
      state = extend(state, place, count);
    },
    laidOut: (old, next) => {
      const result = laidOut(state, old, next);
      state = result.window;
      return result.top;
    },
  };
}

// upper and lower are where scrolls end: in the upper and the lower half of
// the content. grown is upper once the view lays out the rows an extension
// adds above it, in a frame whose offset has moved too.
const upper = { gap: 3000, top: 1000, height: 4700 };
const lower = { gap: 700, top: 3300, height: 4700 };
const grown = { gap: 7800, top: 1200, height: 9700 };

test("following lays out the newest rows", () => {
  const window = windowDriver();
  assert.equal(window.start(0), 0);
  assert.equal(window.start(step), 0);
  assert.equal(window.start(step + 50), 50);
});

test("a small window expands until it has room to scroll", () => {
  const window = windowDriver(12);
  assert.equal(window.start(100), 88);
  window.fit(400, 600, 100);
  assert.equal(window.start(100), 76);
  window.fit(1000, 600, 100);
  assert.equal(window.start(100), 76);
  window.hold(100);
  window.fit(400, 600, 100);
  assert.equal(window.start(100), 76);
  window.ended(upper, 100);
  assert.equal(window.start(100), 0);
  window.release(100);
  assert.equal(window.start(100), 76);
});

test("an underfilled window keeps its first row until it has room to scroll", () => {
  for (const minimum of [12, step]) {
    const window = windowDriver(minimum);
    window.fit(400, 600, minimum - 1);
    assert.equal(window.start(minimum), 0);
    // An equal-height replacement would not report new geometry.
    assert.equal(window.start(minimum + 1), 0);
    // Even a batch that crosses the former capacity keeps the row.
    const count = minimum + 1000;
    assert.equal(window.start(count), 0);
    window.fit(1000, 600, count);
    assert.equal(window.start(count + 1), 1);
  }
});

test("an enlarged underfilled window keeps earlier rows as more arrive", () => {
  const window = windowDriver(12);
  window.fit(400, 600, 100);
  assert.equal(window.start(100), 76);
  assert.equal(window.start(101), 76);
  window.fit(800, 600, 101);
  assert.equal(window.start(101), 64);
  window.fit(1100, 600, 101);
  assert.equal(window.start(102), 65);
});

test("releasing an underfilled window keeps its capacity, not its held history", () => {
  const window = windowDriver(12);
  window.fit(400, 600, 1000);
  assert.equal(window.start(1000), 976);
  window.hold(1000);
  window.ended(upper, 1000);
  assert.equal(window.start(1500), 776);
  window.fit(10000, 600, 1500);
  window.release(1500);
  assert.equal(window.start(1500), 1476);
  assert.equal(window.extending, false);
  assert.equal(window.start(1501), 1476);
  window.fit(1000, 600, 1501);
  assert.equal(window.start(1502), 1477);
});

test("following, the window moves with new rows", () => {
  const window = windowDriver();
  assert.equal(window.start(1000), 1000 - step);
  assert.equal(window.start(1001), 1001 - step);
});

test("away, the first row holds as rows arrive", () => {
  const window = windowDriver();
  window.hold(1000);
  assert.equal(window.start(1000), 800);
  assert.equal(window.start(1500), 800);
});

test("holding again keeps the first row", () => {
  const window = windowDriver();
  window.hold(1000);
  window.hold(1500);
  assert.equal(window.start(1500), 800);
});

test("extending adds earlier rows", () => {
  const window = windowDriver();
  window.hold(1000);
  window.ended(upper, 1000);
  assert.equal(window.start(1000), 600);
  assert.equal(window.extending, true);
});

// A scroll can end before the view has recorded leaving its bottom.
test("extending holds a window that followed", () => {
  const window = windowDriver();
  window.ended(upper, 1000);
  assert.equal(window.start(1000), 600);
  assert.equal(window.start(1500), 600);
});

test("the window extends once until its rows are laid out", () => {
  const window = windowDriver();
  window.hold(1000);
  window.ended(upper, 1000);
  window.ended(upper, 1000);
  assert.equal(window.start(1000), 600);
  window.laidOut(upper, grown);
  assert.equal(window.extending, false);
  window.ended(upper, 1000);
  assert.equal(window.start(1000), 400);
});

test("the window stops at the first row", () => {
  const window = windowDriver();
  window.hold(250);
  window.ended(upper, 250);
  assert.equal(window.start(250), 0);
  window.laidOut(upper, grown);
  window.ended(upper, 250);
  assert.equal(window.start(250), 0);
  assert.equal(window.extending, false);
});

test("a transcript that fits the window never extends", () => {
  const window = windowDriver();
  window.ended(upper, 80);
  assert.equal(window.start(80), 0);
  assert.equal(window.extending, false);
});

test("following again returns to the newest rows", () => {
  const window = windowDriver();
  window.hold(1000);
  window.ended(upper, 1000);
  window.release(1200);
  assert.equal(window.start(1200), 1000);
  assert.equal(window.extending, false);
});

test("the start stays within the rows", () => {
  const window = windowDriver();
  window.hold(1000);
  assert.equal(window.start(300), 100);
  assert.equal(window.start(100), 0);
});

test("a scroll ending in the lower half loads nothing", () => {
  const window = windowDriver();
  window.hold(1000);
  window.ended(lower, 1000);
  assert.equal(window.start(1000), 800);
  assert.equal(window.extending, false);
});

test("laying out earlier rows keeps the rows in view in place", () => {
  const window = windowDriver();
  window.hold(1000);
  window.ended(upper, 1000);
  assert.equal(window.laidOut(upper, grown), 6200);
  assert.equal(window.extending, false);
});

test("growth after the earlier rows are laid out moves nothing", () => {
  const window = windowDriver();
  window.hold(1000);
  window.ended(upper, 1000);
  window.laidOut(upper, grown);
  const more = { gap: 8200, top: 6200, height: 9900 };
  assert.equal(window.laidOut(grown, more), undefined);
});

test("a layout with the same height waits for the earlier rows", () => {
  const window = windowDriver();
  window.hold(1000);
  window.ended(upper, 1000);
  const moved = { gap: 3100, top: 900, height: 4700 };
  assert.equal(window.laidOut(upper, moved), undefined);
  assert.equal(window.extending, true);
});

test("a height change while not extending moves nothing", () => {
  const window = windowDriver();
  assert.equal(window.laidOut(upper, grown), undefined);
  assert.equal(window.extending, false);
});
