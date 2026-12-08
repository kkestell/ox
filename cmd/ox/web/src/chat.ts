// The page's side of one session's chat, the port of OxKit's Chat.swift. Its
// functions change a Chat in place, so they write through a store's draft as
// well as a plain value. The unsent text lives apart from the chat, so typing
// redraws only what reads it; each function that moves the prompt takes and
// returns it.

import type { FormDraft } from "./approval";
import type { Attachment } from "./attachment";
import type { SettingsPatch } from "./protocol";

// Outgoing is the prompt the page has taken from the composer, with its local
// identity, text, and images.
export type Outgoing = { id: string; text: string; images: Attachment[] };

// Sent is a prompt oxd accepted, until the harness takes or drops it.
export type Sent = { messageId: string; prompt: Outgoing };

// ChatRequest is the one request the page has in flight for a session. A send,
// a configuration, a Stop, and a draft's creation exclude one another, so oxd
// receives them in the order the user made them.
export type ChatRequest =
  | { kind: "send"; prompt: Outgoing; before?: string }
  | { kind: "create"; prompt: Outgoing }
  | { kind: "configure"; patch: SettingsPatch }
  | { kind: "interrupt" };

// ApprovalDraft is an approval's unsent answer: the reply typed on a
// permission card, or a form's answers.
export type ApprovalDraft = { reply: string; form: FormDraft };

export type Chat = {
  images: Attachment[];
  request?: ChatRequest;
  sent?: Sent;
  // error is the last request's error, or why images were not attached.
  error?: string;
  // drafts are the unsent answers to approvals, by approval ID.
  drafts: Record<string, ApprovalDraft>;
  // answering holds each sent answer, whose approval stays hidden, until oxd
  // ends the approval or refuses the answer, or the connection drops.
  answering: Record<string, "sending" | "accepted">;
};

export const newChat = (): Chat => ({ images: [], drafts: {}, answering: {} });

// outgoing is the prompt in a send or creation, or the one oxd accepted.
export function outgoing(chat: Chat): Outgoing | undefined {
  const r = chat.request;
  return r?.kind === "send" || r?.kind === "create" ? r.prompt : chat.sent?.prompt;
}

// pending is the change in flight, if the request is a configuration.
export const pending = (chat: Chat) => (chat.request?.kind === "configure" ? chat.request.patch : undefined);

// sendable is whether draft holds more than whitespace or the chat an image.
export const sendable = (chat: Chat, draft: string) => chat.images.length > 0 || draft.trim() !== "";

// take moves draft and the images into a new outgoing prompt. The caller
// clears the draft.
export function take(chat: Chat, draft: string, id: string = crypto.randomUUID()): Outgoing {
  const prompt = { id, text: draft, images: chat.images };
  chat.sent = undefined;
  chat.images = [];
  return prompt;
}

// restore returns a prompt's images to the chat and its text to the draft it
// returns, ahead of anything typed or attached since.
export function restore(chat: Chat, prompt: Outgoing, draft: string): string {
  chat.images = [...prompt.images, ...chat.images];
  return draft === "" ? prompt.text : `${prompt.text}\n${draft}`;
}

export function taken(chat: Chat, messageId: string | undefined) {
  if (chat.sent && chat.sent.messageId === messageId) chat.sent = undefined;
}

// dropped returns the sent prompt to the draft when oxd dropped it.
export function dropped(chat: Chat, messageId: string | undefined, draft: string): string {
  const sent = chat.sent;
  if (!sent || sent.messageId !== messageId) return draft;
  chat.sent = undefined;
  return restore(chat, sent.prompt, draft);
}

// reconcile settles the sent prompt by what a snapshot shows: queued keeps it,
// taken ends it, and absent means oxd dropped it, which restores it to the
// draft.
export function reconcile(chat: Chat, queued: Set<string>, takenIds: Set<string>, draft: string): string {
  const sent = chat.sent;
  if (!sent || queued.has(sent.messageId)) return draft;
  if (takenIds.has(sent.messageId)) {
    chat.sent = undefined;
    return draft;
  }
  return dropped(chat, sent.messageId, draft);
}

// pendingPrompt is the prompt the transcript shows as pending. While a send is
// in flight, a queued input is either this prompt or an input that got there
// first, in which case oxd refuses this send.
export function pendingPrompt(
  chat: Chat,
  queued: (string | undefined)[],
  lastUserPrompt?: string,
): Outgoing | undefined {
  const r = chat.request;
  if (r?.kind === "send") return queued.length === 0 && r.before === lastUserPrompt ? r.prompt : undefined;
  if (r?.kind === "create") return queued.length === 0 ? r.prompt : undefined;
  const sent = chat.sent;
  return sent && !queued.includes(sent.messageId) ? sent.prompt : undefined;
}
