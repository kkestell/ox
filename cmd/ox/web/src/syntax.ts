// OxKit's language aliases, query composition and Primer capture colors.
import { Language, Parser, Query } from "web-tree-sitter";

import { escapeCode } from "./languages.ts";

const groups = [
  ["comment", "comment"],
  ["keyword", "keyword operator conditional repeat include exception storageclass punctuation.special"],
  ["string", "string character string.special"],
  ["tag", "string.escape escape string.regex string.regexp tag"],
  [
    "constant",
    "number float boolean constant property attribute tag.attribute label variable.builtin variable.member field",
  ],
  ["function", "function method constructor"],
  ["type", "type class module namespace"],
] as const;
const colors = new Map(groups.flatMap(([_, names], i) => names.split(" ").map((name) => [name, i + 1] as const)));
function color(name: string): number {
  while (name) {
    const found = colors.get(name);
    if (found) return found;
    const dot = name.lastIndexOf(".");
    if (dot < 0) break;
    name = name.slice(0, dot);
  }
  return 0;
}
// Last capture wins. Leave uncolored captures in predicates, not elsewhere.
function colored(source: string) {
  const tested = new Set(
    [...source.matchAll(/\(#[^()]*\)/g)].flatMap((p) => [...p[0].matchAll(/@([\w.]+)/g)].map((m) => m[1])),
  );
  return source.replace(/"(?:[^"\\]|\\.)*"|@([\w.]+)/g, (token, name) =>
    !name || color(name) || tested.has(name) ? token : "",
  );
}
export type Assets = { wasm: string | Uint8Array; query: string };

export class Syntax {
  private readonly parser = new Parser();
  private readonly query: Query;
  private constructor(language: Language, query: string) {
    this.parser.setLanguage(language);
    this.query = new Query(language, colored(query));
  }
  static async load(assets: Assets) {
    return new Syntax(await Language.load(assets.wasm), assets.query);
  }
  // HTML for each line, split at newlines so the file viewer can add its
  // line numbers without losing text. Both the text and capture names reach
  // the DOM only through escaping and the fixed Primer class table.
  lines(text: string): string[] {
    const tree = this.parser.parse(text);
    const painted = new Uint8Array(text.length);
    if (tree) {
      // SwiftTreeSitter's QueryCapture order: captures with a deeper name
      // (function.method over property) paint after less specific captures
      // at the same offset. A later query pattern breaks ties.
      const captures = this.query
        .captures(tree.rootNode)
        .sort(
          (a, b) =>
            a.node.startIndex - b.node.startIndex ||
            a.name.split(".").length - b.name.split(".").length ||
            a.patternIndex - b.patternIndex,
        );
      for (const { name, node } of captures) {
        const paint = color(name);
        if (paint) painted.fill(paint, node.startIndex, node.endIndex);
      }
      tree.delete();
    }
    const lines: string[] = [];
    let start = 0;
    let line = "";
    const run = (end: number) => {
      const textRun = escapeCode(text.slice(start, end));
      const group = groups[painted[start] - 1];
      if (textRun) line += group ? `<span class="syntax-${group[0]}">${textRun}</span>` : textRun;
    };
    for (let i = 0; i < text.length; i++) {
      if (text[i] === "\n") {
        run(i);
        lines.push(line);
        line = "";
        start = i + 1;
      } else if (painted[i] !== painted[start]) {
        run(i);
        start = i;
      }
    }
    run(text.length);
    lines.push(line);
    return lines;
  }
}
