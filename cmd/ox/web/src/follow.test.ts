import { describe, expect, it } from "vitest";
import { type Cause, type Sample, transcriptFollow } from "./follow.ts";

function view() {
  const follow = transcriptFollow();
  let box: Sample = { width: 320, height: 200, minTop: -800, top: 0 };
  const write = (top: number) => {
    box.top = top;
    follow.recordWrite(top);
  };
  const step = (change: Partial<Sample> = {}, growthBelow = 0, cause: Cause = "measure") => {
    box = { ...box, ...change };
    const action = follow.measure(box, cause, growthBelow);
    if (action.write !== undefined) write(action.write);
    return action;
  };
  return { step, write };
}
const still = { write: undefined, show: false };
const away = { write: undefined, show: true };
const stay = (write: number) => ({ write, show: true });
const pin = { write: 0, show: false };

describe("transcript following", () => {
  it("opens and streams at zero, including when short content first overflows", () => {
    const { step } = view();
    expect(step({ minTop: 0 })).toEqual(still);
    expect(step({ minTop: -800 }, 800)).toEqual(still);
    expect(step({ minTop: -810 }, 10)).toEqual(still);
  });

  it("does not write for prepends before, during or after reader motion", () => {
    const { step } = view();
    expect(step()).toEqual(still);
    expect(step({ minTop: -900 })).toEqual(still);
    expect(step({ minTop: -1000, top: -700 })).toEqual(away);
    expect(step({ minTop: -1100 })).toEqual(away);
    expect(step({ top: -710 })).toEqual(away);
    expect(step({ minTop: -1220 }, 20)).toEqual(stay(-730));
    expect(step({ top: -750 })).toEqual(away);
    // A scroll and a streamed update may be observed in the same sample.
    expect(step({ minTop: -1260, top: 0 }, 40)).toEqual(still);
    expect(step({ minTop: -1300, top: -40 }, 40)).toEqual(away);
  });

  it.each([8, 9])("honors the reader's %ipx gap and accepts the next move before a write echo", (gap) => {
    const { step, write } = view();
    step();
    expect(step({ top: -gap })).toEqual(gap === 8 ? still : away);
    expect(step({ minTop: -830 }, 30)).toEqual(gap === 8 ? pin : stay(-39));
    write(-21); // Use the offset the browser accepted, not the requested one.
    expect(step()).toEqual(gap === 8 ? still : away);
    expect(step({ top: -30 })).toEqual(away);
    expect(step({}, 0, "jump")).toEqual(pin);
    expect(step()).toEqual(still);
    expect(step({ top: -40 })).toEqual(away);
    expect(step({ top: 0 })).toEqual(still);
  });

  it("keeps a disclosure in place, even with a prepend; shrink into the band resumes following", () => {
    const { step } = view();
    step();
    expect(step({ minTop: -1200 }, 200, "disclosure")).toEqual(stay(-200));
    expect(step()).toEqual(away);
    expect(step({ minTop: -1210 }, 10)).toEqual(stay(-210));
    expect(step({ minTop: -1010 }, -200, "disclosure")).toEqual(stay(-10));
    expect(step({ minTop: -1008 }, -2)).toEqual(pin);
    expect(step({ minTop: -1012 }, 4, "disclosure")).toEqual({ write: -4, show: false });
    expect(step({ minTop: -1112 })).toEqual(still);
    expect(step({ minTop: -1122 }, 10)).toEqual(pin);
  });

  it("accounts for forced clamping once when the end shrinks", () => {
    const { step } = view();
    step();
    expect(step({ top: -750 })).toEqual(away);
    expect(step({ minTop: -650, top: -650 }, -150)).toEqual(stay(-600));
    expect(step({ minTop: 0, top: 0 }, -650)).toEqual(still);
  });

  it("preserves the passage and the away flag through resize and reveal, even at the bottom", () => {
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
