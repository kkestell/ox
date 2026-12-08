import { createMemo, createSignal, createStore, snapshot as plain } from "solid-js";
import * as approval from "./approval.ts";
import { type Attachment, attach, base64 } from "./attachment.ts";
import type { Chat, ChatRequest, Outgoing } from "./chat";
import * as chat from "./chat.ts";
import { type Connection, Disconnected } from "./connection.ts";
import type { NewSessionForm } from "./newSession";
import type { ApprovalResponse, Methods, SessionState, SettingsPatch } from "./protocol";
import type { Approval, SessionSnapshot } from "./snapshot";

export type { Outgoing } from "./chat";

// Detail is what the session's pane shows: its chat, or an image it stores.
export type Detail = { kind: "chat" } | { kind: "image"; id: string; label: string };

// imageTypes are the image types a prompt takes, which the file picker offers.
export const imageTypes = ["image/png", "image/jpeg", "image/gif", "image/webp"];

// lostConnection is the error of a request the dropped connection cut off.
const lostConnection = "the connection to oxd was lost";

const isDisconnect = (e: Error) => e instanceof Disconnected;

// encode is a prompt's text and its images as base64, as oxd takes them.
const encode = (prompt: Outgoing) => ({
  text: prompt.text,
  ...(prompt.images.length ? { images: prompt.images.map(base64) } : {}),
});

// isWorking is whether a session runs a turn or waits on an approval.
export const isWorking = (state: SessionState | undefined) => state === "running" || state === "requires_action";

function reconcileChat(c: Chat, s: SessionSnapshot, text: string) {
  const queued = new Set(s.queued.map((p) => p.message_id));
  const taken = new Set(Object.keys(s.taken));
  return chat.reconcile(c, queued, taken, text);
}

// The composer state moves from a draft to its created session, including
// image reads already awaiting their files. Those reads retain this state,
// not a session ID or the draft's view.
function createComposerState() {
  const [text, setText] = createSignal("");
  const [store, setStore] = createStore<Chat>(chat.newChat());
  const [loads, setLoads] = createSignal(0);
  const edit = (change: (c: Chat) => string | undefined) => {
    let next: string | undefined;
    setStore((c) => {
      next = change(c as Chat);
    });
    if (next !== undefined) setText(next);
  };
  return { text, setText, store, edit, loads, setLoads };
}

