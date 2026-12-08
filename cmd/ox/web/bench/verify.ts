import type { Page } from "@playwright/test";
import MarkdownIt from "markdown-it";
import type { Row, StreamRecord } from "./page.ts";
import type { Update } from "./scripts.ts";

const markdown = new MarkdownIt({ html: false, linkify: true, breaks: true }).disable("image");

// Derive the expected output from the script, independently of the client.
// Whole Markdown renders are compared to the incremental renderer's text.
function expected(updates: Update[]): Row[] {
  const rows: Row[] = [];
  const tools = new Map<string, Extract<Row, { kind: "tool" }>>();
  for (const u of updates) {
    if (u.type === "text_delta") {
      const last = rows.at(-1);
      if (last?.kind === "reply") last.text += u.text;
      else rows.push({ kind: "reply", text: u.text });
    } else if (u.type === "tool_use") {
      const row = {
        kind: "tool" as const,
        name: u.tool_name,
        input: JSON.stringify(u.input, null, 2),
        result: "",
        status: "running",
      };
      tools.set(u.tool_use_id, row);
      rows.push(row);
    } else {
      const row = tools.get(u.tool_use_id);
      if (!row) throw Error("tool result missing call");
      row.result = u.result.text;
      row.status = u.result.is_error ? "failed" : "done";
    }
  }
  return rows.map((r) => (r.kind === "reply" ? { ...r, text: markdown.render(r.text) } : r));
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
  for (const checkpoint of record.checkpoints) {
    const candidates = Array.from({ length: checkpoint.through - checkpoint.from + 1 }, (_, i) =>
      expected(script.slice(0, checkpoint.from + i)),
    );
    const matched = await page.evaluate(
      ({ candidates, actual }) => {
        const normalize = (s: string) => s.replace(/\s+/g, " ").trim();
        return candidates.some(
          (rows) =>
            rows.length === actual.length &&
            rows.every((row, i) => {
              const got = actual[i];
              if (row.kind === "reply" && got.kind === "reply") {
                const template = document.createElement("template");
                template.innerHTML = row.text;
                return normalize(template.content.textContent ?? "") === normalize(got.text);
              }
              if (row.kind === "tool" && got.kind === "tool") {
                const canonical = (s: string) => {
                  try {
                    return JSON.stringify(Object.entries(JSON.parse(s)).sort(([a], [b]) => a.localeCompare(b)));
                  } catch {
                    return s;
                  }
                };
                return (
                  row.name === got.name &&
                  row.status === got.status &&
                  row.result === got.result &&
                  canonical(row.input) === canonical(got.input)
                );
              }
              return false;
            }),
        );
      },
      { candidates, actual: checkpoint.rows },
    );
    if (!matched)
      throw Error(
        `transcript differs at checkpoint ${checkpoint.from}–${checkpoint.through} (actual rows ${checkpoint.rows.length}, expected ${candidates[0].length})`,
      );
  }
}
