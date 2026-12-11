import { Check, Circle, CircleHelp, ShieldAlert } from "lucide-react";
import { type ComponentProps, type KeyboardEvent, useCallback, useId, useRef, useState } from "react";
import styles from "./ApprovalCard.module.css";
import {
  allow,
  type ApprovalCard as Card,
  chooseOther,
  decline,
  denial,
  nextQuestion,
  type PermissionField,
  permissionDetails,
  permissionKey,
  pick,
  pickDigit,
  previousQuestion,
  type Questionnaire,
  questionDraft,
  questionMarks,
  questionResponse,
  questionStep,
} from "./approval.ts";
import { Button } from "./Button.tsx";
import composerStyles from "./Composer.module.css";
import { approveSession } from "./calls.ts";
import { classNames } from "./classNames.ts";
import type { Layout } from "./layout.ts";
import type { ApprovalResponse, Catalog } from "./protocol.ts";
import { canAnswerApproval, frontApproval, useOx } from "./store.ts";

type Answer = (response: ApprovalResponse) => void;

export function SessionApproval({
  id,
  count,
  layout,
  active,
  onAnswered,
}: {
  id: string;
  count: number;
  layout: Layout;
  active: boolean;
  onAnswered: () => void;
}) {
  const card = useOx((s) => frontApproval(s, id));
  const catalog = useOx((s) => s.catalog?.ox_tools);
  const ready = useOx((s) => !!card && canAnswerApproval(s, id, card.request_id));
  if (!card) return null;
  const onAnswer: Answer = (response) => {
    if (approveSession(id, card.request_id, response)) onAnswered();
  };
  const key = JSON.stringify([id, card.request_id]);
  return card.kind === "question" ? (
    <QuestionCard key={key} card={card} active={active} disabled={!ready} onAnswer={onAnswer} />
  ) : (
    <PermissionCard
      key={key}
      card={card}
      catalog={catalog}
      count={count}
      layout={layout}
      active={active}
      disabled={!ready}
      onAnswer={onAnswer}
    />
  );
}

// Return in a text field uses the form's explicit action, not the composer.
function returnAction(event: KeyboardEvent<HTMLElement>, action: () => void) {
  if (event.key !== "Enter") return;
  event.stopPropagation();
  if (event.nativeEvent.isComposing) return;
  event.preventDefault();
  action();
}

function useCardFocus(active: boolean) {
  return useCallback(
    (form: HTMLFormElement | null) => {
      // Removing a focused box or card leaves focus on body. A surviving control keeps it.
      if (active && document.activeElement === document.body) form?.focus({ preventScroll: true });
    },
    [active],
  );
}

function plainKey(event: KeyboardEvent<HTMLElement>) {
  return (
    !event.defaultPrevented &&
    !event.nativeEvent.isComposing &&
    !event.repeat &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.altKey &&
    !event.shiftKey
  );
}

function PermissionFields({ fields }: { fields: PermissionField[] }) {
  return (
    <dl className={styles.arguments}>
      {fields.map(({ key, label, value }) => (
        <div key={key}>
          <dt>{label}:</dt> <dd>{Array.isArray(value) ? <PermissionFields fields={value} /> : value}</dd>
        </div>
      ))}
    </dl>
  );
}

function PermissionCard({
  card,
  catalog,
  count,
  layout,
  active,
  disabled,
  onAnswer,
}: {
  card: Exclude<Card, Questionnaire>;
  count: number;
  layout: Layout;
  active: boolean;
  catalog?: Catalog["ox_tools"];
  disabled: boolean;
  onAnswer: Answer;
}) {
  const [reply, setReply] = useState("");
  const focus = useCardFocus(active);
  const desktop = layout === "desktop";
  const details = card.kind === "permission" ? permissionDetails(card, catalog) : undefined;
  const deny = () => {
    if (!disabled) onAnswer(denial(reply));
  };
  const allowButton = card.kind === "permission" && (
    <Button variant="prominent" disabled={!!reply} onClick={() => onAnswer(allow(card))}>
      Allow
    </Button>
  );
  return (
    <form
      ref={focus}
      tabIndex={-1}
      className={styles.form}
      aria-label="Permission request"
      onKeyDown={(event) => {
        if (!active || disabled || !plainKey(event)) return;
        const key = permissionKey(event.key, reply, event.target instanceof HTMLTextAreaElement);
        if (!key) return;
        event.preventDefault();
        if (key === "deny") deny();
        else if (card.kind === "permission") onAnswer(allow(card));
      }}
      onSubmit={(event) => {
        event.preventDefault();
        deny();
      }}
    >
      <fieldset disabled={disabled} className={styles.fields}>
        <div className={classNames(composerStyles.card, styles.card)}>
          <div className={styles.title}>
            <ShieldAlert aria-hidden />
            <h2>{details?.title ?? "Unsupported approval request"}</h2>
            {count > 1 && <span>1 of {count}</span>}
          </div>
          {details && (
            <div className={styles.detail}>
              {details.summary && <p>{details.summary}</p>}
              {details.command && <pre>{details.command}</pre>}
              {details.fields.length > 0 && <PermissionFields fields={details.fields} />}
            </div>
          )}
        </div>
        <div className={classNames(composerStyles.surface, styles.actions, styles.permissionActions)}>
          <textarea
            rows={1}
            className={styles.reply}
            aria-label="Reply"
            placeholder="Reply"
            value={reply}
            onChange={(event) => setReply(event.target.value)}
            onKeyDown={(event) => returnAction(event, deny)}
          />
          {!desktop && allowButton}
          <Button type="submit">Deny</Button>
          {desktop && allowButton}
        </div>
      </fieldset>
    </form>
  );
}

