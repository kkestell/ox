import DOMPurify from "dompurify";
import { type FileLinks, fileURL, linkAttributes, linkTarget } from "./files.ts";
import { parser } from "./markdown.ts";

const file = parser(false, true);
// Resolve HTML and Markdown links together, after sanitizing the document.
file.core.ruler.disable(["paths", "links"]);
file.validateLink = () => true;
file.block.ruler.before("hr", "frontmatter", (state, start, end, silent) => {
  if (start !== 0 || !state.src.startsWith("---\n")) return false;
  for (let line = start + 1; line < end; line++) {
    if (state.src.slice(state.bMarks[line], state.eMarks[line]) !== "---") continue;
    if (!silent) {
      const token = state.push("fence", "code", 0);
      token.info = "yaml";
      token.content = state.getLines(start, line + 1, 0, true);
      state.line = line + 1;
    }
    return true;
  }
  return false;
});

function imageSource(img: HTMLImageElement, dark: boolean) {
  const picture = img.parentElement;
  if (picture?.localName === "picture") {
    for (const child of picture.children) {
      if (child === img) break;
      if (child.localName !== "source") continue;
      const media = child.getAttribute("media")?.trim();
      const scheme = media?.match(/^\(\s*prefers-color-scheme\s*:\s*(light|dark)\s*\)$/i)?.[1].toLowerCase();
      const candidate = child.getAttribute("srcset")?.trim().split(/[\s,]/)[0];
      if (candidate && (!media || scheme === (dark ? "dark" : "light"))) return candidate;
    }
  }
  return img.getAttribute("src")?.trim();
}

export function renderMarkdownFile(text: string, links: FileLinks | undefined, dark: boolean) {
  // A template is inert even before sanitization: parsing a file must not fetch its resources.
  const template = document.createElement("template");
  template.innerHTML = file.render(text);
  const content =
    DOMPurify.sanitize(template.content, {
      RETURN_DOM_FRAGMENT: true,
      ALLOWED_TAGS:
        "a abbr b blockquote br caption center code dd del details div dl dt em figcaption figure h1 h2 h3 h4 h5 h6 hr i img ins kbd li mark ol p picture pre q s samp small source span strong sub summary sup table tbody td tfoot th thead tr u ul var".split(
          " ",
        ),
      ALLOWED_ATTR:
        "align alt class colspan data-ox-heading dir height href media open rowspan src srcset start title width".split(
          " ",
        ),
      ALLOW_DATA_ATTR: false,
      ALLOW_ARIA_ATTR: false,
    }) ?? document.createDocumentFragment();
  for (const anchor of content.querySelectorAll("a")) {
    const attrs = linkAttributes(anchor.getAttribute("href") ?? "", links);
    if (attrs) for (const [name, value] of Object.entries(attrs)) anchor.setAttribute(name, value);
    else anchor.replaceWith(...anchor.childNodes);
  }

  const images = new Map<HTMLImageElement, string>();
  for (const img of content.querySelectorAll("img")) {
    const path = imageSource(img, dark);
    img.removeAttribute("src");
    img.removeAttribute("srcset");
    const target = path && !fileURL(path) && !/^(?:\/|%2f|\\)/i.test(path) && linkTarget(path, links);
    if (target && target.kind === "file") images.set(img, target.path);
    else img.replaceWith(img.alt);
  }
  for (const source of content.querySelectorAll("source")) source.remove();
  return { content, images };
}
