// The files that agents name, and links to them. No DOM here.

/** Lines of a file, whose first is 1. */
export type Lines = { first: number; last: number };

/** A file as an agent names it, and its lines if it names some. */
export type Reference = { path: string; lines: Lines | null };

/** The absolute path of the file that each path an agent wrote names. */
export type Files = ReadonlyMap<string, string>;

/**
 * Such as `:28`, `:28:5`, `:28-40`, `#L28` or `#L28-L40`. Of several, as in
 * `:28-40,52`, the first count.
 */
const suffix =
  /(?::|#L)(\d+)(?:[-–]L?(\d+))?(?::\d+)?(?:, ?L?\d+(?:[-–]L?\d+)?)*$/;

/** What the path `text`, which can end with lines, refers to. */
function referenceOf(text: string): Reference {
  const match = suffix.exec(text);
  if (!match) return { path: text, lines: null };
  const first = Number(match[1]);
  const last = Number(match[2] ?? first);
  const lines = { first, last: Math.max(first, last) };
  return { path: text.slice(0, match.index), lines };
}

/**
 * What the code `text` in a sentence refers to, if it reads as a file: it has
 * a folder, an extension or lines.
 */
export function referenceInCode(text: string): Reference | null {
  const reference = referenceOf(text);
  const { path, lines } = reference;
  if (!/^[\p{L}\p{N}_./@+~()[\]-]*[\p{L}\p{N}_]$/u.test(path)) return null;
  return lines || /\/|\.\p{L}\w*$/u.test(path) ? reference : null;
}

/** What `href`, the target of a link that doesn't lead to the web, refers to. */
export function referenceInLink(href: string): Reference {
  let text = href;
  try {
    text = decodeURIComponent(href);
  } catch {
    // It has a percent sign of its own.
  }
  const { path, lines } = referenceOf(text);
  // A section of a Markdown file isn't part of its path.
  return { path: lines ? path : path.replace(/#.*$/, ""), lines };
}

/** The address of the file at `path`, an absolute path, and its lines. */
export function addressOf(path: string, lines: Lines | null) {
  const address = `file://${path.split("/").map(encodeURIComponent).join("/")}`;
  return lines ? `${address}#L${lines.first}-L${lines.last}` : address;
}

/** The file that `address`, one from `addressOf`, leads to. */
export function fileAt(address: string): Reference {
  const { pathname, hash } = new URL(address);
  return { path: decodeURIComponent(pathname), lines: referenceOf(hash).lines };
}
