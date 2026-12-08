import { createSignal, For, flush, Match, onCleanup, onSettled, Show, Switch, untrack } from "solid-js";
import { fileOf } from "./attachment";
import { keepPromptFocus } from "./Composer";
import { Markdown } from "./Markdown";
import { type Session, useOx } from "./ox";
import type { Prompt, SessionState } from "./protocol";
import type { Detail, Outgoing, SessionControl } from "./sessionControl";
import { awaitingOutput, type Entry, promptTaken, type SessionSnapshot } from "./snapshot";
import { sentMessageOf, stringFields, toolInputJSON, toolLabel, toolSummary } from "./toolInput";

type Tool = Extract<Entry, { kind: "tool" }>;

// toggleRow opens or closes the row whose summary was clicked, then calls
// settle so the transcript re-measures whether it is at its bottom.
function toggleRow(event: MouseEvent, settle: () => void) {
  const summary = (event.target as Element).closest("summary");
  const details = summary?.parentElement;
  if (!summary || !(details instanceof HTMLDetailsElement)) return;
  event.preventDefault();
  details.open = !details.open;
  flush();
  settle();
}

// Reasoning is a collapsed Thinking row. It renders its text only while open.
function Reasoning(props: { text: string }) {
  const [open, setOpen] = createSignal(false);
  // Opening mounts the text from the summary's own click, before toggleRow
  // opens the row and re-measures, so the measure sees the opened height.
  // Closing unmounts on toggle.
  const mount = () => {
    if (open()) return;
    setOpen(true);
    flush();
  };
  return (
    <details class="reasoning" aria-label="Thinking" onToggle={(event) => setOpen(event.currentTarget.open)}>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: a summary is the row's toggle, and its click is also its keyboard activation. */}
      <summary onClick={mount}>
        <span class="name">Thinking</span>
        <span class="icon chevron-right" aria-hidden="true" />
      </summary>
      <Show when={open()}>
        <Markdown text={props.text} />
      </Show>
    </details>
  );
}

// Follow is whether a session's transcript keeps its bottom in view as output
// arrives, shared by the transcript and the composer, whose sends and answers
// return it to the bottom. Reaching the bottom turns it on, and only a scroll
// up that leaves the bottom turns it off: a pin's scroll event fires a frame
// later, when more output may already have grown the transcript below it.
export function createFollow(control: SessionControl) {
  const [following, setFollowing] = createSignal(untrack(control.scroll) === "bottom");
  let log: HTMLDivElement | undefined;
  let offset = 0; // scrollTop at the last pin or settle; a scroll above it is the user's
  const pin = () => {
    if (!log) return;
    log.scrollTop = log.scrollHeight;
    offset = log.scrollTop;
  };
  // The tolerance absorbs fractional offsets.
  const atBottom = () => !log || log.scrollHeight - log.scrollTop - log.clientHeight < 1;
  const settle = (follow: boolean) => {
    if (!log) return;
    offset = log.scrollTop;
    setFollowing(follow);
    control.setScroll(follow ? "bottom" : log.scrollTop);
  };
  return {
    following,
    pin,
    atBottom,
    settle,
    attach: (element: HTMLDivElement) => {
      log = element;
    },
    onScroll: () => log && settle(atBottom() || (log.scrollTop >= offset && following())),
    // toBottom follows the transcript again, rendering what changed first so
    // the pin reaches below it.
    toBottom() {
      flush();
      setFollowing(true);
      pin();
    },
  };
}

export type Follow = ReturnType<typeof createFollow>;

// TranscriptLog is a session's transcript in a scroller that follows its
// bottom, with a button that jumps back there.
export function TranscriptLog(props: {
  session: Session;
  snapshot: SessionSnapshot;
  control: SessionControl;
  follow: Follow;
  drop: {
    onDragOver(event: DragEvent): void;
    onDragLeave(event: DragEvent): void;
    onDrop(event: DragEvent): void;
  };
}) {
  let log!: HTMLDivElement;
  const follow = props.follow;
  onSettled(() => {
    follow.attach(log);
    // A view mounted while hidden has no box to scroll yet, so a saved offset
    // waits for the first resize that gives the log one. A view at the bottom
    // needs no restore: following starts true and the observer pins.
    const saved = untrack(props.control.scroll);
    let pending = saved === "bottom" ? undefined : saved;
    // Growth fires no scroll event, so the observer pins while following.
    const observer = new ResizeObserver(() => {
      if (pending !== undefined && log.clientHeight > 0) {
        log.scrollTop = pending;
        pending = undefined;
      }
      if (follow.following()) follow.pin();
    });
    observer.observe(log);
    observer.observe(log.firstElementChild as Element);
    return () => observer.disconnect();
  });
  return (
    <div class="log-frame">
      <div
        ref={log}
        class="log"
        role="log"
        aria-label="Transcript"
        onClick={(event) => toggleRow(event, () => follow.settle(follow.atBottom()))}
        onScroll={() => follow.onScroll()}
        onDragOver={props.drop.onDragOver}
        onDragLeave={props.drop.onDragLeave}
        onDrop={props.drop.onDrop}
      >
        <div class="transcript">
          <Transcript
            sessionId={props.session.id}
            state={props.session.state}
            snapshot={props.snapshot}
            outgoing={props.control.submitting() ? props.control.outgoing() : undefined}
          />
        </div>
      </div>
      <Show when={!follow.following()}>
        <button
          type="button"
          class="icon arrow-down jump"
          aria-label="Jump to bottom"
          title="Jump to bottom"
          onClick={() => follow.toBottom()}
          onPointerDown={keepPromptFocus}
        />
      </Show>
    </div>
  );
}

