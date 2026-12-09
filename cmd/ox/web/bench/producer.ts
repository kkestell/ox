import { setTimeout as delay } from "node:timers/promises";
import type { Ox } from "../tests/oxd.ts";
import { rate, stream } from "./scripts.ts";

export async function produce(oxd: Ox, source: { sends: number[]; acknowledgments: number }) {
  const start = performance.now();
  for (const [i, fragment] of stream.entries()) {
    const wait = start + (i * 1000) / rate - performance.now();
    if (wait > 0) await delay(wait);
    source.sends.push(performance.now());
    await oxd.notify("session/update", fragment);
    source.acknowledgments++;
  }
}