function Choice(props: ComponentProps<"input">) {
  return (
    <span className={styles.choice}>
      <input {...props} />
      {props.type === "checkbox" && <Check aria-hidden />}
    </span>
  );
}

function QuestionCard({
  card,
  active,
  disabled,
  onAnswer,
}: {
  card: Questionnaire;
  active: boolean;
  disabled: boolean;
  onAnswer: Answer;
}) {
  const focus = useCardFocus(active);
  const other = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState(() => questionDraft(card));
  const id = useId();
  const q = card.questions[draft.page];
  const a = draft.answers[draft.page];
  const step = questionStep(draft, card);
  const advance = () => {
    if (disabled || !step.enabled) return;
    if (!step.last) setDraft((d) => nextQuestion(d, card));
    else {
      const response = questionResponse(draft, card);
      if (response) onAnswer(response);
    }
  };
  const type = q.multiSelect ? "checkbox" : "radio";
  const marks = questionMarks(draft, card);
  return (
    <form
      key={draft.page}
      ref={focus}
      tabIndex={-1}
      className={styles.form}
      aria-label="Question form"
      onKeyDown={(event) => {
        if (!active || disabled) return;
        if (event.key === "Enter" && event.repeat) {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        if (event.key === "Enter" && !(event.target instanceof HTMLButtonElement)) return returnAction(event, advance);
        if (event.target === other.current || !plainKey(event)) return;
        const picked = pickDigit(draft, card, event.key);
        if (!picked) return;
        event.preventDefault();
        if (picked === "other") other.current?.focus();
        else {
          if (picked.page === draft.page) document.getElementById(`${id}-choice-${event.key}`)?.focus();
          setDraft(picked);
        }
      }}
      onSubmit={(event) => {
        event.preventDefault();
        advance();
      }}
    >
      <fieldset className={styles.fields} disabled={disabled} aria-labelledby={id}>
        <div className={classNames(composerStyles.card, styles.card)}>
          <div className={styles.steps}>
            <CircleHelp aria-hidden />
            <h2>{q.header || `Question ${draft.page + 1}`}</h2>
            {card.questions.map((question, index) => {
              if (index === draft.page) return null;
              const Mark = marks[index] ? Check : Circle;
              return (
                <span className={styles.mark} key={question.question}>
                  <Mark role="img" aria-label={marks[index] ? "Answered" : "Unanswered"} />
                  {question.header || `Question ${index + 1}`}
                </span>
              );
            })}
            {step.paged && (
              <span className={styles.count}>
                {draft.page + 1} of {card.questions.length}
              </span>
            )}
          </div>
          <p id={id}>{q.question}</p>
          <div className={styles.options}>
            {q.options.map((option, index) => {
              const choice = `${id}-choice-${index + 1}`;
              const description = option.description ? `${id}-${index}-description` : undefined;
              const preview = option.preview ? `${id}-${index}-preview` : undefined;
              return (
                <label htmlFor={choice} className={styles.option} key={option.label}>
                  <Choice
                    id={choice}
                    type={type}
                    name="choice"
                    aria-label={option.label}
                    aria-describedby={[description, preview].filter(Boolean).join(" ") || undefined}
                    checked={a.labels.includes(option.label)}
                    onChange={(event) => setDraft(pick(draft, q, option.label, event.target.checked))}
                  />
                  <span>
                    {option.label}
                    {description && (
                      <span id={description} className={styles.description}>
                        {option.description}
                      </span>
                    )}
                    {preview && <pre id={preview}>{option.preview}</pre>}
                  </span>
                </label>
              );
            })}
            <div className={styles.other}>
              <label htmlFor={`${id}-other`} className={styles.otherChoice}>
                <Choice
                  id={`${id}-other`}
                  type={type}
                  name="choice"
                  aria-label="Other"
                  checked={a.other}
                  onChange={(event) => setDraft(chooseOther(draft, q, event.target.checked))}
                />
              </label>
              <label className={styles.otherField}>
                <input
                  ref={other}
                  className={styles.otherText}
                  aria-label="Other answer"
                  placeholder="Other…"
                  value={a.text}
                  onChange={(event) => setDraft(chooseOther(draft, q, event.target.value))}
                />
              </label>
            </div>
          </div>
        </div>
        <div className={classNames(composerStyles.surface, styles.actions)}>
          <Button className={styles.decline} onClick={() => onAnswer(decline)}>
            Decline
          </Button>
          {step.paged && (
            <Button disabled={!step.back} onClick={() => setDraft(previousQuestion)}>
              Back
            </Button>
          )}
          <Button type="submit" variant="prominent" disabled={!step.enabled}>
            {/* Both labels take space, so the button keeps its width as its label changes. */}
            <span className={styles.labels}>
              <span className={step.last ? undefined : styles.unseen}>Submit</span>
              <span className={step.last ? styles.unseen : undefined}>Next</span>
            </span>
          </Button>
        </div>
      </fieldset>
    </form>
  );
}