// Transcript shows the conversation, then every pending input, in order,
// ending with the page's prompt in flight until oxd reports it. Working…
// shows while the agent works with no output streaming or tool running: above
// the pending inputs while it answers a prompt it has taken, and below them
// while it has yet to take one, as when it starts up for the first prompt.
function Transcript(props: { sessionId: string; state: SessionState; snapshot: SessionSnapshot; outgoing?: Outgoing }) {
  const working = () => props.state === "running" && awaitingOutput(props.snapshot);
  const submitted = () => {
    const prompt = props.outgoing;
    if (!prompt) return;
    // oxd reports a prompt before it answers with the prompt's ID, so until
    // then the prompt is known by its text.
    const same = (input: Prompt) =>
      prompt.id === undefined ? input.from === undefined && input.text === prompt.text : input.message_id === prompt.id;
    const last = props.snapshot.entries.at(-1);
    const reported =
      props.snapshot.queued.some(same) ||
      (prompt.id === undefined
        ? last?.kind === "prompt" && same(last.input)
        : props.snapshot.entries.some((e) => e.kind === "prompt" && same(e.input)));
    return reported ? undefined : prompt;
  };
  return (
    <>
      <For each={props.snapshot.entries}>
        {(entry) => (
          <Switch>
            <Match when={entry.kind === "prompt" && entry}>
              {(prompt) => <PromptBubble sessionId={props.sessionId} input={prompt().input} />}
            </Match>
            <Match when={entry.kind === "reply" && entry}>
              {(reply) => (
                <article aria-label="Reply">
                  <Markdown text={reply().text} />
                </article>
              )}
            </Match>
            <Match when={entry.kind === "reasoning" && entry}>
              {(reasoning) => <Reasoning text={reasoning().text} />}
            </Match>
            <Match when={entry.kind === "tool" && entry}>
              {(tool) => <ToolEntry sessionId={props.sessionId} tool={tool()} />}
            </Match>
            {/* A successful result repeats the reply, so only a failed turn shows its result. */}
            <Match when={entry.kind === "result" && entry.result.is_error && entry}>
              {(result) => (
                <article class="error" aria-label="Error">
                  {result().result.text}
                </article>
              )}
            </Match>
            <Match when={entry.kind === "exited" && entry}>
              {(exited) => (
                <article class="error" aria-label="Error">
                  {exited().error}
                </article>
              )}
            </Match>
          </Switch>
        )}
      </For>
      <Show when={working() && promptTaken(props.snapshot)}>
        <Working />
      </Show>
      <Show when={props.snapshot.queued.length || submitted()}>
        <section class="queue" aria-label="Pending">
          <For each={props.snapshot.queued}>
            {(input) => <PromptBubble sessionId={props.sessionId} input={input} queued />}
          </For>
          <Show when={submitted()} keyed>
            {(prompt) => <SubmittedPrompt prompt={prompt} />}
          </Show>
        </section>
      </Show>
      <Show when={working() && !promptTaken(props.snapshot)}>
        <Working />
      </Show>
    </>
  );
}

// Working's spinner is sand falling through a braille cell, one frame every
// SPIN_INTERVAL milliseconds.
const SPIN_FRAMES = [..."⠁⠂⠄⡀⡈⡐⡠⣀⣁⣂⣄⣌⣔⣤⣥⣦⣮⣶⣷⣿⡿⠿⢟⠟⡛⠛⠫⢋⠋⠍⡉⠉⠑⠡⢁"];
const SPIN_INTERVAL = 80;

function Working() {
  const [frame, setFrame] = createSignal(0);
  const interval = setInterval(() => setFrame((i) => (i + 1) % SPIN_FRAMES.length), SPIN_INTERVAL);
  onCleanup(() => clearInterval(interval));
  return (
    <p class="working" role="status">
      <span class="spinner" aria-hidden="true">
        {SPIN_FRAMES[frame()]}
      </span>
      Working…
    </p>
  );
}

// SubmittedPrompt is a prompt the page has sent and oxd has not reported,
// with its images from the composer.
export function SubmittedPrompt(props: { prompt: Outgoing }) {
  return (
    <PromptBubble
      sessionId=""
      input={{ message_id: props.prompt.id ?? "", text: props.prompt.text }}
      files={props.prompt.images.map(fileOf)}
      queued
    />
  );
}

