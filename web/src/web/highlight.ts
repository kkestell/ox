// Words that stand out where they are on the page, without changing it.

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

/** Marks `range`, among the lines that open files show, until what it returns is called. */
export function markLines(range: Range) {
  const marked = CSS.highlights.get("lines") ?? new Highlight();
  CSS.highlights.set("lines", marked.add(range));
  return () => void marked.delete(range);
}
