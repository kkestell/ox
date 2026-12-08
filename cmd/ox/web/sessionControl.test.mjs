import assert from "node:assert/strict";
import { test } from "node:test";
import { createRoot, flush } from "solid-js";
import { createSessionControl } from "./src/sessionControl.ts";

const control = (id, rpc) =>
  createSessionControl(
    id,
    rpc,
    () => undefined,
    () => undefined,
    () => true,
    () => false,
    () => false,
    async () => {},
  );

test("a draft's pending attachment finishes in its created session", async () => {
  let created;
  const creation = new Promise((resolve) => {
    created = resolve;
  });
  const [draft, disposeDraft] = createRoot((dispose) => [control("draft", () => creation), dispose]);
  const [session, disposeSession] = createRoot((dispose) => [
    control("session", () => {
      throw new Error("unexpected request");
    }),
    dispose,
  ]);
  try {
    draft.setText("first prompt");
    flush();
    const adopted = new Promise((resolve) => {
      draft.create(
        { workspace_id: "w", harness: "fake", model: "echo", effort: "", permission_mode: "manual" },
        false,
        (_, sent) => {
          session.adopt(sent, draft.composer());
          resolve();
        },
      );
    });
    let finishRead;
    const reading = draft.attach([
      {
        arrayBuffer: () =>
          new Promise((resolve) => {
            finishRead = resolve;
          }),
      },
    ]);
    created({ session_id: "session", message_id: "message" });
    await adopted;
    flush();
    disposeDraft();
    assert.equal(session.loadingImages(), true);
    assert.equal(session.images().length, 0);
    const png = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
    finishRead(png.buffer);
    await reading;
    flush();
    assert.equal(session.loadingImages(), false);
    assert.deepEqual(
      session.images().map((image) => image.data),
      [png],
    );
  } finally {
    disposeDraft();
    disposeSession();
  }
});
