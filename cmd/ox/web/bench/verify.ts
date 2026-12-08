import type { Page } from "@playwright/test";
import { renderMarkdown } from "../src/markdownIt.ts";
import type { Update as WireUpdate } from "../src/protocol.ts";

// Reduce the delivered script into the reference row values, independently
// of Solid's store and DOM. The pure reducer and Markdown renderer have
// fixture tests against OxKit. This test checks their browser projection.
import { apply, isBlankRow, transcriptOf } from "../src/snapshot.ts";
import { noOxTools, toolLabel, toolSummary } from "../src/toolInput.ts";
import type { Row, StreamRecord } from "./page.ts";
import type { Update } from "./scripts.ts";

function expected(updates: Update[]): Row[] {
  const t = transcriptOf();
  for (const update of updates) apply(t, { ...update, time: "" } as WireUpdate);
  return t.rows.flatMap((row): Row[] => {
    if (row.kind === "tool")
      return [
        {
          kind: "tool",
          name: toolLabel(row.tool.tool, noOxTools),
          summary: toolSummary(row.tool.tool, row.tool.input, noOxTools),
          status: row.tool.outcome,
        },
      ];
    if ((row.kind === "reply" || row.kind === "replyTail") && !isBlankRow(row))
      return [{ kind: "reply", text: renderMarkdown(row.text).html }];
    return [];
  });
}

export async function verifyStream(page: Page, script: Update[], record: StreamRecord) {
  if (script.length !== record.updates.length)
    throw Error(`delivered ${record.updates.length}/${script.length} script updates`);
  for (const [i, u] of script.entries()) {
    const got = record.updates[i];
    for (const [key, value] of Object.entries(u)) {
      // JSON object order is not a wire-level guarantee.
      const canonical = (v: unknown): string =>
        typeof v === "object" && v !== null
          ? JSON.stringify(
              Object.entries(v)
                .sort(([a], [b]) => a.localeCompare(b))
                .map(([k, v]) => [k, canonical(v)]),
            )
          : JSON.stringify(v);
      if (canonical(got[key as keyof typeof got]) !== canonical(value))
        throw Error(`delivered update ${i} differs: ${key}`);
    }
  }
  async function check(candidates: Row[][], actual: Row[], complete: boolean) {
    const matched = await page.evaluate(
      ({ candidates, actual, complete }) => {
        const normalize = (s: string) => s.replace(/\s+/g, " ").trim();
        return candidates.some((rows) => {
          if (!actual.length || actual.length > rows.length || (complete && rows.length !== actual.length))
            return false;
          return rows.slice(-actual.length).every((row, i) => {
            const got = actual[i];
            if (row.kind === "reply" && got.kind === "reply") {
              const template = document.createElement("template");
              template.innerHTML = row.text;
              return normalize(template.content.textContent ?? "") === normalize(got.text);
            }
            return (
              row.kind === "tool" &&
              got.kind === "tool" &&
              row.name === got.name &&
              normalize(row.summary) === normalize(got.summary) &&
              row.status === got.status
            );
          });
        });
      },
      { candidates, actual, complete },
    );
    return matched;
  }
  for (const checkpoint of record.checkpoints) {
    const candidates = Array.from({ length: checkpoint.through - checkpoint.from + 1 }, (_, i) =>
      expected(script.slice(0, checkpoint.from + i)),
    );
    if (!(await check(candidates, checkpoint.rows, checkpoint.complete)))
      throw Error(
        `transcript differs at checkpoint ${checkpoint.from}–${checkpoint.through} (actual rows ${checkpoint.rows.length}, expected ${candidates[0].length})`,
      );
  }
  // Verify the full turn, including rows the window evicted, after timing.
  const log = page.getByRole("log", { name: "Transcript" });
  const current = await page.evaluate(() => window.bench.rows());
  if (!current.complete) {
    await log.hover();
    await page.mouse.wheel(0, -1000000);
    await log.getByRole("article", { name: "Prompt" }).last().waitFor({ state: "attached" });
  }
  const full = await page.evaluate(() => window.bench.rows());
  if (!full.complete || !(await check([expected(script)], full.rows, true)))
    throw Error("the full turn differs after earlier history is laid out");
}
