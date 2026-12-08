// Markdown for the transcript, after OxKit's Markdown.swift: the chunker that
// splits streamed text into chunks that parse on their own, and the renderer
// that turns one chunk into the blocks Ox.app's MarkdownView draws.
import MarkdownIt, { type Token } from "markdown-it";

// MarkdownChunker splits Markdown text into chunks that parse on their own as
// they do within the whole text. A chunk ends at a blank line followed by a
// line that starts a new block at the left margin: one that is not indented,
// not a list item, and not a quote, outside a fenced code block. Text arrives
// in fragments, and a fragment's chunks are known once its lines are complete.
export type Chunker = { chunk: string; chunkHasText: boolean; partial: string; fence?: Fence; afterBlank: boolean };

export function newChunker(): Chunker {
  return { chunk: "", chunkHasText: false, partial: "", afterBlank: false };
}

// appendChunk mutates a plain chunker's draft and returns closed chunks.
export function appendChunk(state: Chunker, fragment: string): string[] {
  state.partial += fragment;
  const closed: string[] = [];
  let start = 0;
  for (let newline = state.partial.indexOf("\n"); newline >= 0; newline = state.partial.indexOf("\n", start)) {
    const done = take(state, state.partial.slice(start, newline + 1));
    if (done !== undefined) closed.push(done);
    start = newline + 1;
  }
  state.partial = state.partial.slice(start);
  return closed;
}

export const openChunk = (state: Chunker) => state.chunk + state.partial;

function take(state: Chunker, line: string): string | undefined {
  const blank = isBlank(line);
  if (state.fence) {
    state.chunk += line;
    if (closedBy(state.fence, line)) state.fence = undefined;
    return undefined;
  }
  let closed: string | undefined;
  if (state.afterBlank && !blank && state.chunkHasText && startsBlock(line)) {
    closed = state.chunk;
    state.chunk = "";
    state.chunkHasText = false;
  }
  state.chunk += line;
  state.chunkHasText ||= !blank;
  state.fence = openingFence(line);
  state.afterBlank = blank;
  return closed;
}

// isBlank is whether text holds only whitespace.
export const isBlank = (text: string) => !/\S/.test(text);

// startsBlock is whether a line starts with a character other than a space or
// a list or quote marker.
function startsBlock(line: string) {
  const first = line[0];
  if (first === undefined || first === " " || first === "\t" || "-*+>".includes(first)) return false;
  return !/^\d+[.)]/.test(line);
}

// Fence is an open fenced code block: its marker character and length.
type Fence = { marker: string; count: number };
function openingFence(line: string): Fence | undefined {
  const run = fenceRun(line);
  if (!run || (run.marker === "`" && run.rest.includes("`"))) return undefined;
  return { marker: run.marker, count: run.count };
}
function closedBy(fence: Fence, line: string) {
  const run = fenceRun(line);
  return run !== undefined && run.marker === fence.marker && run.count >= fence.count && isBlank(run.rest);
}

