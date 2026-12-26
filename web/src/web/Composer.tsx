import {
  ArrowUp,
  Check,
  ChevronDown,
  CornerDownRight,
  ListPlus,
  Plus,
  Square,
} from "lucide-react";
import { type ReactNode, useId, useRef } from "react";
import { Button, IconButton } from "./Button";
import { classNames } from "./classNames";
import styles from "./Composer.module.css";
import { Previews } from "./Images";
import { keyboardOnScreen } from "./keyboard";
import { Menu, type MenuHandle, menuTrigger } from "./Menu";
import type { Submit } from "./model";
import { useSkillMenu } from "./SkillMenu";
import { blank, type Composed } from "./unsent";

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

/** What the composer's buttons do besides sending a prompt. */
export type Mode =
  | { kind: "prompt" }
  /** A turn runs. Stop ends it, once it can, and a prompt steers it. */
  | { kind: "turn"; onStop: (() => void) | undefined }
  /** The queued prompt `prompt` is in the composer, to save or leave. */
  | {
      kind: "edit";
      prompt: number;
      onCancel: () => void;
      onSave: () => void;
    }
  /** Nothing can be sent until the user unarchives the session. */
  | { kind: "archived"; onUnarchive: (() => void) | undefined };

const queueLabel = "Queue for After This Turn";

/**
 * Where the user writes a prompt and attaches images, by picking or pasting
 * them, under `children`. Return sends it and Shift-Return starts a new line,
 * as Return does on a phone. During a turn, Command-Return or Control-Return
 * queues it. A `/` at the start brings up the skills in `directory`.
 */
export function Composer({
  text,
  images,
  directory,
  placeholder,
  readOnly = false,
  mode = { kind: "prompt" },
  sendDisabled,
  focuses = true,
  onChange,
  onSubmit,
  children,
}: Composed & {
  /** Where the prompt's agent works. */
  directory: string;
  placeholder: string;
  /** Whether the prompt cannot change, as while it is being sent. */
  readOnly?: boolean;
  mode?: Mode;
  /** Whether a prompt cannot be sent now; it stays editable. */
  sendDisabled: boolean;
  /** Whether the prompt takes the keyboard as it appears. */
  focuses?: boolean;
  onChange: (change: Partial<Composed>) => void;
  onSubmit: (submit: Submit) => void;
  children?: ReactNode;
}) {
  const picker = useRef<HTMLInputElement>(null);
  const written = !blank({ text, images });
  const sendable = !sendDisabled && written;
  const skills = useSkillMenu(text, directory, (completed) =>
    onChange({ text: completed }),
  );
  const attach = (files: readonly File[]) =>
    onChange({ images: [...images, ...files] });
  const submit = (how: Submit) => {
    if (!sendable) return;
    if (mode.kind === "edit") {
      mode.onSave();
      return;
    }
    onSubmit(how);
    // So the reply has the screen.
    if (keyboardOnScreen()) (document.activeElement as HTMLElement).blur();
  };
  const archived = mode.kind === "archived";
  return (
    <form
      className={classNames(styles.surface, archived && styles.archived)}
      onSubmit={(event) => {
        event.preventDefault();
        submit("send");
      }}
    >
      {!readOnly && skills.menu && (
        <div className={styles.skills}>{skills.menu}</div>
      )}
      {children}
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
        icon={Plus}
        label="Attach Images"
        disabled={readOnly}
        onClick={() => picker.current?.click()}
      />
      <textarea
        // Anew for each prompt, so the keyboard goes to it.
        key={mode.kind === "edit" ? mode.prompt : undefined}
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
        autoFocus={focuses && !keyboardOnScreen()}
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
          if (event.key !== "Enter" || event.shiftKey || keyboardOnScreen()) {
            return;
          }
          event.preventDefault();
          const queues =
            mode.kind === "turn" && (event.metaKey || event.ctrlKey);
          submit(queues ? "queue" : "send");
        }}
      />
      {mode.kind === "edit" ? (
        <>
          <Button
            className={styles.cancel}
            disabled={readOnly}
            onClick={mode.onCancel}
          >
            Cancel
          </Button>
          <IconButton
            icon={Check}
            label="Save"
            type="submit"
            className={styles.action}
            disabled={!sendable}
          />
        </>
      ) : mode.kind === "turn" ? (
        <TurnActions
          written={written}
          sendable={sendable}
          onStop={mode.onStop}
          onSubmit={submit}
        />
      ) : (
        <IconButton
          icon={ArrowUp}
          label="Send"
          type="submit"
          className={styles.action}
          disabled={!sendable}
        />
      )}
      {archived && (
        <div className={styles.unarchive}>
          <Button
            variant="prominent"
            disabled={!mode.onUnarchive}
            onClick={mode.onUnarchive}
          >
            Unarchive
          </Button>
        </div>
      )}
    </form>
  );
}

/**
 * Stop, with the ways to send a prompt once one is written: Queue, and Steer
 * with a menu of them all, from the button beside it or a long press.
 */
function TurnActions({
  written,
  sendable,
  onStop,
  onSubmit,
}: {
  written: boolean;
  sendable: boolean;
  onStop: (() => void) | undefined;
  onSubmit: (submit: Submit) => void;
}) {
  const id = useId();
  const menu = useRef<MenuHandle>(null);
  const touch = keyboardOnScreen();
  return (
    <>
      {written && (
        <IconButton
          icon={ListPlus}
          label={queueLabel}
          disabled={!sendable}
          onClick={() => onSubmit("queue")}
        />
      )}
      <IconButton
        icon={Square}
        label="Stop"
        className={classNames(styles.action, styles.stop)}
        disabled={!onStop}
        onClick={onStop}
      />
      {written && !touch && (
        <IconButton
          icon={ChevronDown}
          label="Send Menu"
          aria-haspopup="menu"
          className={styles.more}
          popoverTarget={id}
          disabled={!sendable}
        />
      )}
      {written && (
        <>
          <IconButton
            icon={CornerDownRight}
            label="Steer"
            type="submit"
            className={styles.action}
            disabled={!sendable}
            {...(touch && menuTrigger(menu))}
          />
          <Menu
            id={id}
            ref={menu}
            label="Send Menu"
            {...(!touch && { align: "end" })}
            items={[
              {
                id: "steer",
                label: "Steer Now",
                icon: CornerDownRight,
                onSelect: () => onSubmit("send"),
              },
              {
                id: "queue",
                label: queueLabel,
                icon: ListPlus,
                onSelect: () => onSubmit("queue"),
              },
              {
                id: "stop",
                label: "Stop and Send",
                icon: Square,
                onSelect: () => onSubmit("stopAndSend"),
              },
            ]}
          />
        </>
      )}
    </>
  );
}
