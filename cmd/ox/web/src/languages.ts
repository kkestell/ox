const aliases = {
  bash: "bash sh zsh shell shellscript",
  c: "c h",
  cpp: "cpp c++ cc cxx hpp hh hxx mm",
  css: "css",
  go: "go golang",
  html: "html htm xhtml",
  json: "json jsonc jsonl",
  java: "java",
  javascript: "javascript js jsx mjs cjs",
  python: "python py pyi",
  ruby: "ruby rb gemfile rakefile",
  rust: "rust rs",
  swift: "swift",
  toml: "toml",
  tsx: "tsx",
  typescript: "typescript ts mts cts",
  yaml: "yaml yml",
};
export type Grammar = keyof typeof aliases;
export const grammars = Object.keys(aliases) as Grammar[];
const languages = new Map(grammars.flatMap((g) => aliases[g].split(" ").map((name) => [name, g] as const)));
export const languageOf = (name?: string) => languages.get(name?.toLowerCase() ?? "");
export function languageFor(path: string) {
  const base = path.slice(path.lastIndexOf("/") + 1);
  return languageOf(base.lastIndexOf(".") > 0 ? base.slice(base.lastIndexOf(".") + 1) : base);
}
export const escapeCode = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll("\r", "&#13;");
export function fileHtml(lines: string[], text: string) {
  // The empty piece after a final newline is not a file line.
  if (text === "" || text.endsWith("\n")) lines = lines.slice(0, -1);
  return {
    html: lines
      .map((line, i) => `<span class="line">${line}${i < lines.length - 1 || text.endsWith("\n") ? "\n" : ""}</span>`)
      .join(""),
    lines: lines.length,
  };
}
