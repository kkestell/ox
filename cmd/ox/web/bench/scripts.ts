import type { Notifications } from "../src/protocol.ts";
import type { Scene } from "../tests/oxd.ts";

export const sessionId = "Profile";
export const messageId = "profile-live";
export const turns = 1000;
export const fragments = 240;
export const rate = 40;
export const checkpointEvery = 30;
export const historyUpdates = turns * 5;
export const historyRows = turns * 3;
export const historyMarker = (turn: number) => `History passage ${turn} complete.`;
export const prompt = "Profile the next passage.";
export const heading = "Measured reply";

export type TextFragment = Extract<Notifications["session/update"], { type: "text_delta" | "reasoning_delta" }> & {
  type: "text_delta";
  message_id: string;
};

export const scene: Scene = {
  workspaces: [
    { name: "atlas", ago: 1200, sessions: [{ id: sessionId, label: "Transcript profile", state: "running", ago: 1 }] },
  ],
  histories: {
    [sessionId]: Array.from({ length: turns }, (_, i) => {
      const n = i + 1;
      const subject = ["relay", "scheduler", "store", "transcript"][i % 4];
      const mixed = [
        `The **${subject}** receives the current update and records the next passage. The page follows the latest reply.`,
        `- Inspect the ${subject} state\n- Record passage ${n}\n- Confirm the result`,
        `\`\`\`typescript\nconst passage = ${n};\nconst subject = "${subject}";\n\`\`\``,
        `| Passage | Component |\n| --- | --- |\n| ${n} | ${subject} |`,
      ];
      return [
        { type: "prompt", text: `Inspect passage ${n}.` },
        { type: "text", text: `${mixed.join("\n\n")}\n\n${historyMarker(n)}` },
        { type: "call", tool: "Read", input: { file_path: `passage-${n}.ts` }, result: "Inspection complete" },
        { type: "done" },
      ];
    }).flat(),
  },
};

export type Rendered = { tag: "h2" | "p" | "li" | "code"; text: string };
const expected: Rendered[] = [{ tag: "h2", text: heading }];
const chunks: string[] = [];
export const checkpoints = Array.from({ length: fragments / checkpointEvery }, (_, i) => ({
  fragment: (i + 1) * checkpointEvery,
  text: `Streaming checkpoint ${i + 1}.`,
}));

for (const [i, checkpoint] of checkpoints.entries()) {
  const pieces: string[] = [];
  const prefix = i === 0 ? `## ${heading}\n\n` : "";
  if (i === 1) {
    for (let j = 0; j < 29; j++) {
      const text = `Check the state of passage ${j + 1}.`;
      pieces.push(`- ${text}\n`);
      expected.push({ tag: "li", text });
    }
  } else if (i >= 2 && i <= 6) {
    const lines = Array.from({ length: 27 }, (_, j) => `const passage${i}_${j + 1} = ${i * 27 + j};\n`);
    pieces.push("```typescript\n", ...lines, "```\n");
    expected.push({ tag: "code", text: lines.join("") });
  } else {
    const words = Array.from({ length: 29 }, (_, j) => `Passage ${i + 1}.${j + 1} records the current state.`);
    pieces.push(...words.map((text, j) => (j === 0 ? prefix : " ") + text));
    expected.push({ tag: "p", text: words.join(" ") });
  }
  chunks.push(...pieces, `\n\n${checkpoint.text}\n\n`);
  expected.push({ tag: "p", text: checkpoint.text });
}

export const expectedReply: readonly Rendered[] = expected;
export const stream: readonly TextFragment[] = chunks.map((text) => ({
  session_id: sessionId,
  message_id: messageId,
  type: "text_delta",
  text,
}));
