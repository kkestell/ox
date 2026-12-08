import { createEffect } from "solid-js";
import { chat, incremental } from "./markdownIt";

function nodes(html: string) {
  const template = document.createElement("template");
  template.innerHTML = html;
  return template.content;
}

// Markdown renders transcript text with its line breaks kept. Text that grows
// is rendered block by block: only its unfinished last block is replaced.
export function Markdown(props: { text: string }) {
  const render = incremental(chat);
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
