import { ArrowUp, ImagePlus, ListPlus, Square } from "lucide-react";
import { useRef } from "react";
import { IconButton } from "./Button";
import styles from "./Composer.module.css";
import { Previews } from "./Images";
import { keyboardOnScreen } from "./keyboard";
import { blank } from "./model";
import { useSkillMenu } from "./SkillMenu";

/**
 * The files a paste brings, unless it is of rich text, which some apps copy
 * with a picture of it.
 */
function pasted(data: DataTransfer) {
  const text = ["text/plain", "text/html"];
  return text.every((type) => data.types.includes(type)) ? [] : [...data.files];
}

/** Puts the caret after the text, in view, where the user goes on writing. */
function caretToEnd(editor: HTMLTextAreaElement | null) {
  if (!editor) return;
  editor.setSelectionRange(editor.value.length, editor.value.length);
  editor.scrollTop = editor.scrollHeight;
}

/**
 * Where the user writes a prompt and attaches images, by picking or pasting
 * them. Return sends it and Shift-Return starts a new line. Given `onStop`, as
 * while a turn runs, Stop shows beside the send button, which `sendLabel`
 * names. Given `onQueue`, a button and Command-Return or Control-Return queue
 * the prompt instead. A `/` at the start brings up the skills in `directory`.
 */
export function Composer({
  text,
  images,
  directory,
  placeholder,
  readOnly = false,
  sendLabel = "Send",
  sendDisabled,
  onChange,
  onSubmit,
  onQueue,
  onStop,
}: {
  text: string;
  images: readonly File[];
  /** Where the prompt's agent works. */
  directory: string;
  placeholder: string;
  /** Whether the prompt cannot change, as while it is being sent. */
  readOnly?: boolean;
  sendLabel?: string;
  /** Whether a prompt cannot be sent now; it stays editable. */
  sendDisabled: boolean;
  onChange: (change: { text: string } | { images: readonly File[] }) => void;
  onSubmit: () => void;
  onQueue?: (() => void) | undefined;
  onStop?: (() => void) | undefined;
}) {
  const picker = useRef<HTMLInputElement>(null);
  const sendable = !sendDisabled && !blank({ text, images });
  const skills = useSkillMenu(text, directory, (completed) =>
    onChange({ text: completed }),
  );
  const attach = (files: readonly File[]) =>
    onChange({ images: [...images, ...files] });
  return (
    <form
      className={styles.surface}
      onSubmit={(event) => {
        event.preventDefault();
        if (sendable) onSubmit();
      }}
    >
      {!readOnly && skills.menu && (
        <div className={styles.skills}>{skills.menu}</div>
      )}
      <Previews
        files={images}
        onChange={readOnly ? undefined : (left) => onChange({ images: left })}
      />
      <input
        ref={picker}
        type="file"
        aria-label="Images"
        accept="image/*"
        multiple
        hidden
        onChange={({ currentTarget: input }) => {
          attach([...(input.files ?? [])]);
          // So that picking the same file again is a change.
          input.value = "";
        }}
      />
      <IconButton
        icon={ImagePlus}
        label="Attach Images"
        disabled={readOnly}
        onClick={() => picker.current?.click()}
      />
      <textarea
        ref={caretToEnd}
        className={styles.editor}
        aria-label="Prompt"
        aria-autocomplete="list"
        {...skills.attributes}
        placeholder={placeholder}
        value={text}
        rows={1}
        readOnly={readOnly}
        // Not on a phone, where the keyboard would cover the conversation.
        autoFocus={!keyboardOnScreen()}
        onChange={(event) => onChange({ text: event.target.value })}
        onPaste={(event) => {
          const files = pasted(event.clipboardData);
          if (files.length === 0) return;
          event.preventDefault();
          if (!readOnly) attach(files);
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (!readOnly && skills.onKeyDown(event)) return;
          if (event.key !== "Enter" || event.shiftKey) return;
          event.preventDefault();
          if (onQueue && (event.metaKey || event.ctrlKey)) {
            if (sendable) onQueue();
          } else event.currentTarget.form?.requestSubmit();
        }}
      />
      {onQueue && (
        <IconButton
          icon={ListPlus}
          label="Queue for After This Turn"
          disabled={!sendable}
          onClick={onQueue}
        />
      )}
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
