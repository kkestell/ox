// summarize lists the functions that spent the most time in a CPU profile,
// by their own time. "(program)" is the browser's work outside JavaScript:
// style, layout, paint, and parsing.
import { readFileSync } from "node:fs";

type Profile = {
  nodes: { id: number; callFrame: { functionName: string; url: string; lineNumber: number } }[];
  samples: number[];
  timeDeltas: number[];
};

export function summarize(path: string, top = 15) {
  const profile = JSON.parse(readFileSync(path, "utf8")) as Profile;
  const nodes = new Map(profile.nodes.map((n) => [n.id, n]));
  const self = new Map<string, number>();
  let total = 0;
  profile.samples.forEach((id, i) => {
    const { functionName, url, lineNumber } = nodes.get(id)?.callFrame ?? { functionName: "", url: "", lineNumber: 0 };
    if (functionName === "(idle)") return;
    const file = url.split("/").at(-1);
    const name = `${functionName || "(anonymous)"}${file ? ` ${file}:${lineNumber + 1}` : ""}`;
    const ms = (profile.timeDeltas[i] ?? 0) / 1000;
    self.set(name, (self.get(name) ?? 0) + ms);
    total += ms;
  });
  const lines = [...self].sort((a, b) => b[1] - a[1]).slice(0, top);
  return [
    `  busy ${total.toFixed(0)} ms`,
    ...lines.map(
      ([name, ms]) => `  ${ms.toFixed(1).padStart(8)} ms ${((100 * ms) / total).toFixed(1).padStart(5)}%  ${name}`,
    ),
  ].join("\n");
}
