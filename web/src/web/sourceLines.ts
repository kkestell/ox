// The lines of a file where they show on the page, which lays its text out as
// one: with an element for each line, WebKit takes seconds to open 1 MiB.

import type { Lines } from "./references";
import { firstIndex, RunningText } from "./matches";

export class SourceLines {
  /**
   * The text as the page has it. Parsing HTML turns CRLF into LF, so the file's
   * own can be longer.
   */
  readonly text: string;
  /** Where each line starts in the text. One that ends the text begins none. */
  private readonly starts: readonly number[];
  private readonly running: RunningText;

  constructor(private readonly element: Element) {
    const text = element.textContent;
    const starts = [0];
    for (let end = text.indexOf("\n"); end >= 0;) {
      if (end + 1 < text.length) starts.push(end + 1);
      end = text.indexOf("\n", end + 1);
    }
    this.text = text;
    this.starts = starts;
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const texts: Text[] = [];
    while (walker.nextNode()) texts.push(walker.currentNode as Text);
    this.running = new RunningText(texts);
  }

  get count() {
    return this.starts.length;
  }

  private startOf(line: number) {
    return this.starts[line] ?? this.text.length;
  }

  /** The place on the page of the first row of `line`, which counts from 0. */
  place(line: number) {
    const start = this.startOf(line);
    if (start === this.text.length) return this.element.getBoundingClientRect();
    const [first] = this.running.range(start, start + 1).getClientRects();
    return first ?? this.element.getBoundingClientRect();
  }

  /** The line at `y` on the page, or the nearest. */
  at(y: number) {
    const after = firstIndex(this.count, (line) => this.place(line).top > y);
    return Math.max(0, after - 1);
  }

  /** The text of `lines`, which count from 1, or null if there are fewer. */
  range({ first, last }: Lines) {
    if (first > this.count || this.text === "") return null;
    return this.running.range(this.startOf(first - 1), this.startOf(last));
  }

  /** Where `phrase` is in `line`, in order. */
  matches(line: number, phrase: RegExp) {
    const start = this.startOf(line);
    const text = this.text.slice(start, this.startOf(line + 1));
    return [...text.matchAll(phrase)].map(({ 0: { length }, index }) =>
      this.running.range(start + index, start + index + length),
    );
  }
}
