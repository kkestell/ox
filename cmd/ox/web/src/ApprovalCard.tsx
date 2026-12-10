import { Check } from "lucide-react";
import { type KeyboardEvent, useId, useState } from "react";
import styles from "./ApprovalCard.module.css";
import {
  allow,
  type ApprovalCard as Card,
  chooseOther,
  decline,
  denial,
  nextQuestion,
  permissionDetails,
  pick,
  previousQuestion,
  type Questionnaire,
  questionDraft,
  questionResponse,
  questionStep,
} from "./approval.ts";
import { Button } from "./Button.tsx";
import composerStyles from "./Composer.module.css";
import { approveSession } from "./calls.ts";
import { classNames } from "./classNames.ts";
import type { ApprovalResponse, Catalog } from "./protocol.ts";
import { canAnswerApproval, frontApproval, useOx } from "./store.ts";

type Answer = (response: ApprovalResponse) => void;

export function SessionApproval({ id, onAnswered }: { id: string; onAnswered: () => void }) {
  const card = useOx((s) => frontApproval(s, id));
  const catalog = useOx((s) => s.catalog?.ox_tools);
  const ready = useOx((s) => !!card && canAnswerApproval(s, id, card.request_id));
  if (!card) return null;
  const onAnswer: Answer = (response) => {
    if (approveSession(id, card.request_id, response)) onAnswered();
  };
  const key = JSON.stringify([id, card.request_id]);
  return card.kind === "question" ? (
    <QuestionCard key={key} card={card} disabled={!ready} onAnswer={onAnswer} />
  ) : (
    <PermissionCard key={key} card={card} catalog={catalog} disabled={!ready} onAnswer={onAnswer} />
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

function PermissionCard({
  card,
  catalog,
  disabled,
  onAnswer,
}: {
  card: Exclude<Card, Questionnaire>;
  catalog?: Catalog["ox_tools"];
  disabled: boolean;
  onAnswer: Answer;
}) {
  const [reply, setReply] = useState("");
  const details = card.kind === "permission" ? permissionDetails(card, catalog) : undefined;
  const deny = () => {
    if (!disabled) onAnswer(denial(reply));
  };
  return (
    <form
      className={classNames(composerStyles.backCard, styles.card)}
      aria-label="Permission request"
      onSubmit={(event) => {
        event.preventDefault();
        deny();
      }}
    >
      <fieldset disabled={disabled} className={styles.fields}>
        <h2>{details ? `Allow ${details.label}?` : "Unsupported approval request"}</h2>
        {details?.summary && <p>{details.summary}</p>}
        {(details?.command || details?.arguments) && (
          <div className={styles.detail}>
            {details.command && <pre>{details.command}</pre>}
            {details.arguments && <pre>{details.arguments}</pre>}
          </div>
        )}
        {!details && <p>This request cannot be displayed safely. You can deny it.</p>}
        <div className={styles.permissionActions}>
          <input
            className={styles.text}
            aria-label="Reply"
            placeholder="Tell the agent what to do instead"
            value={reply}
            onChange={(event) => setReply(event.target.value)}
            onKeyDown={(event) => returnAction(event, deny)}
          />
          <Button type="submit">Deny</Button>
          {card.kind === "permission" && (
            <Button variant="prominent" className={styles.advance} onClick={() => onAnswer(allow(card))}>
              Allow
            </Button>
          )}
        </div>
      </fieldset>
    </form>
  );
}

function QuestionCard({ card, disabled, onAnswer }: { card: Questionnaire; disabled: boolean; onAnswer: Answer }) {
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
  return (
    <form
      className={classNames(composerStyles.backCard, styles.card)}
      aria-label="Question form"
      onKeyDown={(event) => {
        if (event.target instanceof HTMLInputElement) returnAction(event, advance);
      }}
      onSubmit={(event) => {
        event.preventDefault();
        advance();
      }}
    >
      <fieldset className={styles.fields} disabled={disabled}>
        <legend className={styles.legend}>
          {q.header && <span className={styles.header}>{q.header}</span>}
          <span className={styles.question}>{q.question}</span>
        </legend>
        <div className={styles.options}>
          {q.options.map((option, index) => {
            const description = option.description ? `${id}-${index}-description` : undefined;
            const preview = option.preview ? `${id}-${index}-preview` : undefined;
            return (
              <label className={styles.option} key={option.label}>
                <span>
                  {option.label}
                  {description && (
                    <span id={description} className={styles.description}>
                      {option.description}
                    </span>
                  )}
                  {preview && <pre id={preview}>{option.preview}</pre>}
                </span>
                <input
                  type={type}
                  name="choice"
                  aria-label={option.label}
                  aria-describedby={[description, preview].filter(Boolean).join(" ") || undefined}
                  checked={a.labels.includes(option.label)}
                  onChange={(event) => setDraft((d) => pick(d, q, option.label, event.target.checked))}
                />
                <Check aria-hidden />
              </label>
            );
          })}
          <label className={styles.option}>
            <span className={styles.description}>Other</span>
            <input
              type={type}
              name="choice"
              checked={a.other}
              onChange={(event) => setDraft((d) => chooseOther(d, q, event.target.checked))}
            />
            <Check aria-hidden />
          </label>
          {a.other && (
            <input
              className={styles.text}
              aria-label="Other answer"
              placeholder="Other answer"
              value={a.text}
              onChange={(event) => setDraft((d) => chooseOther(d, q, true, event.target.value))}
            />
          )}
        </div>
        <div className={styles.questionActions}>
          <Button onClick={() => onAnswer(decline)}>Decline</Button>
          <span className={styles.count}>{step.paged && `${draft.page + 1} of ${card.questions.length}`}</span>
          {step.paged && (
            <Button disabled={!step.back} onClick={() => setDraft(previousQuestion)}>
              Back
            </Button>
          )}
          <Button type="submit" variant="prominent" className={styles.advance} disabled={!step.enabled}>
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
