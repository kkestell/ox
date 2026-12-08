import tomlQuery from "@tree-sitter-grammars/tree-sitter-toml/queries/highlights.scm?url";
import tomlWasm from "@tree-sitter-grammars/tree-sitter-toml/tree-sitter-toml.wasm?url";
import yamlQuery from "@tree-sitter-grammars/tree-sitter-yaml/queries/highlights.scm?url";
import yamlWasm from "@tree-sitter-grammars/tree-sitter-yaml/tree-sitter-yaml.wasm?url";
import bashQuery from "tree-sitter-bash/queries/highlights.scm?url";
import bashWasm from "tree-sitter-bash/tree-sitter-bash.wasm?url";
import cQuery from "tree-sitter-c/queries/highlights.scm?url";
import cWasm from "tree-sitter-c/tree-sitter-c.wasm?url";
import cppQuery from "tree-sitter-cpp/queries/highlights.scm?url";
import cppWasm from "tree-sitter-cpp/tree-sitter-cpp.wasm?url";
import cssQuery from "tree-sitter-css/queries/highlights.scm?url";
import cssWasm from "tree-sitter-css/tree-sitter-css.wasm?url";
import goQuery from "tree-sitter-go/queries/highlights.scm?url";
import goWasm from "tree-sitter-go/tree-sitter-go.wasm?url";
import htmlQuery from "tree-sitter-html/queries/highlights.scm?url";
import htmlWasm from "tree-sitter-html/tree-sitter-html.wasm?url";
import javaQuery from "tree-sitter-java/queries/highlights.scm?url";
import javaWasm from "tree-sitter-java/tree-sitter-java.wasm?url";
import javascriptQuery from "tree-sitter-javascript/queries/highlights.scm?url";
import jsxQuery from "tree-sitter-javascript/queries/highlights-jsx.scm?url";
import javascriptWasm from "tree-sitter-javascript/tree-sitter-javascript.wasm?url";
import jsonQuery from "tree-sitter-json/queries/highlights.scm?url";
import jsonWasm from "tree-sitter-json/tree-sitter-json.wasm?url";
import pythonQuery from "tree-sitter-python/queries/highlights.scm?url";
import pythonWasm from "tree-sitter-python/tree-sitter-python.wasm?url";
import rubyQuery from "tree-sitter-ruby/queries/highlights.scm?url";
import rubyWasm from "tree-sitter-ruby/tree-sitter-ruby.wasm?url";
import rustQuery from "tree-sitter-rust/queries/highlights.scm?url";
import rustWasm from "tree-sitter-rust/tree-sitter-rust.wasm?url";
import typescriptQuery from "tree-sitter-typescript/queries/highlights.scm?url";
import tsxWasm from "tree-sitter-typescript/tree-sitter-tsx.wasm?url";
import typescriptWasm from "tree-sitter-typescript/tree-sitter-typescript.wasm?url";
import { Parser } from "web-tree-sitter";
import runtime from "web-tree-sitter/tree-sitter.wasm?url";
import swiftQuery from "../grammars/swift/highlights.scm?url";
import swiftWasm from "../grammars/swift/tree-sitter-swift.wasm?url";
import type { Grammar } from "./languages";
import { Syntax } from "./syntax";

const assets: Record<Grammar, { wasm: string; queries: string[] }> = {
  bash: { wasm: bashWasm, queries: [bashQuery] },
  c: { wasm: cWasm, queries: [cQuery] },
  cpp: { wasm: cppWasm, queries: [cQuery, cppQuery] },
  css: { wasm: cssWasm, queries: [cssQuery] },
  go: { wasm: goWasm, queries: [goQuery] },
  html: { wasm: htmlWasm, queries: [htmlQuery] },
  json: { wasm: jsonWasm, queries: [jsonQuery] },
  java: { wasm: javaWasm, queries: [javaQuery] },
  javascript: { wasm: javascriptWasm, queries: [javascriptQuery, jsxQuery] },
  python: { wasm: pythonWasm, queries: [pythonQuery] },
  ruby: { wasm: rubyWasm, queries: [rubyQuery] },
  rust: { wasm: rustWasm, queries: [rustQuery] },
  swift: { wasm: swiftWasm, queries: [swiftQuery] },
  toml: { wasm: tomlWasm, queries: [tomlQuery] },
  tsx: { wasm: tsxWasm, queries: [javascriptQuery, jsxQuery, typescriptQuery] },
  typescript: { wasm: typescriptWasm, queries: [javascriptQuery, typescriptQuery] },
  yaml: { wasm: yamlWasm, queries: [yamlQuery] },
};
const ready = Parser.init({ locateFile: () => runtime } as unknown as EmscriptenModule);
const loaded = new Map<Grammar, Promise<Syntax>>();
function syntax(grammar: Grammar) {
  let pending = loaded.get(grammar);
  if (!pending) {
    const { wasm, queries } = assets[grammar];
    pending = ready.then(async () =>
      Syntax.load({
        wasm,
        query: (await Promise.all(queries.map(async (url) => (await fetch(url)).text()))).join("\n"),
      }),
    );
    loaded.set(grammar, pending);
  }
  return pending;
}
self.onmessage = async (event: MessageEvent<{ id: number; grammar: Grammar; text: string }>) => {
  const { id, grammar, text } = event.data;
  try {
    self.postMessage({ id, lines: (await syntax(grammar)).lines(text) });
  } catch (error) {
    self.postMessage({ id, error: String(error) });
  }
};