function fenceRun(line: string) {
  const match = /^( {0,3})(`{3,}|~{3,})/.exec(line);
  if (!match) return undefined;
  return { marker: match[2][0], count: match[2].length, rest: line.slice(match[0].length) };
}

// fencedCode is the code block a chunk holds when the chunk is one fenced
// block, closed or running to the chunk's end.
function fencedCode(text: string): { language?: string; code: string } | undefined {
  const lines = text.split("\n");
  while (lines.length > 0 && isBlank(lines[lines.length - 1])) lines.pop();
  const first = lines[0];
  const fence = first === undefined ? undefined : openingFence(first);
  if (!fence) return undefined;
  let body = lines.slice(1);
  const close = body.findIndex((line) => closedBy(fence, line));
  if (close >= 0) {
    if (close !== body.length - 1) return undefined;
    body = body.slice(0, -1);
  }
  const info = fenceRun(first)?.rest.trim() ?? "";
  return { language: info.split(" ")[0] || undefined, code: body.join("\n") };
}

// parser parses CommonMark with GitHub's tables and strikethrough. Raw HTML
// stays text, and a bare URL stays text, as in Ox.app.
const parser = new MarkdownIt({ html: false, linkify: false, breaks: false });
// Every link parses as one, and inline keeps only web and mail links.
parser.validateLink = () => true;

// webLink is whether a link opens a web page or a mail, the only links a
// transcript keeps.
const webLink = (href: string) => /^(https?|mailto):/i.test(href);

const escapes: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };

export const escapeHtml = (text: string) => text.replace(/[&<>"]/g, (c) => escapes[c]);

// inline renders an inline token's children: their styles and web links,
// with any other link's text left plain. An image shows its alt text, and a
// soft break a space.
function inline(tokens: Token[] | null): string {
  let html = "";
  // links holds whether each open link is kept.
  const links: boolean[] = [];
  for (const token of tokens ?? []) {
    switch (token.type) {
      case "text":
        html += escapeHtml(token.content);
        break;
      case "code_inline":
        html += `<code>${escapeHtml(token.content)}</code>`;
        break;
      case "softbreak":
        html += " ";
        break;
      case "hardbreak":
        html += "<br>";
        break;
      case "strong_open":
      case "em_open":
      case "s_open":
        html += `<${token.tag}>`;
        break;
      case "strong_close":
      case "em_close":
      case "s_close":
        html += `</${token.tag}>`;
        break;
      case "link_open": {
        const href = String(token.attrGet("href") ?? "");
        links.push(webLink(href));
        if (links[links.length - 1]) html += `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">`;
        break;
      }
      case "link_close":
        if (links.pop()) html += "</a>";
        break;
      case "image":
        html += escapeHtml(token.content);
        break;
    }
  }
  return html;
}

// renderInline renders one line of inline Markdown, as an Excerpt's first
// line shows.
export function renderInline(text: string): string {
  const tokens = parser.parseInline(text, {});
  return inline(tokens[0]?.children ?? null);
}

// Code is a code block the renderer wrote, which a highlighter can color.
export type Code = { language?: string; code: string };

// The most quotes and lists a chunk nests. Deeper quotes flatten into the
// deepest kept quote, and deeper lists into the deepest kept item.
const maxNesting = 16;

// Highlighted returns the colored HTML of a code block when it has it.
export type Highlighted = (code: Code) => string | undefined;

// renderMarkdown renders one chunk into the blocks Ox.app draws: paragraphs,
// headings, lists flattened into items by depth, code, quotes, tables, and
// rules. A chunk that is one fenced code block renders without the parser.
// highlighted colors a code block it already has colors for; the rest render
// plain, each marked by its index in codes.
export function renderMarkdown(
  text: string,
  highlighted: Highlighted = () => undefined,
): { html: string; codes: Code[] } {
  const codes: Code[] = [];
  const fenced = fencedCode(text);
  if (fenced) return { html: codeBlock(fenced, codes, highlighted), codes };
  const tokens = parser.parse(text, {});
  const html = new Renderer(tokens, codes, highlighted).blocks(0, tokens.length, 0);
  return { html, codes };
}

function codeBlock(code: Code, codes: Code[], highlighted: Highlighted) {
  const index = codes.push(code) - 1;
  const language = code.language ? ` data-language="${escapeHtml(code.language)}"` : "";
  return `<pre><code data-code="${index}"${language}>${highlighted(code) ?? escapeHtml(code.code)}</code></pre>`;
}

// trimNewline drops a code block's final newline.
const trimNewline = (text: string) => (text.endsWith("\n") ? text.slice(0, -1) : text);

class Renderer {
  private readonly tokens: Token[];
  private readonly codes: Code[];
  private readonly highlighted: Highlighted;

  constructor(tokens: Token[], codes: Code[], highlighted: Highlighted) {
    this.tokens = tokens;
    this.codes = codes;
    this.highlighted = highlighted;
  }

  // close is the index of the token that closes the block opening at start.
  private close(start: number) {
    let depth = 0;
    for (let i = start; i < this.tokens.length; i++) {
      depth += this.tokens[i].nesting;
      if (depth === 0) return i;
    }
    return this.tokens.length - 1;
  }

