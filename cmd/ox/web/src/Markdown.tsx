import { createEffect, onCleanup } from "solid-js";
import { highlightCode } from "./highlight";
import { type Code, renderMarkdown } from "./markdownIt";

// A changed block can contain an endpoint of a selection. Preserve its
// text offset, including when highlighting replaces it with colored spans.
function replaceHtml(element: Element, html: string) {
  const selection = document.getSelection();
  const offset = (node: Node | null, position: number) => {
    if (!node || !element.contains(node)) return undefined;
    const range = document.createRange();
    range.selectNodeContents(element);
    range.setEnd(node, position);
    return range.toString().length;
  };
  const anchor = selection && !selection.isCollapsed ? offset(selection.anchorNode, selection.anchorOffset) : undefined;
  const focus = selection && !selection.isCollapsed ? offset(selection.focusNode, selection.focusOffset) : undefined;
  const outsideAnchor = selection?.anchorNode;
  const outsideFocus = selection?.focusNode;
  const outsideAnchorOffset = selection?.anchorOffset ?? 0;
  const outsideFocusOffset = selection?.focusOffset ?? 0;
  element.innerHTML = html;
  if (!selection || (anchor === undefined && focus === undefined)) return;
  const point = (index: number): [Node, number] => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      const length = node.textContent?.length ?? 0;
      if (index <= length) return [node, index];
      index -= length;
    }
    return [element, element.childNodes.length];
  };
  const a = anchor === undefined ? ([outsideAnchor, outsideAnchorOffset] as const) : point(anchor);
  const f = focus === undefined ? ([outsideFocus, outsideFocusOffset] as const) : point(focus);
  if (a[0]?.isConnected && f[0]?.isConnected) selection.setBaseAndExtent(a[0], a[1], f[0], f[1]);
}

// Each row owns its Markdown DOM. Color code off the main thread, replacing
// only the corresponding code element when colors arrive.
function createMarkdownRenderer(text: () => string) {
  let container!: HTMLDivElement;
  let current: Code[] = [];
  let busy = false;
  let disposed = false;
  let colors = new Map<string, string>();
  const key = (code: Code) => `${code.language}\0${code.code}`;
  async function color() {
    if (busy || disposed) return;
    busy = true;
    const codes = current;
    await Promise.all(
      codes.map(async (code, i) => {
        if (colors.has(key(code))) return;
        const pending = highlightCode(code.language, code.code);
        if (!pending) return;
        const lines = await pending;
        if (!lines || disposed || key(current[i] ?? { code: "" }) !== key(code)) return;
        const html = lines.join("\n");
        colors.set(key(code), html);
        const element = container.querySelector(`[data-code="${i}"]`);
        if (element) replaceHtml(element, html);
      }),
    );
    busy = false;
    if (codes !== current) void color();
  }
  createEffect(
    () => renderMarkdown(text(), (code) => colors.get(key(code))),
    (result) => {
      replaceHtml(container, result.html);
      current = result.codes;
      const keep = new Set(current.map(key));
      colors = new Map([...colors].filter(([k]) => keep.has(k)));
      void color();
    },
  );
  onCleanup(() => {
    disposed = true;
  });
  return (el: HTMLDivElement) => {
    container = el;
  };
}

export function Markdown(props: { text: string }) {
  const ref = createMarkdownRenderer(() => props.text);
  return <div class="markdown" ref={ref} />;
}
