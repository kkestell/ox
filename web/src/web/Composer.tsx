import { ArrowUp, Square } from "lucide-react";
import { IconButton } from "./Button";
import styles from "./Composer.module.css";

/**
 * Where the user writes a prompt. Return sends it and Shift-Return starts a
 * new line. Given `onStop`, as while a turn runs, Stop shows beside the send
 * button, which `sendLabel` names.
 */
export function Composer({
  text,
  placeholder,
  readOnly = false,
  sendLabel = "Send",
  sendDisabled,
  onChange,
  onSubmit,
  onStop,
}: {
  text: string;
  placeholder: string;
  /** Whether the text cannot change, as while it is being sent. */
  readOnly?: boolean;
  sendLabel?: string;
  /** Whether a prompt cannot be sent now; the text stays editable. */
  sendDisabled: boolean;
  onChange: (text: string) => void;
  onSubmit: () => void;
  onStop?: (() => void) | undefined;
}) {
  const sendable = !sendDisabled && text.trim() !== "";
  return (
    <form
      className={styles.surface}
      onSubmit={(event) => {
        event.preventDefault();
        if (sendable) onSubmit();
      }}
    >
      <textarea
        className={styles.editor}
        aria-label="Prompt"
        placeholder={placeholder}
        value={text}
        rows={1}
        readOnly={readOnly}
        autoFocus
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (
            event.key !== "Enter" ||
            event.shiftKey ||
            event.nativeEvent.isComposing
          ) {
            return;
          }
          event.preventDefault();
          event.currentTarget.form?.requestSubmit();
        }}
      />
      {onStop && (
        <IconButton
          icon={Square}
          label="Stop"
          className={styles.action}
          onClick={onStop}
        />
      )}
      <IconButton
        icon={ArrowUp}
        label={sendLabel}
        type="submit"
        className={styles.action}
        disabled={!sendable}
      />
    </form>
  );
}
