import type { JSX } from "@solidjs/web";
import { createEffect, createMemo, createUniqueId, For, flush, Show, snapshot, untrack } from "solid-js";
import type { Question, QuestionAnswer } from "./approval";
import * as approval from "./approval";
import type { ApprovalDraft } from "./chat";
import { Icon } from "./Icon";
import { Markdown } from "./Markdown";
import { useOx } from "./ox";
import type { SessionControl } from "./sessionControl";
import type { Approval } from "./snapshot";

type Props = { approval: Approval; control: SessionControl; onAnswer(): void };

// ApprovalRequest is the session's oldest waiting approval, on a card above
// the prompt in the composer's box: a permission card or, for an
// AskUserQuestion call, a form. Its unsent answer lives in the session's
// control, so it survives the view and returns with an approval whose answer
// oxd refuses.
export function ApprovalRequest(props: Props) {
  return (
    <Show when={approval.questions(props.approval.request)} fallback={<PermissionCard {...props} />}>
      {(questions) => <QuestionForm {...props} questions={questions()} />}
    </Show>
  );
}

// Card is an approval's content above its buttons. On iPhone the buttons lead
// their row, away from the composer's Stop button beneath its trailing edge.
function Card(props: { label: string; children: JSX.Element; buttons: JSX.Element }) {
  return (
    <article class="approval" aria-label={props.label}>
      <div class="content">{props.children}</div>
      <div class="buttons">{props.buttons}</div>
    </article>
  );
}

// PermissionCard shows the call, then Deny and Allow, with Allow prominent.
// Return alone does not allow, since the card can arrive while the user is
// typing a prompt. Text typed in the reply field denies with the reply as the
// agent's message; Return in the field sends it.
function PermissionCard(props: Props) {
  const control = props.control;
  const ox = useOx();
  const a = () => props.approval;
  const draft = (): ApprovalDraft => control.draft(a());
  const title = () => `Allow ${approval.label(a().request, ox.state.ox_tools)}?`;
  const deny = () => {
    control.deny(a());
    props.onAnswer();
  };
  const allow = () => {
    control.allow(a());
    props.onAnswer();
  };
  return (
    <Card
      label={title()}
      buttons={
        <>
          <input
            type="text"
            class="reply"
            placeholder="Tell the agent what to do instead"
            aria-label="Reply"
            disabled={!control.canAnswer(a())}
            value={draft().reply}
            onInput={(event) => {
              const reply = event.currentTarget.value;
              control.editDraft(a(), (d) => {
                d.reply = reply;
              });
            }}
            onKeyDown={(event) => {
              if (
                event.key === "Enter" &&
                !event.isComposing &&
                !event.metaKey &&
                !event.ctrlKey &&
                !event.altKey &&
                !event.shiftKey &&
                approval.replied(draft().reply)
              ) {
                event.preventDefault();
                deny();
              }
            }}
          />
          <button type="button" class="deny" disabled={!control.canAnswer(a())} onClick={deny}>
            Deny
          </button>
          <button type="button" class="allow prominent" disabled={!control.canAllow(a())} onClick={allow}>
            Allow
          </button>
        </>
      }
    >
      <h3>{title()}</h3>
      <div class="call">
        <Show
          when={approval.detail(a().request, ox.state.ox_tools)}
          fallback={<p class="subject mono">{approval.subject(a().request, ox.state.ox_tools)}</p>}
        >
          {(detail) => (
            <>
              <p class="subject">{approval.subject(a().request, ox.state.ox_tools)}</p>
              <pre class="call-detail">{detail()}</pre>
            </>
          )}
        </Show>
      </div>
    </Card>
  );
}

