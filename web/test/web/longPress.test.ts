import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { watchLongPress } from "../../src/web/longPress";

beforeEach(() => void jest.useFakeTimers());
afterEach(() => void jest.useRealTimers());

/** A touch at 100, 100 on an element, and whether it has been held. */
function touch() {
  const element = new EventTarget();
  const onHold = jest.fn();
  const onRelease = jest.fn();
  watchLongPress({ clientX: 100, clientY: 100 }, element, onHold, onRelease);
  return {
    onHold,
    onRelease,
    send: (type: string, clientX = 100) => {
      const event = Object.assign(new Event(type, { cancelable: true }), {
        clientX,
        clientY: 100,
      });
      element.dispatchEvent(event);
      return event;
    },
  };
}

test("a touch that rests is held, and its release clicks nothing", () => {
  const { onHold, onRelease, send } = touch();
  send("pointermove", 104);
  jest.advanceTimersByTime(1000);
  expect(onHold).toHaveBeenCalledTimes(1);
  expect(onRelease).not.toHaveBeenCalled();
  expect(send("touchend").defaultPrevented).toBe(true);
  expect(onRelease).toHaveBeenCalledTimes(1);
  // The next touch is its own.
  expect(send("touchend").defaultPrevented).toBe(false);
});

test("a tap still clicks", () => {
  const { onHold, onRelease, send } = touch();
  expect(send("touchend").defaultPrevented).toBe(false);
  jest.advanceTimersByTime(1000);
  expect(onHold).not.toHaveBeenCalled();
  expect(onRelease).not.toHaveBeenCalled();
});

test.each([
  ["moves", "pointermove", 120],
  ["scrolls", "pointercancel", 100],
  ["is cancelled", "touchcancel", 100],
])("a touch that %s is not held", (_, type, clientX) => {
  const { onHold, send } = touch();
  send(type, clientX);
  jest.advanceTimersByTime(1000);
  expect(onHold).not.toHaveBeenCalled();
});
