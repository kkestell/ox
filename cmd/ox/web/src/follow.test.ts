import { describe, expect, it } from "vitest";
import { type Cause, type Sample, transcriptFollow } from "./follow.ts";

function view() {
  const follow = transcriptFollow();
  let box: Sample = { width: 320, height: 200, content: 1000, top: 0 };
  const write = (top: number) => {
    box.top = top;
    follow.recordWrite(top);
  };
  const step = (change: Partial<Sample> = {}, cause: Cause = "measure") => {
    box = { ...box, ...change };
    const action = follow.measure(box, cause);
    if (action.write !== undefined) write(action.write);
    return action;
  };
  return { step, write };
}
const still = { write: undefined, show: false };
const away = { write: undefined, show: true };
const pin = (write: number) => ({ write, show: false });

describe("transcript following", () => {
  it("pins growth but not fitting content, client write echoes or a move before the echo", () => {
    const { step, write } = view();
    expect(step({ content: 130 })).toEqual(still);
    expect(step({ content: 1000 })).toEqual(pin(800));
    expect(step()).toEqual(still);
    expect(step({ content: 1002 })).toEqual(pin(802));
    write(600);
    expect(step()).toEqual(still);
    expect(step({ content: 1003 })).toEqual(pin(803));
    expect(step({ top: 600 })).toEqual(away);
  });

  it.each([8, 9])("yields to movement through growth and follows from a gap of 8, not 9: %i", (gap) => {
    const { step } = view();
    expect(step()).toEqual(pin(800));
    expect(step({ top: 799, content: 1001 })).toEqual(still);
    expect(step({ top: 790, content: 1002 })).toEqual(away);
    expect(step({ top: 789, content: 1003 })).toEqual(away);
    expect(step({ top: 803 - gap })).toEqual(gap === 8 ? still : away);
    expect(step({ content: 1010 })).toEqual(gap === 8 ? pin(810) : away);
    expect(step({ top: 820 })).toEqual(still);
    expect(step({ top: 810 })).toEqual(still);
    expect(step({ content: 1100 })).toEqual(pin(900));
  });

  it("one upward move shows the button and holds through growth until a jump", () => {
    const { step } = view();
    expect(step()).toEqual(pin(800));
    expect(step({ top: 790 })).toEqual(away);
    expect(step()).toEqual(away);
    expect(step({ content: 1020 })).toEqual(away);
    expect(step({}, "jump")).toEqual(pin(820));
    expect(step({ content: 1030 })).toEqual(pin(830));
    expect(step({ top: -10 })).toEqual(away);
    expect(step({ top: 0 })).toEqual(away);
  });

  it.each([{ height: 810 }, { width: 500, content: 390 }])(
    "a resize to the end preserves following or away: %o",
    (resize) => {
      const { step } = view();
      expect(step()).toEqual(pin(800));
      expect(step({ ...resize, top: 190 })).toEqual(still);
      expect(step()).toEqual(still);
      expect(step({ width: 320, height: 200, content: 1000 })).toEqual(pin(800));
      expect(step({ top: 200 })).toEqual(away);
      expect(step({ ...resize, top: 190 })).toEqual(away);
      expect(step()).toEqual(away);
      expect(step({}, "jump")).toEqual(still);
      expect(step({ height: 150 })).toEqual(pin((resize.content ?? 1000) - 150));
    },
  );

  it("a content change into range resumes; a disclosure commit never pins", () => {
    const { step } = view();
    step();
    expect(step({ content: 1004 }, "disclosure")).toEqual(still);
    expect(step()).toEqual(still);
    expect(step({ content: 1005 })).toEqual(pin(805));
    expect(step({ content: 1200 }, "disclosure")).toEqual(away);
    expect(step({ content: 1210 })).toEqual(away);
    expect(step({ content: 1005 }, "disclosure")).toEqual(still);
    expect(step({ top: 12 })).toEqual(away);
    expect(step({ content: 201, top: 1 })).toEqual(still);
    expect(step()).toEqual(still);
    expect(step({ content: 200, top: 0 })).toEqual(still);
    expect(step({ content: 201 })).toEqual(pin(1));
  });
});