  // blocks renders the blocks from start to end, quotes deep within quotes.
  blocks(start: number, end: number, quotes: number): string {
    let html = "";
    for (let i = start; i < end; i++) {
      const token = this.tokens[i];
      switch (token.type) {
        case "paragraph_open":
          html += `<p>${inline(this.tokens[i + 1].children)}</p>`;
          i = this.close(i);
          break;
        case "heading_open":
          html += `<${token.tag}>${inline(this.tokens[i + 1].children)}</${token.tag}>`;
          i = this.close(i);
          break;
        case "fence":
        case "code_block":
          html += codeBlock(
            { language: token.info.trim().split(/\s/)[0] || undefined, code: trimNewline(token.content) },
            this.codes,
            this.highlighted,
          );
          break;
        case "hr":
          html += "<hr>";
          break;
        case "blockquote_open": {
          const close = this.close(i);
          const inner = this.blocks(i + 1, close, quotes + 1);
          html += quotes < maxNesting ? `<blockquote>${inner}</blockquote>` : inner;
          i = close;
          break;
        }
        case "bullet_list_open":
        case "ordered_list_open": {
          const close = this.close(i);
          html += `<ul>${this.items(i, close, 0).join("")}</ul>`;
          i = close;
          break;
        }
        case "table_open": {
          const close = this.close(i);
          html += this.table(i, close);
          i = close;
          break;
        }
      }
    }
    return html;
  }

  // items flattens the list from open to close into its items, each item's
  // own text joined by line, and its nested lists' items after it, depth
  // levels deep. Lists past maxNesting join their items' text to the deepest
  // kept item.
  private items(open: number, close: number, depth: number): string[] {
    const ordered = this.tokens[open].type === "ordered_list_open";
    let ordinal = Number(this.tokens[open].attrGet("start") ?? 1);
    const items: string[] = [];
    for (let i = open + 1; i < close; i++) {
      const item = this.tokens[i];
      if (item.type !== "list_item_open") continue;
      const end = this.close(i);
      const lines: string[] = [];
      const nested: string[] = [];
      this.itemContent(i + 1, end, depth, lines, nested);
      const marker = ordered ? `${item.info || ordinal}.` : depth % 2 === 0 ? "•" : "◦";
      ordinal++;
      items.push(
        `<li style="--depth:${depth}"><span class="marker" aria-hidden="true">${marker}</span><span>${lines.join("<br>")}</span></li>`,
        ...nested,
      );
      i = end;
    }
    return items;
  }

  // itemContent collects an item's lines of text and its nested items. At
  // the deepest level, nested lists add their items' lines too.
  private itemContent(start: number, end: number, depth: number, lines: string[], nested: string[]) {
    for (let j = start; j < end; j++) {
      const token = this.tokens[j];
      if (token.type === "inline") lines.push(inline(token.children));
      else if (token.type === "fence" || token.type === "code_block")
        lines.push(escapeHtml(trimNewline(token.content)));
      else if (token.type === "bullet_list_open" || token.type === "ordered_list_open") {
        const close = this.close(j);
        if (depth + 1 < maxNesting) nested.push(...this.items(j, close, depth + 1));
        else this.itemContent(j + 1, close, depth, lines, nested);
        j = close;
      }
    }
  }

  // table lays a table's cells out on a grid, its header row first with a
  // divider below it.
  private table(open: number, close: number) {
    const rows: string[][] = [];
    for (let i = open; i < close; i++) {
      const token = this.tokens[i];
      if (token.type === "tr_open") rows.push([]);
      if (token.type === "th_open" || token.type === "td_open")
        rows[rows.length - 1].push(inline(this.tokens[i + 1].children));
    }
    const columns = rows[0]?.length ?? 0;
    const row = (cells: string[], role: string) =>
      `<div role="row">${cells.map((cell) => `<div role="${role}">${cell}</div>`).join("")}</div>`;
    const [header, ...body] = rows;
    return `<div class="table" role="table" style="--columns:${columns}">${header ? row(header, "columnheader") : ""}<hr>${body.map((cells) => row(cells, "cell")).join("")}</div>`;
  }
}
