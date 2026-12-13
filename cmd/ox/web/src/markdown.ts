import GithubSlugger from "github-slugger";
import MarkdownIt, { type Env } from "markdown-it";
import { type FileLinks, fileURL, linkAttributes, sameFileLinks } from "./files.ts";
import { highlightCode } from "./syntax.ts";

const barePath = /(?<=^|[\s([<"'])\/(?!\/)[^\s"'`()[\]<>]+/g;

export function parser(breaks: boolean, html = false) {
  const md = new MarkdownIt({ html, breaks, linkify: true, highlight: highlightCode });
  const validateLink = md.validateLink;
  md.validateLink = (href) => fileURL(href) || validateLink(href);
  if (!html)
    md.renderer.rules.image = (tokens, i, options, env, renderer) =>
      md.utils.escapeHtml(renderer.renderInlineAsText(tokens[i].children ?? [], options, env));
  md.renderer.rules.table_open = () => '<div class="markdown-table"><table>';
  md.renderer.rules.table_close = () => "</table></div>";
  // Table alignment is a property of the transcript, not the source delimiter row.
  md.renderer.rules.th_open = () => "<th>";
  md.renderer.rules.td_open = () => "<td>";
  md.core.ruler.after("text_join", "paths", ({ env, tokens, Token }) => {
    if (!env.links) return;
    for (const token of tokens) {
      let linked = false;
      if (!token.children) continue;
      token.children = token.children.flatMap((child) => {
        if (child.type === "link_open") linked = true;
        if (child.type === "link_close") linked = false;
        if (linked || child.type !== "text") return [child];
        const parts: (typeof child)[] = [];
        let start = 0;
        function appendText(text: string, level: number) {
          if (!text) return;
          const part = new Token("text", "", 0);
          part.content = text;
          part.level = level;
          parts.push(part);
        }
        for (const match of child.content.matchAll(barePath)) {
          const next = child.content[match.index + match[0].length];
          // Do not turn the prefix of a name such as report(draft).md into a link.
          if (next === "(" || next === "[") continue;
          const path = match[0].replace(/[.,;:!?]+$/, "");
          if (path.endsWith("/") || !path.includes("/", 1)) continue;
          appendText(child.content.slice(start, match.index), child.level);
          const open = new Token("link_open", "a", 1);
          open.level = child.level;
          open.attrSet("href", path.replace(/[%#?]/g, encodeURIComponent));
          parts.push(open);
          appendText(path, child.level + 1);
          const close = new Token("link_close", "a", -1);
          close.level = child.level;
          parts.push(close);
          start = match.index + path.length;
        }
        if (!parts.length) return [child];
        appendText(child.content.slice(start), child.level);
        return parts;
      });
    }
  });
  md.core.ruler.after("paths", "links", ({ env, tokens }) => {
    const links = env.links as FileLinks | undefined;
    for (const token of tokens) {
      if (!token.children) continue;
      let dropping = false;
      token.children = token.children.filter((child) => {
        if (child.type === "link_close") return !dropping;
        if (child.type !== "link_open") return true;
        const attrs = linkAttributes(String(child.attrGet("href")), links);
        dropping = !attrs;
        if (attrs) for (const [name, value] of Object.entries(attrs)) child.attrSet(name, value);
        return !dropping;
      });
    }
  });
  md.core.ruler.push("heading_ids", ({ tokens }) => {
    const slugger = new GithubSlugger();
    for (const [i, token] of tokens.entries()) {
      if (token.type !== "heading_open") continue;
      const text = tokens[i + 1]
        .children!.filter((child) => child.type === "text" || child.type === "code_inline")
        .map((child) => child.content)
        .join("");
      const id = slugger.slug(text);
      if (id) token.attrSet("data-ox-heading", id);
    }
  });
  md.core.ruler.after("inline", "reasoning_summary", ({ env, tokens }) => {
    if (!env.reasoning || tokens[0]?.type !== "paragraph_open") return;
    const boundary = tokens[1].children?.find((t) => t.type === "softbreak" || t.type === "hardbreak");
    if (boundary) boundary.type = "summary_break";
  });
  md.renderer.rules.summary_break = () => '<span class="reasoning-break">\n</span>';
  return md;
}
const reply = parser(false);
const prompt = parser(true);

// This object goes directly to React's HTML sink. Only the parser constructs it.
export type Html = { readonly __html: string };
type MarkdownSource = { readonly kind: "prompt" | "reply" | "reasoning"; readonly text: string };
const finished = new WeakMap<MarkdownSource, { links?: FileLinks; html: Html }>();
export function renderRow(row: MarkdownSource, links?: FileLinks): Html {
  const cached = finished.get(row);
  if (cached && sameFileLinks(cached.links, links)) return cached.html;
  const rendered = {
    __html: (row.kind === "prompt" ? prompt : reply).render(row.text, { links, reasoning: row.kind === "reasoning" }),
  };
  finished.set(row, { links, html: rendered });
  return rendered;
}

export function renderReply(text: string, links?: FileLinks): Html {
  return { __html: reply.render(text, { links }) };
}

export type Block = { readonly start: number; readonly html: Html };
export type Preview = {
  readonly stable: readonly Block[];
  readonly open: readonly Block[];
  readonly offset: number;
  readonly fences: ReadonlyMap<string, string>;
};

export function previewMarkdown(source: string, links?: FileLinks, previous?: Preview): Preview {
  const offset = previous?.offset ?? 0;
  const stable = previous?.stable ?? [];
  const suffix = source.slice(offset);
  const env: Env = { links };
  const tokens = reply.parse(suffix, env);
  const lines = [offset];
  for (const end of suffix.matchAll(/\r\n|[\n\r]/g)) lines.push(offset + end.index + end[0].length);

  const fences = new Map<string, string>();
  const options = {
    ...reply.options,
    highlight(code: string, language: string) {
      const key = `${language}\n${code}`;
      const html = fences.get(key) ?? previous?.fences.get(key) ?? highlightCode(code, language);
      fences.set(key, html);
      return html;
    },
  };
  const blocks: Block[] = [];
  let freeze = 0;
  for (let i = 0; i < tokens.length; ) {
    const begin = i++;
    while (i < tokens.length && !(tokens[i].level === 0 && tokens[i].map)) i++;
    const line = tokens[begin].map![0];
    // A table's delimiter line, not just its header, establishes its boundary.
    // Until the opening syntax is complete, it may join the previous block.
    const openingLines = tokens[begin].type === "table_open" ? 2 : 1;
    if (!env.references && line + openingLines < lines.length) freeze = blocks.length;
    blocks.push({
      start: lines[line],
      html: { __html: reply.renderer.render(tokens.slice(begin, i), options, env) },
    });
  }
  return {
    stable: freeze ? [...stable, ...blocks.slice(0, freeze)] : stable,
    open: blocks.slice(freeze),
    offset: freeze ? blocks[freeze].start : offset,
    fences,
  };
}
