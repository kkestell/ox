import MarkdownIt, { type Env } from "markdown-it";

// renderer renders Markdown with raw HTML escaped and images disabled, so the
// rendered HTML holds only the tags markdown-it emits and loads nothing. With
// breaks, a single line break shows as one, as it was typed.
function renderer(breaks: boolean) {
  const md = new MarkdownIt({ html: false, linkify: true, breaks }).disable("image");
  // Links open in a new tab so following one leaves the page, and its unsent
  // text, in place.
  md.renderer.rules.link_open = (tokens, i, options, _env, self) => {
    tokens[i].attrSet("target", "_blank");
    tokens[i].attrSet("rel", "noopener noreferrer");
    return self.renderToken(tokens, i, options);
  };
  return md;
}

export const chat = renderer(true);
export const file = renderer(false);

// Update says how to bring the rendered HTML up to date: empty it when reset,
// append `appended` for good, and replace what the previous update's `tail`
// added with this `tail`.
export type Update = { reset: boolean; appended: string; tail: string };

// offsetOfLine is the offset where the text's zero-based line starts.
function offsetOfLine(text: string, line: number) {
  const breaks = /\r\n?|\n/g;
  let offset = 0;
  for (let i = 0; i < line; i++) {
    breaks.exec(text);
    offset = breaks.lastIndex;
  }
  return offset;
}

// incremental renders text that grows, so each update parses only its
// unfinished last block. A block that starts on a complete line closes every
// block before it, and a closed top-level block never reopens, so those blocks
// settle and are never parsed again. The output always equals a whole-text
// render.
export function incremental(md: ReturnType<typeof renderer>) {
  let settled = 0; // offset in the text where the unsettled blocks start
  let previous = "";
  // A reference definition changes how text before it renders, so a text that
  // has one renders whole.
  let whole = false;
  return {
    update(text: string): Update {
      let reset = false;
      if (!text.startsWith(previous)) {
        settled = 0;
        whole = false;
        reset = true;
      }
      previous = text;
      if (whole) return { reset, appended: "", tail: md.render(text) };

      const env: Env = {};
      const slice = text.slice(settled);
      const tokens = md.parse(slice, env);
      if (env.references) {
        whole = true;
        return { reset: true, appended: "", tail: md.render(text) };
      }
      // Each top-level block starts at a token that is not a closing token.
      const starts: number[] = [];
      tokens.forEach((token, i) => {
        if (token.level === 0 && token.nesting >= 0) starts.push(i);
      });
      const last = starts[starts.length - 1];
      let appended = "";
      if (starts.length > 1) {
        const line = tokens[last].map?.[0] ?? 0;
        const offset = offsetOfLine(slice, line);
        if (/[\r\n]/.test(slice.slice(offset))) {
          appended = md.renderer.render(tokens.slice(0, last), md.options, env);
          settled += offset;
          tokens.splice(0, last);
        }
      }
      return { reset, appended, tail: md.renderer.render(tokens, md.options, env) };
    },
  };
}
