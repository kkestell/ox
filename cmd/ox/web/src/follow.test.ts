import { describe, expect, it } from "vitest";
import { type Cause, type Sample, transcriptFollow } from "./follow.ts";

function view() {
  const decide = transcriptFollow();
  let box: Sample = { width: 320, height: 200, content: 1000, top: 0 };
  return (cause: Cause, change: Partial<Sample> = {}) => {
    box = { ...box, ...change };
    const action = decide(box, cause);
    if (action.write !== undefined) box.top = action.write;
    return action;
  };
}
const still = { write: undefined, show: false };
const away = { write: undefined, show: true };
const pin = (write: number) => ({ write, show: false });

describe("transcript following", () => {
  it("opens at the end and pins even small growth, not fitting content or scroll echoes", () => {
    const step = view();
    expect(step("layout", { content: 130 })).toEqual(still);
    expect(step("layout", { content: 1000 })).toEqual(pin(800));
    expect(step("scroll")).toEqual(still);
    expect(step("layout", { content: 1002 })).toEqual(pin(802));
    expect(step("layout", { height: 250 })).toEqual(still);
    expect(step("scroll", { top: 780 })).toEqual(still);
    expect(step("layout", { height: 150, top: 752 })).toEqual(pin(852));
  });

  it.each([8, 9])("yields through momentum and settles %i pixels from the end", (gap) => {
    const step = view();
    expect(step("layout")).toEqual(pin(800));
    // A real reader move may be delivered in the same sample as streamed growth.
    expect(step("reader", { top: 799, content: 1001 })).toEqual(still);
    expect(step("layout", { content: 1050 })).toEqual(away);
    expect(step("scroll", { top: 850 - gap })).toEqual(gap === 8 ? still : away);
    expect(step("end")).toEqual(gap === 8 ? still : away);
    expect(step("layout", { content: 1060 })).toEqual(gap === 8 ? pin(860) : away);
    expect(step("reader", { top: 870 })).toEqual(still);
    expect(step("end")).toEqual(still);
    expect(step("layout", { content: 1100 })).toEqual(pin(900));
  });

  it("waits for two distinct unwitnessed moves; layout and scrollend are not moves", () => {
    const step = view();
    step("layout");
    expect(step("scroll", { top: 790 })).toEqual(still);
    expect(step("layout", { content: 1020 })).toEqual(still);
    expect(step("scroll")).toEqual(still);
    expect(step("end")).toEqual(still);
    expect(step("scroll", { top: 789 })).toEqual(away);
    expect(step("jump")).toEqual(pin(820));
    expect(step("scroll")).toEqual(still);
    expect(step("layout", { content: 1030 })).toEqual(pin(830));
    expect(step("scroll", { top: 800 })).toEqual(still);
    expect(step("scroll", { top: 830 })).toEqual(still);
    expect(step("layout", { content: 1050 })).toEqual(pin(850));
    expect(step("scroll", { top: -10 })).toEqual(away);
    expect(step("scroll", { top: 0 })).toEqual(away);
  });

  it.each([{ height: 810 }, { width: 500, content: 390 }])("a resize to the end preserves away: %o", (resize) => {
    const step = view();
    step("layout");
    step("reader", { top: 200 });
    step("end");
    // Unused input intent must not turn browser clamping into reader motion.
    expect(step("reader", { ...resize, top: 190 })).toEqual(away);
    expect(step("end")).toEqual(away);
    expect(step("layout")).toEqual(away);
    expect(step("scroll")).toEqual(away);
    expect(step("jump")).toEqual(still);
  });

  it("a content change into range resumes; a disclosure commit never pins", () => {
    const step = view();
    step("layout");
    expect(step("disclosure", { content: 1004 })).toEqual(still);
    expect(step("layout")).toEqual(still);
    expect(step("layout", { content: 1005 })).toEqual(pin(805));
    expect(step("disclosure", { content: 1200 })).toEqual(away);
    expect(step("layout", { content: 1210 })).toEqual(away);
    expect(step("disclosure", { content: 1005 })).toEqual(still);
    expect(step("scroll", { top: 0 })).toEqual(away);
    expect(step("layout", { content: 200 })).toEqual(still);
    expect(step("layout", { content: 201 })).toEqual(pin(1));
  });
});
