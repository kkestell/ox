// The matches of a find where they show on the page, without changing it.

/** What a match can't span: each holds lines of its own. */
const blocks = "p, li, pre, h1, h2, h3, h4, h5, h6, th, td, [data-said]";

/** Where `phrase` is in what was said in `row`, a transcript's, in order. */
export function matchesIn(row: Element, phrase: RegExp) {
  const ranges: Range[] = [];
  for (const said of row.querySelectorAll("[data-said]")) {
    const texts = document.createTreeWalker(said, NodeFilter.SHOW_TEXT);
    let block: Element | null | undefined = null;
    let run: Text[] = [];
    for (let node = texts.nextNode(); node; node = texts.nextNode()) {
      const within = node.parentElement?.closest(blocks);
      if (within !== block) {
        ranges.push(...matchesAcross(run, phrase));
        run = [];
        block = within;
      }
      run.push(node as Text);
    }
    ranges.push(...matchesAcross(run, phrase));
  }
  return ranges;
}

/** Where `phrase` is in `texts`, which read as one. */
function matchesAcross(texts: readonly Text[], phrase: RegExp) {
  const text = new RunningText(texts);
  const found = texts.map(({ data }) => data).join("");
  return [...found.matchAll(phrase)].map(({ 0: { length }, index }) =>
    text.range(index, index + length),
  );
}

/** Text nodes that follow each other, whose characters count as of one. */
export class RunningText {
  private readonly starts: number[] = [];

  constructor(private readonly texts: readonly Text[]) {
    let length = 0;
    for (const { data } of texts) {
      this.starts.push(length);
      length += data.length;
    }
  }

  /** The characters from `start` up to `end`, of which there is at least one. */
  range(start: number, end: number) {
    const range = new Range();
    const first = lastUpTo(this.starts, start);
    const last = lastUpTo(this.starts, end - 1);
    const from = this.texts[first];
    const to = this.texts[last];
    if (from) range.setStart(from, start - (this.starts[first] ?? 0));
    if (to) range.setEnd(to, end - (this.starts[last] ?? 0));
    return range;
  }
}

/** The index of the last of `sorted`, which starts at 0, that is at most `value`. */
function lastUpTo(sorted: readonly number[], value: number) {
  return firstIndex(sorted.length, (index) => sorted[index]! > value) - 1;
}

/** The first of `count` indexes that passes `test`, as all after it do, or `count`. */
export function firstIndex(count: number, test: (index: number) => boolean) {
  let low = 0;
  let high = count;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (test(middle)) high = middle;
    else low = middle + 1;
  }
  return low;
}

/** The matches that show, and the one among them that the user is at. */
export type Shown = { matches: Range[]; current: Range | undefined };

/**
 * Highlights what `find` finds in the part of `box` that shows, and again as
 * that or what is in it changes, until what this returns is called.
 */
export function highlightMatches(box: Element, find: () => Shown) {
  const paint = () => {
    const { matches, current } = find();
    // FindBar.module.css gives them their look.
    CSS.highlights.set("matches", new Highlight(...matches));
    const at = new Highlight(...(current ? [current] : []));
    at.priority = 1;
    CSS.highlights.set("match", at);
  };
  paint();
  const resized = new ResizeObserver(paint);
  for (const part of [box, ...box.children]) resized.observe(part);
  const changed = new MutationObserver(paint);
  changed.observe(box, { childList: true, characterData: true, subtree: true });
  box.addEventListener("scroll", paint);
  return () => {
    box.removeEventListener("scroll", paint);
    changed.disconnect();
    resized.disconnect();
    CSS.highlights.delete("matches");
    CSS.highlights.delete("match");
  };
}

/**
 * Scrolls sideways to `range` what scrolls so up to `box`, unless it shows.
 * `inset` is how much of its start something covers.
 */
export function scrollAcross(box: Element, range: Range, inset = 0) {
  let part: Element | null = range.startContainer.parentElement;
  for (; part && box.contains(part); part = part.parentElement) {
    if (part.scrollWidth <= part.clientWidth) continue;
    const { left, right } = range.getBoundingClientRect();
    const edge = part.getBoundingClientRect().left;
    if (left >= edge + inset && right <= edge + part.clientWidth) continue;
    part.scrollLeft += left - edge - part.clientWidth / 2;
  }
}

/** Whether `range` shows whole between the top and the bottom of `box`. */
export function showsIn(box: Element, range: Range) {
  const { top, bottom } = range.getBoundingClientRect();
  const edges = box.getBoundingClientRect();
  return top >= edges.top && bottom <= edges.bottom;
}
