import { X } from "lucide-react";
import { type ReactNode, useCallback, useId, useLayoutEffect, useRef, useState } from "react";
import { Button, IconButton } from "./Button.tsx";
import { classNames } from "./classNames.ts";
import styles from "./Dialog.module.css";

type DialogProps = { title: string; message: string; onClose: () => void };

// Only a confirmation takes the phone's bottom placement. Settings has an
// ordinary form instead of the closing form used by alerts and prompts.
export function Modal({
  kind,
  title,
  message,
  onClose,
  onConfirm,
  children,
}: {
  kind: "alert" | "confirmation" | "prompt" | "settings" | "lightbox";
  title: string;
  message?: string;
  onClose: () => void;
  onConfirm?: () => void;
  children: ReactNode | ((close: () => void) => ReactNode);
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const close = useCallback(() => ref.current!.close(), []);
  const content = typeof children === "function" ? children(close) : children;
  const heading = useId();
  const description = useId();
  useLayoutEffect(() => {
    ref.current!.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      role={kind === "alert" || kind === "confirmation" ? "alertdialog" : undefined}
      aria-labelledby={kind === "lightbox" ? undefined : heading}
      aria-label={kind === "lightbox" ? title : undefined}
      aria-describedby={message === undefined ? undefined : description}
      className={classNames(
        styles.modal,
        kind === "confirmation" && styles.confirmation,
        kind === "lightbox" && styles.lightbox,
      )}
      onClick={(event) => {
        if (kind === "lightbox" && event.target === event.currentTarget) event.currentTarget.close();
      }}
      onClose={(event) => {
        if (event.currentTarget.returnValue === "confirm") onConfirm?.();
        onClose();
      }}
    >
      {kind === "lightbox" ? (
        <IconButton icon={X} label="Close Image" className={styles.lightboxClose} onClick={close} />
      ) : (
        <h2 id={heading}>{title}</h2>
      )}
      {message !== undefined && <p id={description}>{message}</p>}
      {kind === "settings" || kind === "lightbox" ? (
        content
      ) : (
        <form className={styles.closingForm} method="dialog">
          {content}
        </form>
      )}
    </dialog>
  );
}

export function Alert(props: DialogProps) {
  return (
    <Modal kind="alert" {...props}>
      <Button type="submit" variant="prominent" autoFocus>
        OK
      </Button>
    </Modal>
  );
}

export function Confirmation({
  action,
  destructive,
  ...props
}: DialogProps & { action: string; destructive?: boolean; onConfirm: () => void }) {
  return (
    <Modal kind="confirmation" {...props}>
      <Button type="submit" value="cancel" autoFocus>
        Cancel
      </Button>
      <Button type="submit" value="confirm" variant={destructive ? "destructive" : "prominent"}>
        {action}
      </Button>
    </Modal>
  );
}

// Prompt asks for one line of text, starting from value, in a field that takes
// focus as the first control in the dialog. Its action is the
// form's only submit button, so Return in the field submits it, and does
// nothing while accepts refuses the text. verbatim disables writing aids for
// fields like a path, where the text must reach oxd exactly as typed.
export function Prompt({
  title,
  message,
  field,
  value = "",
  maxLength,
  verbatim,
  action,
  accepts,
  onSubmit,
  onClose,
}: {
  title: string;
  message?: string;
  field: string;
  value?: string;
  maxLength?: number;
  verbatim?: boolean;
  action: string;
  accepts: (text: string) => boolean;
  onSubmit: (text: string) => void;
  onClose: () => void;
}) {
  const [text, setText] = useState(value);
  return (
    <Modal kind="prompt" title={title} message={message} onClose={onClose} onConfirm={() => onSubmit(text)}>
      <input
        className={styles.field}
        type="text"
        aria-label={field}
        placeholder={field}
        value={text}
        maxLength={maxLength}
        autoComplete="off"
        autoCapitalize={verbatim ? "none" : undefined}
        autoCorrect={verbatim ? "off" : undefined}
        spellCheck={verbatim ? false : undefined}
        onChange={(event) => setText(event.target.value)}
      />
      <Button onClick={(event) => event.currentTarget.closest("dialog")!.close()}>Cancel</Button>
      <Button type="submit" value="confirm" variant="prominent" disabled={!accepts(text)}>
        {action}
      </Button>
    </Modal>
  );
}
