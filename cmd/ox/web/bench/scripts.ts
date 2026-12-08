// Scripts are the benchmark's streams: deterministic lists of the updates the
// fake harness's "play" input publishes, shaped like Claude's output. Each
// kind streams about 250 updates, so one kind costs the same work at every
// rate.

export type Update =
  | { type: "text_delta"; text: string }
  | { type: "tool_use"; tool_use_id: string; tool_name: string; input: Record<string, unknown> }
  | { type: "tool_result"; tool_use_id: string; result: { text: string; is_error: boolean } };

export type Kind = "prose" | "list" | "table" | "code" | "tools";

// end is the text of a stream's last update, and historyEnd a history's, which
// the page waits to show.
export const end = "Benchmark stream complete.";
export const historyEnd = "Benchmark history complete.";

// random is a seeded generator, so every run streams the same text.
function random(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const vocabulary = (
  "the daemon session update store render stream reply transcript prompt harness tool result each " +
  "row page client reads writes applies keeps shows a an of to in for with from that which when " +
  "while before after state change frame batch layout scroll sidebar workspace message order queue " +
  "approval request config model effort context window token connection relay socket event"
).split(" ");

function words(next: () => number, count: number) {
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    let word = vocabulary[Math.floor(next() * vocabulary.length)];
    const style = next();
    if (style < 0.03) word = `\`${word}\``;
    else if (style < 0.05) word = `**${word}**`;
    out.push(word);
  }
  const text = out.join(" ");
  return `${text[0].toUpperCase()}${text.slice(1)}`;
}

function paragraph(next: () => number) {
  const sentences: string[] = [];
  const count = 3 + Math.floor(next() * 4);
  for (let i = 0; i < count; i++) sentences.push(`${words(next, 6 + Math.floor(next() * 12))}.`);
  return sentences.join(" ");
}

// deltas cuts text into fragments of one to six words, as a model streams.
function deltas(next: () => number, text: string): Update[] {
  const pieces = text.split(/(?<= )/);
  const out: Update[] = [];
  for (let i = 0; i < pieces.length; ) {
    const n = 1 + Math.floor(next() * 6);
    out.push({ type: "text_delta", text: pieces.slice(i, i + n).join("") });
    i += n;
  }
  return out;
}

function prose(next: () => number) {
  const out: string[] = [];
  while (out.join("").split(" ").length < 900) out.push(`${paragraph(next)}\n\n`);
  return out.join("");
}

// list is headed sections, each a short paragraph and a list with nested
// items, as Claude summarizes.
function list(next: () => number) {
  let text = "";
  while (text.split(" ").length < 900) {
    text += `## ${words(next, 3)}\n\n${paragraph(next)}\n\n`;
    const items = 5 + Math.floor(next() * 6);
    for (let i = 0; i < items; i++) {
      text += `- ${words(next, 6 + Math.floor(next() * 10))}\n`;
      if (next() < 0.3) text += `  - ${words(next, 5 + Math.floor(next() * 6))}\n`;
    }
    text += "\n";
  }
  return text;
}

// table streams a table one cell at a time.
function table(next: () => number): Update[] {
  const out: Update[] = deltas(next, `${paragraph(next)}\n\n`);
  out.push({ type: "text_delta", text: "| File | Change | Lines | Notes |\n| --- | --- | ---: | --- |\n" });
  while (out.length < 245) {
    const cells = [
      `\`src/${vocabulary[Math.floor(next() * 20)]}.ts\``,
      words(next, 2 + Math.floor(next() * 3)),
      String(Math.floor(next() * 400)),
      words(next, 4 + Math.floor(next() * 8)),
    ];
    cells.forEach((cell, i) => {
      out.push({ type: "text_delta", text: `${i === 0 ? "| " : ""}${cell} | ${i === 3 ? "\n" : ""}` });
    });
  }
  return out;
}