// QuestionForm answers an AskUserQuestion call one question at a time.
// Options are rows that check when chosen, one at a time unless the question
// takes several. Next waits for an answer to the shown question, and Submit,
// on the last, allows with the answers; Decline denies. Return belongs to the
// prompt beneath the form, so it advances only from the Other field.
function QuestionForm(props: Props & { questions: Question[] }) {
  const control = props.control;
  const id = createUniqueId();
  // An approval's input never changes, so its questions are fixed.
  const questions = untrack(() => props.questions);
  const form = () => control.draft(props.approval).form;
  const page = () => form().page;
  const last = () => page() === questions.length - 1;
  const change = (edit: (form: approval.FormDraft) => void) => control.editDraft(props.approval, (d) => edit(d.form));
  const submit = () => {
    const response = approval.response(form(), snapshot(props.approval.request.input), questions);
    if (!response) return;
    control.answer(props.approval, response);
    props.onAnswer();
  };
  const advance = () => {
    if (last()) submit();
    else if (approval.currentAnswered(form(), questions))
      change((f) => {
        f.page = page() + 1;
      });
  };
  const question = createMemo(() => questions[page()]);
  const answer = (): QuestionAnswer => form().answers[page()];
  let options!: HTMLDivElement;
  createEffect(
    page,
    () => {
      flush();
      (
        options.querySelector<HTMLButtonElement>('button[aria-pressed="true"]') ??
        options.querySelector<HTMLButtonElement>("button")
      )?.focus();
    },
    { defer: true },
  );
  return (
    <Card
      label={question().question}
      buttons={
        <>
          <Show when={questions.length > 1}>
            <span class="position">
              {page() + 1} of {questions.length}
            </span>
          </Show>
          <button
            type="button"
            class="decline"
            disabled={!control.canAnswer(props.approval)}
            onClick={() => {
              control.deny(props.approval);
              props.onAnswer();
            }}
          >
            Decline
          </button>
          <Show when={questions.length > 1}>
            <button
              type="button"
              class="back"
              disabled={page() === 0 || !control.canAnswer(props.approval)}
              onClick={() =>
                change((f) => {
                  f.page = page() - 1;
                })
              }
            >
              Back
            </button>
          </Show>
          <button
            type="button"
            class="next prominent"
            disabled={
              !control.canAnswer(props.approval) ||
              (last() ? !approval.allAnswered(form(), questions) : !approval.currentAnswered(form(), questions))
            }
            onClick={advance}
          >
            {last() ? "Submit" : "Next"}
          </button>
        </>
      }
    >
      <hgroup>
        <Show when={question().header}>{(header) => <p class="header">{header()}</p>}</Show>
        <h3 id={`${id}-question`}>{question().question}</h3>
      </hgroup>
      {/* biome-ignore lint/a11y/useSemanticElements: the options are toggle buttons the question names, which a fieldset's legend cannot. */}
      <div ref={options} class="options" role="group" aria-labelledby={`${id}-question`}>
        <For each={question().options} keyed={(option) => option.label}>
          {(option) => {
            const on = () => answer().labels.includes(option().label);
            return (
              <button
                type="button"
                class="option"
                aria-pressed={on() ? "true" : "false"}
                disabled={!control.canAnswer(props.approval)}
                onClick={() => change((f) => approval.pick(f, option().label, !on(), question(), page()))}
              >
                <span class="text">
                  <span class="label">{option().label}</span>
                  <Show when={option().description}>{(text) => <span class="description">{text()}</span>}</Show>
                  <Show when={option().preview}>
                    {(text) => (
                      <span class="preview">
                        <Markdown text={text()} />
                      </span>
                    )}
                  </Show>
                </span>
                <Icon name="checkmark" />
              </button>
            );
          }}
        </For>
        <div class={["option", "other", { on: answer().other }]}>
          <input
            type="text"
            placeholder="Other"
            aria-label="Other answer"
            disabled={!control.canAnswer(props.approval)}
            value={answer().text}
            onInput={(event) => {
              const text = event.currentTarget.value;
              change((f) => approval.setText(f, text, question(), page()));
            }}
            onKeyDown={(event) => {
              if (
                event.key === "Enter" &&
                !event.isComposing &&
                !event.metaKey &&
                !event.ctrlKey &&
                !event.altKey &&
                !event.shiftKey
              ) {
                event.preventDefault();
                advance();
              }
            }}
          />
          <button
            type="button"
            class="check"
            aria-label="Other"
            aria-pressed={answer().other ? "true" : "false"}
            disabled={!control.canAnswer(props.approval)}
            onClick={() => change((f) => approval.setOther(f, !answer().other, question(), page()))}
          >
            <Icon name="checkmark" />
          </button>
        </div>
      </div>
    </Card>
  );
}
