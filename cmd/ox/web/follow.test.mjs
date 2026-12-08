// Mirrors OxKit's FollowTests.
import assert from "node:assert/strict";
import { test } from "node:test";
import { began, ended, holdsBottom, moved, opened, rests } from "./src/follow.ts";

// Test the pure transitions through a small driver that retains their result.
function followDriver() {
  let state = "following";
  return {
    get state() {
      return state;
    },
    get holdsBottom() {
      return holdsBottom(state);
    },
    get rests() {
      return rests(state);
    },
    began() {
      state = began(state);
    },
    ended(gap) {
      state = ended(gap);
      return holdsBottom(state);
    },
    opened() {
      state = opened(state);
    },
    moved(old, next) {
      const result = moved(state, old, next);
      state = result.state;
      return result.bottom;
    },
    returned() {
      state = "following";
    },
  };
}

// away returns a Follow the user has scrolled up from the bottom.
function away() {
  const follow = followDriver();
  follow.began();
  follow.ended(200);
  return follow;
}

// displaced returns a Follow moved once toward the top with no gesture.
function displaced() {
  const follow = followDriver();
  follow.moved(at(2000), at(1700));
  return follow;
}

// at is the place top pixels below the top of content that extends overflow
// pixels past a view with room pixels for it.
const at = (top, overflow = 2000, room = 700) => ({ gap: overflow - top, top, height: overflow + room });

// fitting is the place of content that ends spare pixels above the bottom of
// a view with 700 pixels for it.
const fitting = (spare) => ({ gap: -spare, top: 0, height: 700 - spare });

test("a scroll ending near the bottom follows", () => {
  const follow = followDriver();
  follow.began();
  assert.equal(follow.ended(4), true);
  assert.equal(follow.state, "following");
});

// Content that fits the view, or a view past the end, ends with the bottom
// above the visible bottom.
test("a scroll ending past the bottom follows", () => {
  const follow = away();
  follow.began();
  assert.equal(follow.ended(-300), true);
  assert.equal(follow.state, "following");
});

test("a scroll ending above the bottom goes away", () => {
  const follow = followDriver();
  follow.began();
  assert.equal(follow.ended(200), false);
  assert.equal(follow.state, "away");
  assert.equal(follow.holdsBottom, false);
});

test("a scroll releases the bottom", () => {
  const follow = followDriver();
  assert.equal(follow.holdsBottom, true);
  follow.began();
  assert.equal(follow.holdsBottom, false);
});

test("content that outgrows the view scrolls to the bottom", () => {
  const follow = followDriver();
  assert.equal(follow.moved(fitting(54), fitting(24)), false);
  assert.equal(follow.moved(fitting(24), at(0, 7)), true);
  assert.equal(follow.state, "following");
});

test("content growing below the bottom scrolls to the bottom", () => {
  const follow = followDriver();
  assert.equal(follow.moved(at(2000), at(2000, 2030)), true);
  assert.equal(follow.moved(at(2000, 2030), at(2030, 2030)), false);
  assert.equal(follow.state, "following");
});

// The keyboard takes room from the view and leaves its offset.
test("a view that shrinks scrolls to the bottom", () => {
  const follow = followDriver();
  assert.equal(follow.moved(at(2000), at(2000, 2294, 406)), true);
  assert.equal(follow.state, "following");
});

// The keyboard leaves, or rows reflow shorter in a wider view.
test("a view left past the end scrolls to the bottom", () => {
  const follow = followDriver();
  assert.equal(follow.moved(at(2294, 2294, 406), at(2294, 2000)), true);
  assert.equal(follow.moved(at(2294, 2000), at(2000)), false);
  assert.equal(follow.state, "following");
});

test("content that fits the view again keeps following", () => {
  const follow = followDriver();
  assert.equal(follow.moved(at(100, 100), fitting(200)), false);
  assert.equal(follow.state, "following");
});

test("a scroll toward the bottom that stops short scrolls on", () => {
  const follow = followDriver();
  assert.equal(follow.moved(at(1000), at(1500)), true);
  assert.equal(follow.state, "following");
});

test("a move toward the top displaces", () => {
  const follow = followDriver();
  assert.equal(follow.moved(at(2000), at(1700)), false);
  assert.equal(follow.state, "displaced");
  assert.equal(follow.holdsBottom, false);
});

test("a move toward the top that keeps the bottom in view keeps following", () => {
  const follow = followDriver();
  assert.equal(follow.moved(at(2000), at(1996)), false);
  assert.equal(follow.state, "following");
});

