import { createSignal, For, flush, Match, onCleanup, onSettled, Show, Switch, untrack } from "solid-js";
import { ApprovalRequest } from "./ApprovalRequest";
import { createImageDrop } from "./Attachments";
import { Counts, type Listing } from "./Changes";
import { keepPromptFocus, PromptBox } from "./Composer";
import { Markdown } from "./Markdown";
import { type Session, useOx } from "./ox";
import type { Prompt, SessionState, Settings } from "./protocol";
import { ModelPicker, Select } from "./SettingsFields";
import type { Outgoing, SessionControl } from "./sessionControl";
import { awaitingOutput, type Entry, promptTaken, type SessionSnapshot } from "./snapshot";
import { openTab, type Tab } from "./tabs";
import { sentMessageOf, toolInputJSON, toolLabel, toolSummary } from "./toolInput";
import { Usage } from "./Usage";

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

// SessionView shows a session's transcript and composer. Below the composer's
// box, its status line shows the session directory's current branch, or its
// commit when HEAD is detached, and the total lines its changes add and
// remove, which open the Changes tab, and the subscription usage.
export function SessionView(props: {
  session: Session;
  snapshot: SessionSnapshot;
  listing: Listing;
  onOpenChanges(): void;
}) {
  const ox = useOx();
  // Layout keys this view by session, so the control is stable for its lifetime.
  const control = ox.control(untrack(() => props.session.id));
  const archived = () => ox.archived(props.session);
  // A child of an archived session is unarchived with its parent.
  const parent = () => props.session.child && ox.session(props.session.child.parent_id);
  const parentArchived = () => {
    const p = parent();
    return p !== undefined && ox.archived(p);
  };
  let log!: HTMLDivElement;
  // following is whether the transcript keeps its bottom in view as output
  // arrives. Reaching the bottom turns it on, and only a scroll up that
  // leaves the bottom turns it off: a pin's scroll event fires a frame later,
  // when more output may already have grown the transcript below it.
  const [following, setFollowing] = createSignal(untrack(control.scroll) === "bottom");
  let offset = 0; // scrollTop at the last pin or settle; a scroll above it is the user's
  const pin = () => {
    log.scrollTop = log.scrollHeight;
    offset = log.scrollTop;
  };
  // The tolerance absorbs fractional offsets.
  const atBottom = () => log.scrollHeight - log.scrollTop - log.clientHeight < 1;
  const settle = (follow: boolean) => {
    offset = log.scrollTop;
    setFollowing(follow);
    control.setScroll(follow ? "bottom" : log.scrollTop);
  };
  const onScroll = () => settle(atBottom() || (log.scrollTop >= offset && following()));
  onSettled(() => {
    // A view mounted under a hidden tab has no box to scroll yet, so a saved
    // offset waits for the first resize that gives the log one.
    // A view at the bottom needs no restore: following starts true and the
    // observer pins.
    const saved = untrack(control.scroll);
    let pending = saved === "bottom" ? undefined : saved;
    // Growth fires no scroll event, so the observer pins while following.
    const observer = new ResizeObserver(() => {
      if (pending !== undefined && log.clientHeight > 0) {
        log.scrollTop = pending;
        pending = undefined;
      }
      if (following()) pin();
    });
    observer.observe(log);
    observer.observe(log.firstElementChild as Element);
    return () => observer.disconnect();
  });
  const toBottom = () => {
    setFollowing(true);
    pin();
  };
  const send = (event: SubmitEvent) => {
    event.preventDefault();
    control.send();
    // Render the sent prompt first, so the pin reaches below it.
    flush();
    toBottom();
  };
  const drop = createImageDrop(control, () => !archived());

  return (
    <>
      <div class="log-frame">
        <div
          ref={log}
          class="log"
          role="log"
          aria-label="Transcript"
          onClick={(event) => toggleRow(event, () => settle(atBottom()))}
          onScroll={onScroll}
          onDragOver={drop.handlers.onDragOver}
          onDragLeave={drop.handlers.onDragLeave}
          onDrop={drop.handlers.onDrop}
        >
          <div class="transcript">
            <Transcript
              sessionId={props.session.id}
              state={props.session.state}
              snapshot={props.snapshot}
              outgoing={control.submitting() ? control.outgoing() : undefined}
            />
          </div>
        </div>
        <Show when={!following()}>
          <button
            type="button"
            class="icon arrow-down jump"
            aria-label="Jump to bottom"
            title="Jump to bottom"
            onClick={toBottom}
            onPointerDown={keepPromptFocus}
          />
        </Show>
      </div>
      <Show when={control.error()}>{(error) => <p role="alert">{error()}</p>}</Show>
      <Show when={control.notice()}>{(notice) => <p role="status">{notice()}</p>}</Show>
      <Show
        when={!archived()}
        fallback={
          <div class="composer archived">
            <p>{parentArchived() ? "This session is archived with its parent." : "This session is archived."}</p>
            <button
              type="button"
              class="outline"
              disabled={!ox.ready() || parentArchived() || ox.busy(props.session.id)}
              onClick={() => control.unarchive()}
            >
              Unarchive
            </button>
          </div>
        }
      >
        {/* biome-ignore lint/a11y/noStaticElementInteractions: a drop attaches images, which Attach Image and a paste attach from the keyboard. */}
        <div
          class="composer"
          onDragOver={drop.handlers.onDragOver}
          onDragLeave={drop.handlers.onDragLeave}
          onDrop={drop.handlers.onDrop}
        >
          <Show when={control.waiting().length}>
            <section class="pending" aria-label="Waiting on you">
              <For each={control.waiting()}>
                {(approval) => (
                  <ApprovalRequest
                    approval={approval}
                    control={control}
                    answer={(response) => {
                      control.approve(approval.id, response);
                      toBottom();
                    }}
                  />
                )}
              </For>
            </section>
          </Show>
          <PromptBox
            control={control}
            onSubmit={send}
            dragging={drop.dragging()}
            settings={
              <SettingsForm harness={props.session.harness} settings={props.snapshot.settings} control={control} />
            }
          >
            {/* Send becomes Stop while Claude works and the composer is empty,
                once Ox has accepted the page's prompt, until a Stop is in flight. */}
            {(form) => (
              <Show
                when={control.canStop() && !control.sendable()}
                fallback={
                  <button
                    type="submit"
                    form={form}
                    class="icon send"
                    aria-label="Send"
                    title="Send"
                    disabled={!control.canSend() || !control.sendable()}
                  />
                }
              >
                <button
                  type="button"
                  class="icon stop"
                  aria-label="Stop"
                  title="Stop"
                  onClick={() => control.interrupt()}
                />
              </Show>
            )}
          </PromptBox>
          <div class="status-line">
            <Show when={props.listing.changes()?.head}>
              {(head) => (
                <button type="button" class="head" onClick={() => props.onOpenChanges()}>
                  <span class={`icon git-${head().type}`} aria-hidden="true" />
                  <span class="name">{head().name}</span>
                  <Counts added={props.listing.total().added} removed={props.listing.total().removed} />
                </button>
              )}
            </Show>
            <Show when={props.snapshot.usage}>
              {(windows) => <Usage harness={props.session.harness} windows={windows()} />}
            </Show>
          </div>
        </div>
      </Show>
    </>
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
    const reported =
      props.snapshot.queued.some((p) => p.message_id === prompt.id) ||
      props.snapshot.entries.some((e) => e.kind === "prompt" && e.input.message_id === prompt.id);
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
      input={{ message_id: props.prompt.id, text: props.prompt.text }}
      files={props.prompt.images}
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
                tab={{ kind: "image", id: image, label: "Attachment" }}
              />
            )}
          </For>
          <For each={props.files}>{(file) => <LocalImage file={file} />}</For>
        </div>
      </Show>
    </article>
  );
}

