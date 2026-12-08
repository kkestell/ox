import { type Grammar, languageOf } from "./languages";

type Reply = { id: number; lines: string[] } | { id: number; error: string };
let worker: Worker | undefined;
let failed = false;
let nextId = 0;
const pending = new Map<number, (result: string[] | undefined) => void>();
const cache = new Map<string, Promise<string[] | undefined>>();
const capacity = 64;

// Load the worker and each grammar only on demand. Completed highlights are
// reused when a completed reply is scrolled out and into the layout window.
export function highlightCode(language: string | undefined, text: string): Promise<string[] | undefined> | undefined {
  const grammar = languageOf(language);
  if (failed || !grammar || !text) return undefined;
  const key = `${grammar}\0${text}`;
  let result = cache.get(key);
  if (result) cache.delete(key);
  else result = request(grammar, text);
  cache.set(key, result);
  if (cache.size > capacity) cache.delete(cache.keys().next().value as string);
  return result;
}
function request(grammar: Grammar, text: string) {
  if (!worker) {
    worker = new Worker(new URL("./highlight.worker.ts", import.meta.url), { type: "module" });
    worker.onerror = () => {
      failed = true;
      worker?.terminate();
      for (const resolve of pending.values()) resolve(undefined);
      pending.clear();
    };
    worker.onmessage = (event: MessageEvent<Reply>) => {
      const reply = event.data;
      if ("error" in reply) console.error(reply.error);
      pending.get(reply.id)?.("lines" in reply ? reply.lines : undefined);
      pending.delete(reply.id);
    };
  }
  const id = ++nextId;
  return new Promise<string[] | undefined>((resolve) => {
    pending.set(id, resolve);
    worker?.postMessage({ id, grammar, text });
  });
}
