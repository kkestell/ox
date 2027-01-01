// Words that stand out where they are on the page, without changing it.

import type { Lines } from "./references";
import { places } from "./search";

/**
 * Highlights `words` in the text that shows in `element`, in place of any
 * highlighted before. Returns the first of them, if any.
 */
export function highlight(element: Element, words: readonly string[]) {
  const texts = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const found: Range[] = [];
  for (let node = texts.nextNode(); node; node = texts.nextNode()) {
    // A closed menu doesn't.
    if (!node.parentElement?.checkVisibility()) continue;
    for (const { start, end } of places(node.textContent ?? "", words)) {
      const range = new Range();
      range.setStart(node, start);
      range.setEnd(node, end);
      found.push(range);
    }
  }
  // Transcript.module.css gives it its look.
  CSS.highlights.set("found", new Highlight(...found));
  return found[0];
}

export function clearHighlight() {
  CSS.highlights.delete("found");
}

/** The text of `lines` in `element`, or null if it has fewer. */
export function linesIn(element: Element, { first, last }: Lines) {
  const starts = [0];
  const content = element.textContent;
  for (const { index } of content.matchAll(/\n/g)) starts.push(index + 1);
  const from = starts[first - 1];
  if (from === undefined) return null;
  const to = starts[last] ?? content.length;
  const range = new Range();
  const texts = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  let start = 0;
  for (let node = texts.nextNode(); node; node = texts.nextNode()) {
    const end = start + (node.textContent?.length ?? 0);
    if (from >= start && from <= end) range.setStart(node, from - start);
    if (to > start && to <= end) range.setEnd(node, to - start);
    start = end;
  }
  return range;
}

/** Marks `range`, among the lines that open files show, until what it returns is called. */
export function markLines(range: Range) {
  const marked = CSS.highlights.get("lines") ?? new Highlight();
  CSS.highlights.set("lines", marked.add(range));
  return () => void marked.delete(range);
}