// PromptBubble shows a prompt and its images, stored or local, a message
// headed with its sender's label, or session reports each headed with its
// sender's label.
function PromptBubble(props: { sessionId: string; input: Prompt; files?: File[]; queued?: boolean }) {
  return (
    <Show when={props.input.reports} fallback={<MessageBubble {...props} />}>
      {(reports) => (
        <article class={["prompt", "message", "reports", { queued: props.queued }]} aria-label="Session reports">
          <For each={reports()}>
            {(report) => (
              <section aria-label={`Report from ${report.from_label}`}>
                <div class="from">{report.from_label}</div>
                <Markdown text={report.text} />
              </section>
            )}
          </For>
        </article>
      )}
    </Show>
  );
}

function MessageBubble(props: { sessionId: string; input: Prompt; files?: File[]; queued?: boolean }) {
  return (
    <article
      class={["prompt", { queued: props.queued, message: props.input.from !== undefined }]}
      aria-label={props.input.from === undefined ? "Prompt" : `Message from ${props.input.from_label}`}
    >
      <Show when={props.input.from !== undefined}>
        <div class="from">{props.input.from_label}</div>
      </Show>
      <Show when={props.input.text}>{(text) => <Markdown text={text()} />}</Show>
      <Show when={props.input.images?.length || props.files?.length}>
        <div class="images">
          <For each={props.input.images}>
            {(image) => (
              <StoredImage
                sessionId={props.sessionId}
                alt="Attachment"
                detail={{ kind: "image", id: image, label: "Attachment" }}
              />
            )}
          </For>
          <For each={props.files}>{(file) => <LocalImage file={file} />}</For>
        </div>
      </Show>
    </article>
  );
}

// StoredImage shows an image oxd stores with the session, and shows it in the
// session's pane when clicked.
function StoredImage(props: { sessionId: string; alt: string; detail: Extract<Detail, { kind: "image" }> }) {
  const ox = useOx();
  return (
    <button
      type="button"
      class="image"
      aria-label="Open image"
      onClick={() => ox.control(props.sessionId).show(props.detail)}
    >
      <img src={`/images/${props.sessionId}/${props.detail.id}`} alt={props.alt} />
    </button>
  );
}

// LocalImage shows an image file the page holds.
function LocalImage(props: { file: File }) {
  const url = URL.createObjectURL(untrack(() => props.file));
  onCleanup(() => URL.revokeObjectURL(url));
  return <img src={url} alt="Attachment" />;
}

// ToolEntry shows a message the session sent to another session as a bubble
// headed with its recipient, dimmed until it is sent, and every other tool
// call, including a send that failed or was stopped, as a tool call.
function ToolEntry(props: { sessionId: string; tool: Tool }) {
  const ox = useOx();
  const message = () => sentMessageOf(props.tool, ox.state.ox_tools);
  return (
    <Show when={message()} fallback={<ToolCall sessionId={props.sessionId} tool={props.tool} />}>
      {(message) => {
        // A deleted recipient shows its ID.
        const to = () => ox.session(message().to)?.label ?? message().to;
        return (
          <article
            class={["prompt", "message", "sent", { queued: !props.tool.result }]}
            aria-label={`Message to ${to()}`}
          >
            <div class="from">To {to()}</div>
            <Markdown text={message().text} />
          </article>
        );
      }}
    </Show>
  );
}

// ToolCall shows a tool call collapsed to its summary, with the images its
// result returned beneath it.
function ToolCall(props: { sessionId: string; tool: Tool }) {
  const ox = useOx();
  const detail = () => toolSummary(props.tool.name, stringFields(props.tool.input), ox.state.ox_tools);
  // An image is named for the file the tool read, or for the tool when it
  // read none.
  const imageDetail = (id: string): Extract<Detail, { kind: "image" }> => {
    const path = props.tool.input.file_path;
    return {
      kind: "image",
      id,
      label: typeof path === "string" ? path : toolLabel(props.tool.name, ox.state.ox_tools),
    };
  };
  const status = () => {
    if (props.tool.result) return props.tool.result.is_error ? "failed" : "done";
    return props.tool.stopped ? "stopped" : "running";
  };
  return (
    <>
      <details class="tool" aria-label={toolLabel(props.tool.name, ox.state.ox_tools)}>
        <summary>
          <span class={["marker", status()]} role="img" title={status()} aria-label={status()} />
          <span class="name">{toolLabel(props.tool.name, ox.state.ox_tools)}</span>{" "}
          <span class="detail">{detail()}</span>
        </summary>
        <div class="card">
          <pre>{toolInputJSON(props.tool.input)}</pre>
          <Show when={props.tool.result?.text}>{(text) => <pre>{text()}</pre>}</Show>
        </div>
      </details>
      <Show when={props.tool.result?.images?.length}>
        <div class="images">
          <For each={props.tool.result?.images}>
            {(image) => <StoredImage sessionId={props.sessionId} alt="Tool result" detail={imageDetail(image)} />}
          </For>
        </div>
      </Show>
    </>
  );
}