// SessionControl is the page's side of one session or new-session draft: its
// unsent text, its Chat, and what its
// pane shows. It outlives the session's view, so leaving the view, or
// reconnecting, keeps the text, images, answers, and pane,
// and repeats no request. A draft's control moves its chat to the session's
// once oxd creates it. archived is whether the session is archived, and busy
// whether it or an ancestor has a session list request in flight.
export function createSessionControl(
  id: string | undefined,
  rpc: Connection["rpc"],
  snapshot: () => SessionSnapshot | undefined,
  state: () => SessionState | undefined,
  connected: () => boolean,
  archived: () => boolean,
  busy: () => boolean,
  unarchive: () => Promise<unknown>,
) {
  const [composer, setComposer] = createSignal(createComposerState());
  const text = () => composer().text();
  const setText = (value: string) => composer().setText(value);
  const store = () => composer().store;
  const loads = () => composer().loads();
  const edit = (change: (c: Chat) => string | undefined) => composer().edit(change);
  const [detail, setDetail] = createSignal<Detail>({ kind: "chat" });
  // scroll is where the transcript is scrolled, which a rebuilt view restores:
  // its bottom, or an offset from its top.
  const [scroll, setScroll] = createSignal<number | "bottom">("bottom");
  // free is whether the connection is up, the session is live and not
  // archived, and nothing of the session's is in flight.
  const free = () =>
    id !== undefined &&
    connected() &&
    snapshot() !== undefined &&
    !archived() &&
    !busy() &&
    store().request === undefined;
  const sendable = createMemo(() => chat.sendable(store(), text()));
  const canSend = createMemo(() => free() && snapshot()?.queued.length === 0 && sendable() && loads() === 0);
  const working = createMemo(() => isWorking(state()));
  const canStop = createMemo(() => free() && working());
  const canConfigure = free;
  // waiting are the snapshot's approvals not yet answered: those with an
  // answer in flight are hidden.
  const waiting = createMemo(() => snapshot()?.approvals.filter((a) => store().answering[a.id] === undefined) ?? []);
  const canAnswer = (a: Approval) => connected() && waiting().some((w) => w.id === a.id);
  const draftOf = (a: Approval): chat.ApprovalDraft =>
    store().drafts[a.id] ?? { reply: "", form: approval.formDraft(approval.questions(a.request)?.length ?? 0) };

  // dispatch sends the chat's one request in flight, and settles it with
  // settle's answer, or with the error oxd or the lost connection gives,
  // which returns a send's or creation's prompt to the composer.
  function dispatch<T>(request: ChatRequest, sent: Promise<T>, settle?: (result: T) => void) {
    edit((c) => {
      c.request = request;
      c.error = undefined;
      return undefined;
    });
    sent.then(
      (result) => {
        edit((c) => {
          c.request = undefined;
          return undefined;
        });
        settle?.(result);
      },
      (e: Error) =>
        edit((c) => {
          c.request = undefined;
          c.error = isDisconnect(e) ? lostConnection : e.message;
          return request.kind === "send" || request.kind === "create"
            ? chat.restore(c, request.prompt, text())
            : undefined;
        }),
    );
  }

  // reconcilePrompt settles the sent prompt by a snapshot.
  function reconcilePrompt(s: SessionSnapshot) {
    edit((c) => reconcileChat(c, s, text()));
  }

  // answer sends the user's answer to an approval. The approval leaves the
  // list until oxd replies, and returns with its draft if oxd refuses.
  function answer(a: Approval, response: ApprovalResponse) {
    if (id === undefined || !canAnswer(a)) return;
    edit((c) => {
      c.answering[a.id] = "sending";
      c.error = undefined;
      return undefined;
    });
    rpc("session/approve", { session_id: id, request_id: a.id, response }).then(
      () =>
        edit((c) => {
          if (c.answering[a.id] === "sending") c.answering[a.id] = "accepted";
          return undefined;
        }),
      (e: Error) =>
        edit((c) => {
          if (c.answering[a.id] !== "sending") return undefined;
          delete c.answering[a.id];
          c.error = isDisconnect(e) ? lostConnection : e.message;
          return undefined;
        }),
    );
  }

  return {
    text,
    setText,
    images: () => store().images,
    error: () => store().error,
    loadingImages: () => loads() > 0,
    // attach reads files into the composer's images, or shows why they were
    // refused.
    attach(files: File[]) {
      if (!files.length) return;
      const owner = composer();
      owner.setLoads((n) => n + 1);
      return Promise.all(files.map((f) => f.arrayBuffer().then((b) => new Uint8Array(b))))
        .then(
          (data) =>
            owner.edit((c) => {
              const result = attach(data, c.images);
              if ("error" in result) c.error = result.error;
              else {
                c.images = result.images;
                c.error = undefined;
              }
              return undefined;
            }),
          (e: Error) =>
            owner.edit((c) => {
              c.error = e.message;
              return undefined;
            }),
        )
        .finally(() => owner.setLoads((n) => n - 1));
    },
    // detach removes an image from the composer.
    detach: (image: Attachment) =>
      edit((c) => {
        c.images = c.images.filter((i) => i !== image);
        return undefined;
      }),
    // restoreImages puts a saved draft's images in the composer.
    restoreImages: (images: Attachment[]) =>
      edit((c) => {
        c.images = images;
        return undefined;
      }),
    sendable,
    canSend,
    canStop,
    canConfigure,
    // working is whether the session runs a turn or waits on an approval.
    working,
    // outgoing is the prompt in a send or creation, or the one oxd accepted.
    outgoing: () => chat.outgoing(store()),
    // pendingPrompt is the prompt the transcript shows as pending.
    pendingPrompt: (shown = snapshot()) =>
      chat.pendingPrompt(store(), shown?.queued.map((p) => p.message_id) ?? [], shown?.lastUserPrompt),
    // submitting is whether a send or creation is in flight.
    submitting: () => store().request?.kind === "send" || store().request?.kind === "create",
    // creating is whether the draft's creation is in flight.
    creating: () => store().request?.kind === "create",
    // inFlight is the configuration in flight.
    inFlight: () => chat.pending(store()),
    send() {
      if (id === undefined || !canSend()) return;
      let prompt!: Outgoing;
      edit((c) => {
        prompt = chat.take(c, text());
        return "";
      });
      dispatch(
        { kind: "send", prompt, before: snapshot()?.lastUserPrompt },
        rpc("session/send", { session_id: id, ...encode(prompt) }),
        (result) => {
          edit((c) => {
            c.sent = { messageId: result.message_id, prompt };
            return undefined;
          });
          const s = snapshot();
          if (s) reconcilePrompt(s);
        },
      );
    },
    configure(patch: SettingsPatch) {
      if (id !== undefined && canConfigure())
        dispatch({ kind: "configure", patch }, rpc("session/configure", { session_id: id, ...patch }));
    },
    interrupt() {
      if (id !== undefined && canStop()) dispatch({ kind: "interrupt" }, rpc("session/interrupt", { session_id: id }));
    },
    // canCreate is whether a draft can create its session once its
    // repository is known.
    canCreate: () => id === undefined && connected() && store().request === undefined && sendable() && loads() === 0,
    // create takes the draft's prompt and sends it in session/create with its
    // settings, and calls onCreated with the session's ID and the prompt
    // under the message ID oxd gave it.
    create(form: NewSessionForm, worktree: boolean, onCreated: (sessionId: string, sent: chat.Sent) => void) {
      let prompt!: Outgoing;
      edit((c) => {
        prompt = chat.take(c, text());
        return "";
      });
      const { workspace_id, harness, model, effort, permission_mode } = form;
      const params: Methods["session/create"][0] = {
        workspace_id,
        harness,
        model,
        permission_mode,
        ...(effort ? { effort } : {}),
        ...(worktree ? { worktree } : {}),
        ...encode(prompt),
      };
      dispatch({ kind: "create", prompt }, rpc("session/create", params), (result) =>
        onCreated(result.session_id, { messageId: result.message_id, prompt }),
      );
    },
    composer,
    // adopt moves the composer itself, not a copy of its loaded images.
    adopt(sent: chat.Sent, draft: ReturnType<typeof createComposerState>) {
      const s = snapshot();
      draft.edit((c) => {
        c.sent = sent;
        return s ? reconcileChat(c, s, draft.text()) : undefined;
      });
      setComposer(draft);
    },
    // finishPrompt ends the sent prompt once the harness took it or it
    // dropped, returning a dropped one to the composer.
    finishPrompt(messageId: string | undefined, dropped: boolean) {
      edit((c) => {
        if (dropped) return chat.dropped(c, messageId, text());
        chat.taken(c, messageId);
        return undefined;
      });
    },
    reconcilePrompt,
    // reconcileApprovals drops the drafts and answers of every approval a
    // snapshot no longer holds.
    reconcileApprovals(s: SessionSnapshot) {
      const held = new Set(s.approvals.map((a) => a.id));
      edit((c) => {
        for (const key of Object.keys(c.drafts)) if (!held.has(key)) delete c.drafts[key];
        for (const key of Object.keys(c.answering)) if (!held.has(key)) delete c.answering[key];
        return undefined;
      });
    },
    // endApproval drops an approval's draft and answer once it has ended.
    endApproval(requestId: string) {
      edit((c) => {
        delete c.drafts[requestId];
        delete c.answering[requestId];
        return undefined;
      });
    },
    // showError shows an error oxd reported for the session.
    showError: (message: string) =>
      edit((c) => {
        c.error = message;
        return undefined;
      }),
    waiting,
    // front is the session's top approval card.
    front: () => waiting()[0],
    canAnswer,
    // canAllow is whether a permission card can be allowed: no reply is
    // typed.
    canAllow: (a: Approval) =>
      canAnswer(a) && approval.questions(a.request) === undefined && !approval.replied(draftOf(a).reply),
    draft: draftOf,
    // editDraft changes an approval's draft.
    editDraft(a: Approval, change: (draft: chat.ApprovalDraft) => void) {
      edit((c) => {
        if (!c.drafts[a.id]) c.drafts[a.id] = draftOf(a);
        change(c.drafts[a.id]);
        return undefined;
      });
    },
    answer,
    // allow allows the call with its input unchanged.
    allow(a: Approval) {
      if (approval.questions(a.request) === undefined && !approval.replied(draftOf(a).reply))
        answer(a, { behavior: "allow", updatedInput: plain(a.request.input) });
    },
    // deny denies with the typed reply, or declines a form.
    deny(a: Approval) {
      answer(a, approval.questions(a.request) === undefined ? approval.denial(draftOf(a).reply) : approval.decline);
    },
    scroll,
    setScroll,
    detail,
    // show shows an image in the pane, or the chat again.
    show: setDetail,
    canUnarchive: () => connected() && !busy(),
    unarchive: () => {
      unarchive().catch((e: Error) =>
        edit((c) => {
          c.error = e.message;
          return undefined;
        }),
      );
    },
  };
}

export type SessionControl = ReturnType<typeof createSessionControl>;
