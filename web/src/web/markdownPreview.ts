// Renders agent text as Markdown, a streaming reply a block at a time. No DOM
// here.

import MarkdownIt, { type Env, type Token } from "markdown-it";
import { highlight } from "./syntax";

const md = new MarkdownIt({ html: false, linkify: true, highlight });

// Images show their alt text: a reply never makes the page fetch anything.
md.renderer.rules.image = (tokens, index, options, env, renderer) =>
  md.utils.escapeHtml(
    renderer.renderInlineAsText(tokens[index]?.children ?? [], options, env),
  );

// Links leave the page for a new tab, which gets neither opener nor referrer.
md.renderer.rules.link_open = (tokens, index, options, _env, renderer) => {
  tokens[index]?.attrSet("target", "_blank");
  tokens[index]?.attrSet("rel", "noopener noreferrer");
  return renderer.renderToken(tokens, index, options);
};

// A link to anything but the web or a mail address shows as its text: the page
// can't open it.
md.core.ruler.push("web_links", ({ tokens }) => {
  for (const token of tokens) {
    if (!token.children) continue;
    let dropped = false;
    token.children = token.children.filter((child) => {
      if (child.type === "link_open") {
        const href = String(child.attrGet("href"));
        dropped = !/^(https?|mailto):/i.test(href);
        return !dropped;
      }
      return child.type !== "link_close" || !dropped;
    });
  }
});

// For text in a button, which can't hold links.
const label = new MarkdownIt({ html: false });
label.renderer.rules.image = md.renderer.rules.image;
label.renderer.rules.link_open = () => "";
label.renderer.rules.link_close = () => "";

/** HTML for React's `dangerouslySetInnerHTML`, made only by this module. */
export type Html = { readonly __html: string };

/** A top-level block: where it starts in the text, and its HTML. */
export type Block = { readonly start: number; readonly html: Html };

/**
 * Markdown text as blocks. `finished` blocks cannot change however the text
 * goes on; `open` ones can. Rendering a longer text from this one parses
 * only from `offset`, where the open blocks start.
 */
export type Preview = {
  readonly finished: readonly Block[];
  readonly open: readonly Block[];
  readonly offset: number;
};

/**
 * All of `text` rendered at once, as one block: what a preview's blocks add
 * up to, but for the code of open blocks, which a preview leaves plain.
 */
export function renderMarkdown(text: string): Block {
  return { start: 0, html: { __html: md.render(text) } };
}

/**
 * The Markdown file `text`, with the YAML that it may start with, between
 * lines of three dashes, as a block of code.
 */
export function withFrontMatter(text: string) {
  const matter = /^---[ \t]*\r?\n(.*?\n)---[ \t]*(?:\r?\n|$)/s.exec(text);
  if (!matter) return text;
  return `~~~~yaml\n${matter[1]}~~~~\n\n${text.slice(matter[0].length)}`;
}

/**
 * Text split for a row that opens: its first line that isn't blank, which the
 * row shows closed, and what follows it.
 */
export function excerptOf(text: string): { first: Html; rest: string } {
  const lines = text.split("\n");
  const index = lines.findIndex((line) => line.trim() !== "");
  return {
    first: { __html: label.renderInline(lines[index]?.trim() ?? "") },
    rest: lines
      .slice(index + 1)
      .join("\n")
      .trim(),
  };
}

/** `code` highlighted, or null if `language` is unknown. */
export function renderCode(code: string, language: string): Html | null {
  const html = highlight(code, language);
  return html === "" ? null : { __html: html };
}

/**
 * Whether the fence `token` ends with a complete closing line. Nothing after
 * it can change it, so it can finish before the next block starts.
 */
function closedFence(token: Token, text: string, lines: readonly number[]) {
  if (token.type !== "fence" || !token.map) return false;
  const [open, end] = token.map;
  // The opening line alone is no closing one.
  if (end - 1 <= open) return false;
  const start = lines[end - 1];
  const after = lines[end];
  if (start === undefined || after === undefined) return false;
  // CommonMark's closing fence: indented at most three spaces, the opening's
  // character at least as many times, then only spaces or tabs.
  const closing = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(
    text.slice(start, after).replace(/\r?\n$|\r$/, ""),
  )?.[1];
  return (
    closing !== undefined &&
    closing[0] === token.markup[0] &&
    closing.length >= token.markup.length
  );
}

/**
 * `text` as blocks, reusing `previous`, a preview of a prefix of `text`, so
 * that only its open blocks parse again.
 */
export function preview(text: string, previous?: Preview): Preview {
  const offset = previous?.offset ?? 0;
  const env: Env = {};
  const tokens = md.parse(text.slice(offset), env);
  // Where each line of the parsed part starts, and the end.
  const lines = [offset];
  for (const end of text.slice(offset).matchAll(/\r\n|\n|\r/g)) {
    lines.push(offset + end.index + end[0].length);
  }
  const blocks: { start: number; tokens: Token[] }[] = [];
  /** How many of `blocks` are finished. */
  let finished = 0;
  for (let index = 0; index < tokens.length;) {
    const first = index++;
    while (index < tokens.length) {
      const token = tokens[index];
      if (token?.level === 0 && token.map) break;
      index++;
    }
    const line = tokens[first]?.map?.[0] ?? 0;
    // A block's opening finishes the one before it once its first line is
    // complete; a table's opening takes its delimiter row too. A reference
    // definition can change any block, so none finishes after one.
    const opening = tokens[first]?.type === "table_open" ? 2 : 1;
    if (env.references === undefined && line + opening < lines.length) {
      finished = blocks.length;
    }
    blocks.push({
      start: lines[line] ?? offset,
      tokens: tokens.slice(first, index),
    });
    const block = tokens[first];
    if (
      env.references === undefined &&
      block &&
      closedFence(block, text, lines)
    ) {
      finished = blocks.length;
    }
  }
  // An open block renders again with every chunk, so its code stays plain
  // until it finishes: highlighting a growing fence would cost more with
  // every line.
  const render = (open: boolean) => (block: (typeof blocks)[number]) => ({
    start: block.start,
    html: {
      __html: md.renderer.render(
        block.tokens,
        open ? { ...md.options, highlight: null } : md.options,
        env,
      ),
    },
  });
  // The same array while nothing finishes, so what renders it can tell.
  const before = previous?.finished ?? [];
  return {
    finished:
      finished === 0
        ? before
        : [...before, ...blocks.slice(0, finished).map(render(false))],
    open: blocks.slice(finished).map(render(true)),
    // Text no block covers, such as a reference definition, stays parsed.
    // Past the last finished block: where the next starts or, when a closed
    // fence finished last, the last line, as only blank lines follow it.
    offset:
      finished === 0
        ? offset
        : (blocks[finished]?.start ?? lines.at(-1) ?? offset),
  };
}
