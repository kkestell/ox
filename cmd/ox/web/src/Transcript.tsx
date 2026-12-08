import type { JSX } from "@solidjs/web";
import { createMemo, createSignal, createStore, For, Match, Show, Switch } from "solid-js";
import { type Attachment, fileOf } from "./attachment";
import { Icon, type SymbolName } from "./Icon";
import { Images, LocalImage } from "./Images";
import { Markdown } from "./Markdown";
import { renderInline } from "./markdownIt";
import { type Session, useOx } from "./ox";
import type { Prompt } from "./protocol";
import { Spinner } from "./Spinner";
import type { SessionControl } from "./sessionControl";
import { excerpt, gapAbove, isBlankRow, type SessionSnapshot, sentMessage, type Tool, toolStatus } from "./snapshot";
import { toolLabel, toolSummary, toolSymbol } from "./toolInput";
import { createRowWindow, createTranscriptScroll, type Follow } from "./transcriptScroll";

export { createFollow, type Follow } from "./transcriptScroll";

// TranscriptLog lays out the exact Window of newest rows. The scroll view,
// window and disclosures remain mounted when a reconnect refreshes rows.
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
  const machine = props.follow;
  const rows = () => props.snapshot.rows;
  const count = () => rows().length;
  const windowing = createRowWindow(count, matchMedia("(max-width: 700px)").matches ? 200 : 12);
  const rowsInWindow = createMemo(() => rows().slice(windowing.start()));
  const [expanded, setExpanded] = createStore<Record<number, true>>({});
  const scroll = createTranscriptScroll(machine, windowing);
  const toggle = (id: number, open: boolean) => {
    if (open) scroll.opened();
    setExpanded((s) => {
      if (open) s[id] = true;
      else delete s[id];
    });
  };
  const ox = useOx();
  const awaiting = createMemo(() => new Set(props.control.waiting().flatMap((a) => a.request.tool_use_id ?? [])));
  const submitted = () => props.control.pendingPrompt(props.snapshot);
  return (
    <div class="log-frame">
      <div
        ref={scroll.log}
        class="log"
        role="log"
        aria-label="Transcript"
        tabindex={0}
        onScroll={scroll.onScroll}
        onTouchStart={scroll.onTouchStart}
        onTouchEnd={scroll.onTouchEnd}
        onTouchCancel={scroll.onTouchEnd}
        onPointerDown={scroll.onPointerDown}
        onWheel={scroll.onWheel}
        onKeyDown={scroll.onKeyDown}
        onDragOver={props.drop.onDragOver}
        onDragLeave={props.drop.onDragLeave}
        onDrop={props.drop.onDrop}
      >
        <div class="transcript" ref={scroll.content}>
          <For each={rowsInWindow()} keyed={(r) => r.id}>
            {(row, index) => {
              const gap = () => gapAbove(row(), rows()[windowing.start() + index() - 1], ox.state.ox_tools);
              const open = () => expanded[row().id] === true;
              const setOpen = (value: boolean) => toggle(row().id, value);
              return (
                <div class={`transcript-row gap-${gap()}`}>
                  <Switch>
                    <Match
                      when={row().kind === "input" && (row() as Extract<ReturnType<typeof row>, { kind: "input" }>)}
                    >
                      {(input) => (
                        <article class="transcript-prompt" aria-label="Prompt">
                          <Markdown text={input().text} />
                        </article>
                      )}
                    </Match>
                    <Match
                      when={
                        row().kind === "inputImages" &&
                        (row() as Extract<ReturnType<typeof row>, { kind: "inputImages" }>)
                      }
                    >
                      {(input) => (
                        <section class="prompt-images" aria-label="Prompt images">
                          <Images sessionId={props.session.id} ids={input().images} />
                        </section>
                      )}
                    </Match>
                    <Match
                      when={
                        row().kind === "received" && (row() as Extract<ReturnType<typeof row>, { kind: "received" }>)
                      }
                    >
                      {(received) => (
                        <MessageRow
                          icon={<RowIcon name="envelope" />}
                          header={`From: ${received().from}`}
                          text={received().text}
                          open={open()}
                          setOpen={setOpen}
                        />
                      )}
                    </Match>
                    <Match
                      when={
                        (row().kind === "reply" || row().kind === "replyTail") &&
                        !isBlankRow(row()) &&
                        (row() as Extract<ReturnType<typeof row>, { kind: "reply" | "replyTail" }>)
                      }
                    >
                      {(reply) => (
                        <article aria-label="Reply">
                          <Markdown text={reply().text} />
                        </article>
                      )}
                    </Match>
                    <Match
                      when={
                        row().kind === "reasoning" && (row() as Extract<ReturnType<typeof row>, { kind: "reasoning" }>)
                      }
                    >
                      {(result) => <Reasoning text={result().text} open={open()} setOpen={setOpen} />}
                    </Match>
                    <Match when={row().kind === "tool" && (row() as Extract<ReturnType<typeof row>, { kind: "tool" }>)}>
                      {(tool) => (
                        <ToolRow
                          sessionId={props.session.id}
                          tool={tool().tool}
                          awaiting={awaiting()}
                          open={open()}
                          setOpen={setOpen}
                        />
                      )}
                    </Match>
                    <Match
                      when={row().kind === "error" && (row() as Extract<ReturnType<typeof row>, { kind: "error" }>)}
                    >
                      {(result) => (
                        <article class="transcript-error row-line" aria-label="Error">
                          <RowIcon name="exclamationmark.triangle.fill" />
                          {result().text}
                        </article>
                      )}
                    </Match>
                  </Switch>
                </div>
              );
            }}
          </For>
          <Show when={props.snapshot.queued.length || submitted()}>
            <section class="queue" aria-label="Pending">
              <For each={props.snapshot.queued} keyed={(prompt) => prompt.message_id}>
                {(input, i) => (
                  <div class={count() || i() ? "gap-item" : ""}>
                    <QueuedPrompt sessionId={props.session.id} input={input()} />
                  </div>
                )}
              </For>
              <Show when={submitted()}>
                {(prompt) => (
                  <div class={count() || props.snapshot.queued.length ? "gap-item" : ""}>
                    <SubmittedPrompt prompt={prompt()} />
                  </div>
                )}
              </Show>
            </section>
          </Show>
        </div>
      </div>
      <Show when={machine.rests()}>
        <button
          type="button"
          class="jump"
          aria-label="Scroll to Bottom"
          title="Scroll to Bottom"
          onClick={machine.toBottom}
          onPointerDown={(event) => event.preventDefault()}
        >
          <Icon name="arrow.down.circle.fill" />
        </button>
      </Show>
    </div>
  );
}