// An animated scroll to the bottom reports its start, then its end.
test("an animated scroll to the bottom keeps following", () => {
  const follow = displaced();
  assert.equal(follow.moved(at(1700), at(2000)), false);
  assert.equal(follow.state, "following");
});

test("an animated scroll that ends above grown content scrolls on", () => {
  const follow = displaced();
  assert.equal(follow.moved(at(1700), at(1700, 2030)), false);
  assert.equal(follow.state, "displaced");
  assert.equal(follow.moved(at(1700, 2030), at(2000, 2030)), true);
  assert.equal(follow.state, "following");
});

// A key's scroll to the top moves the view with no gesture, frame by frame.
test("a second move toward the top goes away", () => {
  const follow = displaced();
  assert.equal(follow.moved(at(1700), at(1300)), false);
  assert.equal(follow.state, "away");
});

test("content arriving during a scroll to the top leaves it alone", () => {
  const follow = displaced();
  assert.equal(follow.moved(at(1700), at(1700, 2030)), false);
  assert.equal(follow.moved(at(1700, 2030), at(1300, 2030)), false);
  assert.equal(follow.state, "away");
});

test("a jump to the top while following goes away", () => {
  const follow = followDriver();
  assert.equal(follow.moved(at(2000), at(0)), false);
  assert.equal(follow.state, "away");
  assert.equal(follow.holdsBottom, false);
});

test("a user's scroll takes over a displaced view", () => {
  const follow = displaced();
  follow.began();
  assert.equal(follow.state, "scrolling");
});

test("moving during the user's scroll is left to its end", () => {
  const follow = followDriver();
  follow.began();
  assert.equal(follow.moved(at(1000), at(0)), false);
  assert.equal(follow.moved(at(0), at(0, 2030)), false);
  assert.equal(follow.state, "scrolling");
});

test("away, content growing below moves nothing", () => {
  const follow = away();
  assert.equal(follow.moved(at(1000), at(1000, 2030)), false);
  assert.equal(follow.state, "away");
});

test("away, the bottom coming into view follows", () => {
  const follow = away();
  assert.equal(follow.moved(at(1000), at(1996)), false);
  assert.equal(follow.state, "following");
});

// Away, the composer shrinks, which uncovers the bottom of a view that rests
// just above it, and the view then settles on it.
test("away, a view that grows over the bottom stays away", () => {
  const follow = away();
  assert.equal(follow.moved(at(1974), at(1974, 1973, 727)), false);
  assert.equal(follow.moved(at(1974, 1973, 727), at(1973, 1973, 727)), false);
  assert.equal(follow.state, "away");
});

test("away, content that shrinks to the bottom follows", () => {
  const follow = away();
  assert.equal(follow.moved(at(1974), at(1974, 1974)), false);
  assert.equal(follow.state, "following");
});

test("opening while following holds", () => {
  for (const follow of [followDriver(), displaced()]) {
    follow.opened();
    assert.equal(follow.state, "held");
    assert.equal(follow.rests, true);
    assert.equal(follow.holdsBottom, false);
  }
});

test("opening while away stays away", () => {
  const follow = away();
  follow.opened();
  assert.equal(follow.state, "away");
});

test("scrolling while away stays away", () => {
  const follow = away();
  follow.began();
  assert.equal(follow.state, "away");
  assert.equal(follow.holdsBottom, false);
});

// A disclosure opened in content that fits the view leaves the bottom in
// view.
test("an opening that leaves the bottom in view follows", () => {
  const follow = followDriver();
  follow.opened();
  assert.equal(follow.moved(fitting(450), fitting(300)), false);
  assert.equal(follow.state, "following");
});

test("an opening that pushes the bottom out of view holds", () => {
  const follow = followDriver();
  follow.opened();
  assert.equal(follow.moved(at(2000), at(2000, 2026)), false);
  assert.equal(follow.state, "held");
});

// The disclosure closes, and its height leaves the content.
test("held, the bottom coming into view follows", () => {
  const follow = followDriver();
  follow.opened();
  follow.moved(at(2000), at(2000, 2026));
  assert.equal(follow.moved(at(2000, 2026), at(2000)), false);
  assert.equal(follow.state, "following");
});

test("a scroll from a held view ends as any other", () => {
  const follow = followDriver();
  follow.opened();
  follow.began();
  assert.equal(follow.state, "held");
  assert.equal(follow.ended(200), false);
  assert.equal(follow.state, "away");
});

test("returning follows", () => {
  const scrolling = followDriver();
  scrolling.began();
  const held = followDriver();
  held.opened();
  for (const follow of [away(), scrolling, displaced(), held]) {
    follow.returned();
    assert.equal(follow.state, "following");
    assert.equal(follow.holdsBottom, true);
  }
});
