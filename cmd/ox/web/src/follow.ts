// Follow decides whether the transcript keeps to its bottom, after OxKit's
// Follow.swift. While following, the view scrolls to its bottom whenever a
// change leaves it off it. A scroll that ends at the bottom follows. A scroll
// that ends above it, or a scroll toward the top that no user gesture
// explains, takes the view away, and an opened disclosure that pushes the
// bottom out of view holds it; either way the view stays still until the
// bottom is in view again.

// Place is where the view rests: gap pixels above its bottom, negative past
// the bottom or for content that fits the view, and top pixels below its
// top, over content height pixels tall.
export type Place = { gap: number; top: number; height: number };

// overflow is how far the content extends past the view. A scroll leaves it
// as it is.
const overflow = (place: Place) => place.gap + place.top;

// upperHalf is whether the view shows the upper half of its content.
export const upperHalf = (place: Place) => place.top < place.height / 2;

// off is whether the view rests off its bottom: above it, or past the end of
// content that extends past the view.
const off = (place: Place) => place.gap > 0.5 || (place.gap < -0.5 && place.top > 0.5);

const atBottom = (gap: number) => gap <= 8;

// FollowState is where the view stands. following keeps the view at its
// bottom. displaced is following after one move toward the top that no
// gesture explains: the first frame of a scroll to the top, such as a key's,
// or of a scroll to the bottom that reports where it starts; the next move
// tells which. scrolling is the user moving the view. held rests where a
// disclosure opened, with the bottom out of view. away rests above the
// bottom, where a scroll left the view.
export type FollowState = "following" | "displaced" | "scrolling" | "held" | "away";

export const holdsBottom = (state: FollowState) => state === "following";
export const rests = (state: FollowState) => state === "held" || state === "away";
export const began = (state: FollowState): FollowState =>
  state === "following" || state === "displaced" ? "scrolling" : state;
export const ended = (gap: number): FollowState => (atBottom(gap) ? "following" : "away");
export const opened = (state: FollowState): FollowState =>
  state === "following" || state === "displaced" ? "held" : state;

// The new state and whether the view needs to scroll to the bottom.
export function moved(state: FollowState, old: Place, next: Place): { state: FollowState; bottom: boolean } {
  const scrolled = Math.abs(overflow(next) - overflow(old)) < 0.5;
  const up = scrolled && next.top < old.top;
  let bottom = false;
  switch (state) {
    case "following":
      if (!up) bottom = off(next);
      else if (!atBottom(next.gap)) state = next.top <= 1 ? "away" : "displaced";
      break;
    case "displaced":
      if (up && !atBottom(next.gap)) state = "away";
      else if (atBottom(next.gap) || (scrolled && next.top > old.top)) {
        state = "following";
        bottom = off(next);
      }
      break;
    case "held":
      if (atBottom(next.gap)) state = "following";
      break;
    case "away":
      if (atBottom(next.gap) && (next.top > old.top || next.height !== old.height)) state = "following";
      break;
    case "scrolling":
      break;
  }
  return { state, bottom };
}