const codeLines = [
  "export function apply(session: Session, update: Update) {",
  "  switch (update.type) {",
  '    case "text_delta": {',
  "      const last = session.entries.at(-1);",
  '      if (last?.kind === "reply") last.text += update.text;',
  '      else session.entries.push({ kind: "reply", text: update.text });',
  "      break;",
  "    }",
  "    // A tool result settles the call with the same ID.",
  '    case "tool_result": {',
  "      const tool = session.entries.findLast((e) => e.id === update.tool_use_id);",
  "      if (tool) tool.result = { ...update.result, images: update.images };",
  "      break;",
  "    }",
  "  }",
  "}",
  "",
];

// code streams a TypeScript block of about 120 lines, two fragments a line.
function code(next: () => number): Update[] {
  const out: Update[] = deltas(next, `${paragraph(next)}\n\n`);
  out.push({ type: "text_delta", text: "```ts\n" });
  for (let i = 0; out.length < 245; i++) {
    const line = codeLines[i % codeLines.length].replaceAll("apply", `apply${Math.floor(i / codeLines.length)}`);
    const cut = Math.floor(line.length / 2);
    if (cut > 0) out.push({ type: "text_delta", text: line.slice(0, cut) });
    out.push({ type: "text_delta", text: `${line.slice(cut)}\n` });
  }
  out.push({ type: "text_delta", text: "```\n\n" });
  return out;
}

// toolCall is a call of one of Claude's common tools and its result.
function toolCall(next: () => number, id: string): Update[] {
  const file = `src/${vocabulary[Math.floor(next() * 20)]}.ts`;
  const output = Array.from({ length: 8 + Math.floor(next() * 24) }, (_, i) => `${i + 1}\t${words(next, 8)}`).join(
    "\n",
  );
  const calls: [string, Record<string, unknown>][] = [
    ["Read", { file_path: `/Users/sam/Developer/ox/${file}` }],
    ["Bash", { command: `go test ./internal/${vocabulary[Math.floor(next() * 20)]}/...`, description: "Run tests" }],
    ["Grep", { pattern: words(next, 2), path: "src", output_mode: "content" }],
    ["Edit", { file_path: `/Users/sam/Developer/ox/${file}`, old_string: words(next, 6), new_string: words(next, 7) }],
  ];
  const [name, input] = calls[Math.floor(next() * calls.length)];
  return [
    { type: "tool_use", tool_use_id: id, tool_name: name, input },
    { type: "tool_result", tool_use_id: id, result: { text: output, is_error: false } },
  ];
}

function tools(next: () => number, prefix: string): Update[] {
  const out: Update[] = [];
  for (let i = 0; out.length < 245; i++) {
    out.push(...deltas(next, `${words(next, 6 + Math.floor(next() * 6))}.`));
    out.push(...toolCall(next, `${prefix}-${i}`));
  }
  return out;
}

// stream is a kind's script, ending with an update whose text is end.
export function stream(kind: Kind, prefix = "stream"): Update[] {
  const next = random(kind.length * 7919);
  const body =
    kind === "prose"
      ? deltas(next, prose(next))
      : kind === "list"
        ? deltas(next, list(next))
        : kind === "table"
          ? table(next)
          : kind === "code"
            ? code(next)
            : tools(next, prefix);
  return [...body, { type: "text_delta", text: `\n\n${end}` }];
}

// history is a finished conversation of about rows transcript rows: replies,
// some with a list, table, or code block, each followed by a tool call. Each
// reply arrives in one update, as a reloaded history does.
export function history(rows: number, prefix: string): Update[] {
  const next = random(rows);
  const out: Update[] = [];
  for (let i = 0; i < rows / 2; i++) {
    let text = paragraph(next);
    const extra = next();
    if (extra < 0.1) text += `\n\n${list(next).split("\n\n").slice(0, 3).join("\n\n")}`;
    else if (extra < 0.15) text += `\n\n\`\`\`ts\n${codeLines.join("\n")}\n\`\`\``;
    else if (extra < 0.2) text += "\n\n| Name | Value |\n| --- | --- |\n| rows | 2 |\n| kind | table |";
    out.push({ type: "text_delta", text: `${text}\n\n` });
    out.push(...toolCall(next, `${prefix}-${i}`));
  }
  out.push({ type: "text_delta", text: historyEnd });
  return out;
}

export const jsonl = (updates: Update[]) => `${updates.map((u) => JSON.stringify(u)).join("\n")}\n`;
