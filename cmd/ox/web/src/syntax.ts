import type { LanguageFn, Mode } from "highlight.js";
import hljs from "highlight.js/lib/core";
import bash from "highlight.js/lib/languages/bash";
import c from "highlight.js/lib/languages/c";
import cpp from "highlight.js/lib/languages/cpp";
import css from "highlight.js/lib/languages/css";
import go from "highlight.js/lib/languages/go";
import ini from "highlight.js/lib/languages/ini";
import java from "highlight.js/lib/languages/java";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import markdown from "highlight.js/lib/languages/markdown";
import python from "highlight.js/lib/languages/python";
import ruby from "highlight.js/lib/languages/ruby";
import rust from "highlight.js/lib/languages/rust";
import swift from "highlight.js/lib/languages/swift";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";

// Keep lexical boundaries (notably comments and strings) in the language grammars.
// These modes name constructs the stock grammars otherwise leave as plain text.
const operator = { scope: "operator", match: /[+*%!=<>&|?^-]+/ };
function withScopes(language: LanguageFn, ...modes: Mode[]): LanguageFn {
  return (api) => {
    const grammar = language(api);
    grammar.contains.unshift(...modes);
    return grammar;
  };
}
// Let the JS value grammar recognize regex literals, arrow functions, and JSX.
const jsOperator = { scope: "operator", match: /(?:={1,3}|\?\??|\||&&|\+|-)(?![=>]|\s*[/(<])/ };
for (const [name, grammar] of Object.entries({
  swift: withScopes(swift, { match: [/\b(?:let|var)/, /\s+/, /\w+/], scope: { 1: "keyword", 3: "property" } }),
  go: withScopes(
    go,
    { scope: "keyword", match: /\bfunc(?=\s*\()/ },
    { scope: "type", match: /(?<=\*)[A-Z]\w*|\b\w+\.[A-Z]\w*\b(?!\()/ },
    { scope: "title.function", match: /(?<=\.)\w+(?=\()|\b[A-Z]\w*(?=\()/ },
    { scope: "property", match: /(?<=\.)\w+/ },
    operator,
  ),
  python: (api) => {
    const grammar = python(api);
    const { keyword } = grammar.keywords as { keyword: string[] };
    grammar.contains.push(operator, { scope: "title.function", match: /\b[a-zA-Z_]\w*(?=\()/, keywords: keyword });
    return grammar;
  },
  javascript: withScopes(javascript, jsOperator),
  typescript: withScopes(typescript, jsOperator),
  json: (api) => ({ ...json(api), classNameAliases: { attr: "string", keyword: "literal" } }),
  bash: (api) => ({ ...bash(api), classNameAliases: { built_in: "title.function" } }),
  rust,
  c,
  cpp,
  xml,
  css,
  ruby,
  java,
  yaml,
  ini,
  markdown,
} satisfies Record<string, LanguageFn>)) {
  hljs.registerLanguage(name, grammar);
}

export function highlightCode(code: string, language: string): string {
  return hljs.getLanguage(language) ? hljs.highlight(code, { language, ignoreIllegals: true }).value : "";
}
