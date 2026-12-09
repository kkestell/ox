# Highlight transcript code without repeating finished work

## Goal

[Milestone 3, Markdown](../../docs/dev/web-ui/milestones/3-transcript.md#markdown). Color named code fences in the same selectable Markdown the transcript already shows. Inline images already render as escaped alt text; keep that path.

## Related code

Under `cmd/ox/web/src/`, `markdown.ts` owns both markdown-it instances, the finished-row weak cache, and `previewMarkdown`. `transcript.ts` calls the latter once per changed tail per batch. `Transcript.tsx` renders its HTML, without interpreting Markdown. The stable top-level prefix already needs no more work. But a closed fence in the *open* suffix (e.g. inside a growing list, or before a reference definition) can be rendered repeatedly, even though its language and code no longer change.

## Decisions

**Use Highlight.js core, with static imports of the required grammars.** [Open WebUI's code block](https://github.com/open-webui/open-webui/blob/v0.14.0/src/lib/components/chat/Messages/CodeBlock.svelte) and [VS Code's Markdown preview](https://github.com/microsoft/vscode/blob/1.149.1/extensions/markdown-language-features/src/markdownEngine.ts) use Highlight.js and select the language explicitly. [Docusaurus](https://docusaurus.io/docs/markdown-features/code-blocks) uses Prism via `prism-react-renderer`; [VitePress](https://github.com/vuejs/vitepress/blob/v1.6.4/src/node/markdown/plugins/highlight.ts) uses Shiki while building pages. A docs build can afford work that a streaming client would pay on its UI thread.

Throwaway browser measurement, M4, headless Chromium at 4× CPU slowdown. Minified esbuild browser bundles, all 17 language labels including supporting grammars, gzip -9, no app or layout CSS. Time from code string to highlighted HTML: the 219-character TypeScript fence from `parity-code`, then the same source repeated 30 times (6,570 characters). Warm times are medians of 15 batches of three; first call is after script/engine initialization. No DOM, network or layout in these timings.

| Option | Minified / gzip | First short call | Warm short / long | Integration cost |
| --- | ---: | ---: | ---: | --- |
| Highlight.js 11.12.0 | 89 / 28 KiB | 15.5 ms | 0.30 / 4.6 ms | Synchronous escaped HTML and two GitHub stylesheets with matching scope groups. No DOM scanner or theme change work in Ox. |
| Prism 1.30.0 core + components | 50 / 17 KiB | 5.2 ms | 0.17 / 2.4 ms | Smaller and faster; load grammars in dependency order, disable its automatic page highlighter and supply a GitHub mapping for Prism scopes. |
| Shiki 4.6.1 core + Oniguruma + both GitHub themes | 2,417 / 405 KiB | 256 ms | 1.2 / 27.7 ms | TextMate grammars and genuine dual-theme output. Inlining the engine and all requested grammars costs upfront; splitting them defers bytes but adds async readiness, and default inline styles aren't Ox tokens. |

Highlight.js's extra 11 KiB gzip over Prism buys first-party GitHub scope mappings and no implicit DOM ownership. TSX is a real test of the choice: TypeScript plus the registered XML sublanguage colored both `p: Props` and `<div data-id="x">` in the same snippet; INI's TOML grammar colored `[server]`, a key and its numeric value. The `web-modules` Tree-sitter worker is a different trade: parsing and capture queries there take no UI-thread time, but source and painted output cross the worker boundary and DOM insertion is still on the UI thread. Its Swift grammar **alone** is 4,161,780 bytes (347 KiB gzip), before runtime, queries or other grammars. No need for that machinery to color a Markdown fence.

Pay the 28 KiB compressed script cost with the app rather than add async state to a synchronous Markdown renderer. Only tokenize code on demand. The first use can consume a frame, and a large *changing* fence isn't free; the measurement is not a bound. Don't impose a size cutoff, add a second scheduler, or make timing an assertion.

## Check your assumptions

1. **When code gets its colors.**
   - **Plan:** Show colors as the assistant writes the code. A long example can briefly slow an update, but the reader needn't wait until its end to read it in color.
   - **Alternative:** Show the growing example in plain text and add color once it ends. This does less work during a long reply, but even short examples start uncolored.

## Implementation plan

All `src/` and `tests/` paths below are under `cmd/ox/web/`.

1. Pin `highlight.js` 11.12.0 in `package.json` and `package-lock.json`. In a new `src/syntax.ts`, import `highlight.js/lib/core` and register `swift`, `go`, `python`, `javascript`, `typescript`, `json`, `bash`, `rust`, `c`, `cpp`, `xml`, `css`, `ruby`, `java`, `yaml`, `ini` from the individual language modules. Use the registry's case-insensitive `getLanguage`, including its aliases (`tsx`, `html`, `c++`, `toml`, `js`, `ts`, `py`, `sh`, `yml`); no duplicate language table. Export `highlightCode(code, language)`: for a registered language return `highlight(code, {language, ignoreIllegals: true}).value`; otherwise return the empty string, markdown-it's signal to escape and render as plain code. No auto-detection, CDN, DOM scan or user-supplied HTML.
2. In `src/markdown.ts`, give both parsers that `highlight` option. Use markdown-it's stock fence rule: it splits the info string, escapes attributes, wraps the result in `pre > code` and preserves the source's line breaks. Leave indented/unlabelled code, inline code, Markdown link validation and the image renderer alone. Leave the React sink and the projection unchanged.
3. Give `Preview` a fence-result map for the last pass over its suffix. During `previewMarkdown`, pass local renderer options with a `highlight` callback: for each fence look up its **language and exact code** in the current pass then the previous preview; on a miss call `highlightCode`. Keep only results encountered by this pass in the next `Preview`; don't mutate the previous map or the shared parser options. A key of the language word, newline, then code is unambiguous. This reuses a closed fence even before its top-level parent freezes, works for nested fences without another fence parser, and retains no sequence of partial revisions. The stable prefix is never visited. On row close, drop preview state as today: render the finished document once with its real reference definitions and retain the whole result in the existing `WeakMap`, not a lasting cache of fence sources.
4. In `src/tokens.css` add `--syntax-*` `light-dark()` pairs from the package's `styles/github.css` and `styles/github-dark.css` for plain code foreground and used scope groups (keyword, entity, constant, string, variable, comment, tag, etc.). In `src/Transcript.module.css` scope the package's corresponding global `.hljs-*` selectors with `:global(...)` beneath the transcript's `pre code`. Keep the upstream grouping, including nested scope overrides, but read colors from tokens and weights from existing type tokens; don't import either stylesheet or override the transcript's code-box background, padding or inline code. One span tree serves both schemes: changing the system theme is CSS work only.

## Test plan

- Extend the escaping/links case in `src/markdown.test.ts` with a known-language fence containing literal `<img ...>` and `&`, an unknown fence and an unlabelled fence. Assert the known block has marked tokens, the others remain plain, all preserve their exact code text, and no content became an element. Keep its existing escaped-alt/no-image assertions; do not add another image renderer test.
- Add a table-driven `renderRow` case there: the existing examples don't cover the language contract. One tiny, distinctive sample per milestone label, assert a meaningful lexeme is marked in each, not just a `language-*` class on `<code>`. In TSX check both the type and JSX tag name; in TOML check the table or key and value. Don't snapshot entire library HTML or assert colors.
- Extend “freezes only stable top-level blocks…” in the same file. Give its top-level fence a language; add a *closed named fence nested inside the still-open list*, then append to the list in another preview. Observe actual calls with a Vitest spy on the library's `highlight`, passing through to it: the nested source was tokenized once before and still exactly once after the suffix was revisited; its highlighted text remains present. Fragment the input so a growing named fence changes content too: its current tokens must reflect its new text before the reply ends. Retain the original assertions about reference resolution and stable identity. No spy on the Markdown parser, clock, or test-only cache controls.
- Extend the existing `tests/transcript.spec.ts` streaming/selection case with a Markdown image in the prompt (assert its alt is visible as text and no image is shown) and a named code fence arriving in the reply. Assert the visible `code` by role and complete text, including punctuation and line breaks while receiving updates; keep the existing drag endpoints adjacent. Syntax spans are a unit assertion, not a Playwright selector. For the hands-on check, inspect the small supported-code example on desktop and phone in light and dark; the three parity scenes are judged only at the milestone close.

## Documentation updates

In `docs/dev/architecture.md`, **Web client → Transcript**, name the owner of fence rendering, when an update actually tokenizes code, the preview cache lifetime and the trade for keeping it synchronous. Distinguish this from the finished-row cache. No protocol or store change.
