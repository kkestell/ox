import { describe, expect, test } from "bun:test";
import {
  type Cause,
  type Sample,
  transcriptFollow,
} from "../../src/web/follow";

/** A transcript box 200 tall over 1000 of content, at the end. */
function view() {
  const follow = transcriptFollow();
  let box: Sample = { width: 320, height: 200, minTop: -800, top: 0 };
  const write = (top: number) => {
    box.top = top;
    follow.recordWrite(top);
  };
  const step = (
    change: Partial<Sample> = {},
    growthBelow = 0,
    cause: Cause = "measure",
  ) => {
    box = { ...box, ...change };
    const action = follow.measure(box, cause, growthBelow);
    if (action.write !== undefined) write(action.write);
    return { write: action.write, show: action.show };
  };
  return { step, write };
}

const still = { write: undefined, show: false };
const away = { write: undefined, show: true };
const stay = (write: number) => ({ write, show: true });
const pin = { write: 0, show: false };

test("near the start is within three boxes of it, once the box is where it belongs", () => {
  const follow = transcriptFollow();
  const near = (minTop: number, top: number) =>
    follow.measure({ width: 320, height: 200, minTop, top }, "measure", 0)
      .nearStart;
  expect(near(-600, 0)).toBe(true);
  expect(near(-601, 0)).toBe(false);
  expect(near(-1000, -399)).toBe(false);
  expect(near(-1000, -400)).toBe(true);
});

describe("following", () => {
  test("opens and streams at the end, including when short content first overflows", () => {
    const { step } = view();
    expect(step({ minTop: 0 })).toEqual(still);
    expect(step({ minTop: -800 }, 800)).toEqual(still);
    expect(step({ minTop: -810 }, 10)).toEqual(still);
  });

  test("older rows mounted above write nothing, before, during, or after the reader moves", () => {
    const { step } = view();
    expect(step()).toEqual(still);
    expect(step({ minTop: -900 })).toEqual(still);
    expect(step({ minTop: -1000, top: -700 })).toEqual(away);
    expect(step({ minTop: -1100 })).toEqual(away);
    expect(step({ top: -710 })).toEqual(away);
    expect(step({ minTop: -1220 }, 20)).toEqual(stay(-730));
    expect(step({ top: -750 })).toEqual(away);
    // A scroll and a streamed chunk may arrive in the same sample.
    expect(step({ minTop: -1260, top: 0 }, 40)).toEqual(still);
    expect(step({ minTop: -1300, top: -40 }, 40)).toEqual(away);
  });

  test.each([8, 9])(
    "a reader %ipx from the end is at it only within 8, and the next move counts before a write's echo",
    (gap) => {
      const { step, write } = view();
      step();
      expect(step({ top: -gap })).toEqual(gap === 8 ? still : away);
      expect(step({ minTop: -830 }, 30)).toEqual(gap === 8 ? pin : stay(-39));
      write(-21); // The position the browser accepted, not the one asked for.
      expect(step()).toEqual(gap === 8 ? still : away);
      expect(step({ top: -30 })).toEqual(away);
      expect(step({}, 0, "jump")).toEqual(pin);
      expect(step()).toEqual(still);
      expect(step({ top: -40 })).toEqual(away);
      expect(step({ top: 0 })).toEqual(still);
    },
  );

  test("a disclosure holds its place, even with rows mounted above; shrinking to the end follows again", () => {
    const { step } = view();
    step();
    expect(step({ minTop: -1200 }, 200, "disclosure")).toEqual(stay(-200));
    expect(step()).toEqual(away);
    expect(step({ minTop: -1210 }, 10)).toEqual(stay(-210));
    expect(step({ minTop: -1010 }, -200, "disclosure")).toEqual(stay(-10));
    expect(step({ minTop: -1008 }, -2)).toEqual(pin);
    expect(step({ minTop: -1012 }, 4, "disclosure")).toEqual({
      write: -4,
      show: false,
    });
    expect(step({ minTop: -1112 })).toEqual(still);
    expect(step({ minTop: -1122 }, 10)).toEqual(pin);
  });

  test("a hold the browser rounds makes up the fraction on the next, so the reader does not creep", () => {
    const { step, write } = view();
    step();
    expect(step({ top: -100 })).toEqual(away);
    // Each streamed line grows the content by 24.5 under the reader.
    expect(step({ minTop: -824.5 }, 24.5)).toEqual(stay(-124.5));
    write(-124); // The browser keeps whole pixels.
    expect(step({ minTop: -849 }, 24.5)).toEqual(stay(-149));
    expect(step({ minTop: -873.5 }, 24.5)).toEqual(stay(-173.5));
    write(-174); // Rounded the other way, it is made up the other way.
    expect(step({ minTop: -898 }, 24.5)).toEqual(stay(-198));
    // A sample with nothing new owes nothing more.
    expect(step()).toEqual(away);
  });

  test("content that shrinks under the reader is accounted for once", () => {
    const { step } = view();
    step();
    expect(step({ top: -750 })).toEqual(away);
    expect(step({ minTop: -650, top: -650 }, -150)).toEqual(stay(-600));
    expect(step({ minTop: 0, top: 0 }, -650)).toEqual(still);
  });

  test("a reader taken to a part stays there as content comes, even at the end", () => {
    const { step } = view();
    step();
    expect(step({ top: -100 }, 0, "seek")).toEqual(away);
    expect(step({ minTop: -820 }, 20)).toEqual(stay(-120));
    expect(step({}, 0, "jump")).toEqual(pin);
    expect(step({}, 0, "seek")).toEqual(away);
    expect(step({ minTop: -840 }, 20)).toEqual(stay(-20));
  });

  test("a resize or reveal keeps the reader's place and whether it is away, even at the end", () => {
    const { step } = view();
    step();
    expect(step({ top: -100 })).toEqual(away);
    expect(step({ width: 500, minTop: -850 }, 50)).toEqual(stay(-150));
    expect(step({ height: 400, minTop: -650 })).toEqual(stay(0));
    expect(step()).toEqual(away);
    expect(step({ minTop: -750 })).toEqual(away);
    expect(step({ minTop: -850 }, 100, "reveal")).toEqual(stay(-100));
    expect(step({}, 0, "jump")).toEqual(pin);
    expect(step({ height: 200, minTop: -1050 })).toEqual(still);
  });
});
