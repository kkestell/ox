import assert from "node:assert/strict";
import { test } from "node:test";
import { dropped, newChat, outgoing, pendingPrompt, reconcile, restore, sendable, take, taken } from "./src/chat.ts";

const image = (id) => ({ id, data: new Uint8Array([1]) });

test("take moves the draft and images to outgoing and clears a previous sent prompt", () => {
  const chat = newChat();
  chat.images = [image("first")];
  chat.sent = { messageId: "old", prompt: { id: "old", text: "Old", images: [] } };
  const prompt = take(chat, "Hello", "local");
  assert.deepEqual(prompt, { id: "local", text: "Hello", images: [image("first")] });
  assert.deepEqual(chat.images, []);
  assert.equal(outgoing(chat), undefined);
  chat.request = { kind: "send", prompt };
  assert.equal(outgoing(chat), prompt);
});

test("restore puts text and images before what was added since", () => {
  const chat = newChat();
  chat.images = [image("first")];
  const prompt = take(chat, "First", "local");
  chat.images = [image("second")];
  assert.equal(restore(chat, prompt, "Second"), "First\nSecond");
  assert.deepEqual(chat.images, [image("first"), image("second")]);
  assert.equal(restore(newChat(), prompt, ""), "First");
});

test("blank drafts need images to be sendable", () => {
  const chat = newChat();
  for (const text of ["", " ", "\n\t ", "\u00a0"]) assert.equal(sendable(chat, text), false);
  assert.equal(sendable(chat, " a "), true);
  chat.images = [image("first")];
  assert.equal(sendable(chat, " \n"), true);
});

test("pending follows the request then the accepted message ID", () => {
  const chat = newChat();
  const prompt = take(chat, "Go", "local");
  chat.request = { kind: "send", prompt };
  assert.equal(pendingPrompt(chat, []), prompt);
  assert.equal(pendingPrompt(chat, ["other"]), undefined);
  assert.equal(pendingPrompt(chat, ["m"]), undefined);
  chat.request = undefined;
  chat.sent = { messageId: "m", prompt };
  assert.equal(pendingPrompt(chat, []), prompt);
  assert.equal(pendingPrompt(chat, ["other"]), prompt);
  assert.equal(pendingPrompt(chat, ["m"]), undefined);
});

test("only a matching taken or dropped message settles a sent prompt", () => {
  const chat = newChat();
  const prompt = take(chat, "Go", "local");
  chat.sent = { messageId: "m", prompt };
  taken(chat, "other");
  assert.equal(dropped(chat, "other", "draft"), "draft");
  assert.equal(outgoing(chat), prompt);
  assert.equal(dropped(chat, "m", "draft"), "Go\ndraft");
  assert.equal(outgoing(chat), undefined);
});

test("a snapshot reconciles queued, taken and dropped prompts", () => {
  for (const outcome of ["queued", "taken", "dropped"]) {
    const chat = newChat();
    const prompt = take(chat, "Go", "local");
    chat.sent = { messageId: "m", prompt };
    const ids = (kind) => new Set(kind === outcome ? ["m"] : []);
    assert.equal(reconcile(chat, ids("queued"), ids("taken"), "next"), outcome === "dropped" ? "Go\nnext" : "next");
    assert.equal(outgoing(chat), outcome === "queued" ? prompt : undefined);
  }
});