type Disclosure = { open: boolean; setOpen(open: boolean): void };
function RowIcon(props: { name: SymbolName }) {
  return (
    <span class="row-icon">
      <Icon name={props.name} />
    </span>
  );
}
function Chevron(props: { open: boolean }) {
  return (
    <span class={["row-chevron", { open: props.open }]}>
      <Icon name="chevron.right" />
    </span>
  );
}
function DisclosureHeader(props: Disclosure & { opens: boolean; label?: string; children: JSX.Element }) {
  return (
    <Show when={props.opens} fallback={<div class="row-summary">{props.children}</div>}>
      <button
        type="button"
        class="row-summary"
        aria-label={props.label}
        aria-expanded={props.open ? "true" : "false"}
        onClick={() => props.setOpen(!props.open)}
      >
        {props.children}
      </button>
    </Show>
  );
}
function Reasoning(props: Disclosure & { text: string }) {
  const parts = createMemo(() => excerpt(props.text));
  const opens = () => !!parts().rest;
  return (
    <section class="reasoning" aria-label="Reasoning">
      <DisclosureHeader opens={opens()} label="Reasoning" open={props.open} setOpen={props.setOpen}>
        <div class="row-line">
          <RowIcon name="brain" />
          <span class={["excerpt", { truncate: opens() && !props.open }]} innerHTML={renderInline(parts().first)} />
          <Show when={opens()}>
            <Chevron open={props.open} />
          </Show>
        </div>
      </DisclosureHeader>
      <Show when={props.open && opens()}>
        <div class="row-indent">
          <Markdown text={parts().rest} />
        </div>
      </Show>
    </section>
  );
}
function MessageRow(props: Disclosure & { icon: JSX.Element; header: string; text: string }) {
  const parts = createMemo(() => excerpt(props.text));
  const opens = () => !!parts().rest;
  return (
    <article class="message-row" aria-label={props.header}>
      <DisclosureHeader opens={opens()} open={props.open} setOpen={props.setOpen}>
        <div class="row-line">
          {props.icon}
          <span class="row-name">{props.header}</span>
          <Show when={opens()}>
            <Chevron open={props.open} />
          </Show>
        </div>
        <Show when={!props.open || !opens()}>
          <div
            class={["row-indent", "message-text", "excerpt", { truncate: opens() }]}
            innerHTML={renderInline(parts().first)}
          />
        </Show>
      </DisclosureHeader>
      <Show when={props.open && opens()}>
        <div class="row-indent message-text">
          <Markdown text={props.text} />
        </div>
      </Show>
    </article>
  );
}
function StatusIcon(props: { tool: Tool; awaiting: ReadonlySet<string> }) {
  const ox = useOx();
  const status = createMemo(() => toolStatus(props.tool, props.awaiting));
  const names = {
    running: "running",
    waiting: "waiting for approval",
    done: "done",
    failed: "failed",
    stopped: "stopped",
  };
  return (
    <span class={`row-icon status-${status()}`} role="img" aria-label={names[status()]}>
      <Show
        when={status() === "running"}
        fallback={
          <Icon
            name={
              status() === "failed" ? "exclamationmark.triangle.fill" : toolSymbol(props.tool.tool, ox.state.ox_tools)
            }
          />
        }
      >
        <span aria-hidden="true">
          <Spinner label="Running" />
        </span>
      </Show>
    </span>
  );
}
function ToolRow(props: Disclosure & { sessionId: string; tool: Tool; awaiting: ReadonlySet<string> }) {
  const ox = useOx();
  const sent = createMemo(() => sentMessage(props.tool, ox.state.ox_tools));
  const label = createMemo(() => toolLabel(props.tool.tool, ox.state.ox_tools));
  const statusIcon = () => <StatusIcon tool={props.tool} awaiting={props.awaiting} />;
  return (
    <Show
      when={sent()}
      fallback={
        <section class="tool-row" aria-label={label()}>
          <DisclosureHeader opens={!!props.tool.shell} open={props.open} setOpen={props.setOpen}>
            <div class="row-line">
              {statusIcon()}
              <span class="row-name">{label()}</span>
              <span class="tool-summary truncate">
                {toolSummary(props.tool.tool, props.tool.input, ox.state.ox_tools)}
              </span>
              <Show when={props.tool.shell}>
                <Chevron open={props.open} />
              </Show>
            </div>
          </DisclosureHeader>
          <Show when={props.open && props.tool.shell}>
            {(shell) => (
              <div class="row-indent">
                <div class="shell-box">
                  <pre>{shell().command}</pre>
                  <Show when={shell().output}>
                    <pre class="shell-output">{shell().output}</pre>
                  </Show>
                </div>
              </div>
            )}
          </Show>
          <Show when={props.tool.images.length}>
            <div class="row-indent">
              <Images sessionId={props.sessionId} ids={props.tool.images} />
            </div>
          </Show>
        </section>
      }
    >
      {(message) => (
        <MessageRow
          icon={statusIcon()}
          header={`To: ${ox.session(message().to)?.label ?? message().to}`}
          text={message().text}
          open={props.open}
          setOpen={props.setOpen}
        />
      )}
    </Show>
  );
}
function QueuedMessage(props: { from: string; text: string }) {
  const [open, setOpen] = createSignal(false);
  return (
    <MessageRow
      icon={<RowIcon name="envelope" />}
      header={`From: ${props.from}`}
      text={props.text}
      open={open()}
      setOpen={setOpen}
    />
  );
}
function QueuedPrompt(props: { sessionId: string; input: Prompt; attachments?: Attachment[] }) {
  return (
    <div class="queued-input">
      <Switch>
        <Match when={props.input.reports}>
          {(reports) => (
            <For each={reports()}>{(report) => <QueuedMessage from={report.from_label} text={report.text} />}</For>
          )}
        </Match>
        <Match when={props.input.from_label !== undefined}>
          <QueuedMessage from={props.input.from_label ?? ""} text={props.input.text ?? ""} />
        </Match>
        <Match when={true}>
          <article class="transcript-prompt" aria-label="Prompt">
            <Show when={props.input.text?.trim()}>
              <Markdown text={props.input.text ?? ""} />
            </Show>
            <Show when={props.input.images?.length}>
              <Images sessionId={props.sessionId} ids={props.input.images ?? []} />
            </Show>
            <Show when={props.attachments?.length}>
              <div class="images">
                <For each={props.attachments} keyed={(a) => a.id}>
                  {(image) => <LocalImage file={fileOf(image())} />}
                </For>
              </div>
            </Show>
          </article>
        </Match>
      </Switch>
    </div>
  );
}
// The composer's pending projection contains text and attachments, not a daemon message ID.
export function SubmittedPrompt(props: { prompt: { text: string; images: Attachment[] } }) {
  return (
    <QueuedPrompt sessionId="" input={{ message_id: "", text: props.prompt.text }} attachments={props.prompt.images} />
  );
}