// StoredImage shows an image oxd stores with the session, and opens tab, its
// own tab, when clicked.
function StoredImage(props: { sessionId: string; alt: string; tab: Extract<Tab, { kind: "image" }> }) {
  const ox = useOx();
  return (
    <button
      type="button"
      class="image"
      aria-label="Open image"
      onClick={() => ox.control(props.sessionId).tabs.edit((l) => openTab(l, props.tab))}
    >
      <img src={`/images/${props.sessionId}/${props.tab.id}`} alt={props.alt} />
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
  const message = () => sentMessageOf(props.tool);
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
  const detail = () => toolSummary(props.tool.name, props.tool.input);
  // An image's tab is named for the file the tool read, or for the tool when
  // it read none.
  const imageTab = (id: string): Extract<Tab, { kind: "image" }> => {
    const path = props.tool.input.file_path;
    return typeof path === "string"
      ? { kind: "image", id, label: path.slice(path.lastIndexOf("/") + 1), title: path }
      : { kind: "image", id, label: toolLabel(props.tool.name) };
  };
  const status = () => {
    if (props.tool.result) return props.tool.result.is_error ? "failed" : "done";
    return props.tool.stopped ? "stopped" : "running";
  };
  return (
    <>
      <details class="tool" aria-label={toolLabel(props.tool.name)}>
        <summary>
          <span class={["marker", status()]} role="img" title={status()} aria-label={status()} />
          <span class="name">{toolLabel(props.tool.name)}</span> <span class="detail">{detail()}</span>
        </summary>
        <div class="card">
          <pre>{toolInputJSON(props.tool.input)}</pre>
          <Show when={props.tool.result?.text}>{(text) => <pre>{text()}</pre>}</Show>
        </div>
      </details>
      <Show when={props.tool.result?.images?.length}>
        <div class="images">
          <For each={props.tool.result?.images}>
            {(image) => <StoredImage sessionId={props.sessionId} alt="Tool result" tab={imageTab(image)} />}
          </For>
        </div>
      </Show>
    </>
  );
}

// SettingsForm changes a session's settings through its control, which shows
// a change as pending while it is in flight and the stored settings once it
// settles.
function SettingsForm(props: { harness: string; settings: Settings; control: SessionControl }) {
  const ox = useOx();
  const shown = () => ({ ...props.settings, ...props.control.requested() });
  const pending = (key: keyof Settings) => props.control.requested()?.[key] !== undefined;
  // A harness the configuration no longer offers has no choices, and its
  // session still shows the settings it has.
  const harness = () => ox.state.harnesses[props.harness] ?? { models: [] };

  // Once the session starts, the picker offers only its harness's models.
  return (
    <>
      <ModelPicker
        harnesses={{ [props.harness]: harness() }}
        value={{ harness: props.harness, model: shown().model, effort: shown().effort }}
        disabled={!props.control.canConfigure()}
        pending={pending("model") || pending("effort")}
        onChange={(value) =>
          value.model !== shown().model
            ? props.control.configure({ model: value.model })
            : props.control.configure({ effort: value.effort })
        }
      />
      <Select
        name="permission_mode"
        label="Permission mode"
        options={ox.state.permission_modes}
        value={shown().permission_mode}
        disabled={!props.control.canConfigure()}
        pending={pending("permission_mode")}
        onChange={(mode) => props.control.configure({ permission_mode: mode })}
      />
    </>
  );
}
