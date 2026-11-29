import { createEffect, untrack } from "solid-js";
import { chat, file, incremental } from "./markdownIt";

function nodes(html: string) {
  const template = document.createElement("template");
  template.innerHTML = html;
  return template.content;
}

// Markdown renders transcript text with its line breaks kept, and a file's text
// with each paragraph's lines joined, as Markdown renders a document. Text that
// grows is rendered block by block: only its unfinished last block is replaced.
export function Markdown(props: { text: string; file?: boolean }) {
  const render = incremental(untrack(() => props.file) ? file : chat);
  let container!: HTMLDivElement;
  // settled is the count of container children that are final.
  let settled = 0;
  createEffect(
    () => render.update(props.text),
    ({ reset, appended, tail }) => {
      if (reset) {
        container.replaceChildren();
        settled = 0;
      }
      while (container.childNodes.length > settled) container.lastChild?.remove();
      container.append(nodes(appended));
      settled = container.childNodes.length;
      container.append(nodes(tail));
    },
  );
  return <div class="markdown" ref={container} />;
}
