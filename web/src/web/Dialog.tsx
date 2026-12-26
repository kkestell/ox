import { useId, useLayoutEffect, useRef, useState } from "react";
import { Button } from "./Button";
import styles from "./Dialog.module.css";
import { folderName } from "./groups";
import { type Dialog, store } from "./store";

function wording(dialog: Dialog) {
  switch (dialog.kind) {
    case "alert":
      return dialog;
    case "unpair":
      return {
        title: "Unpair All Devices?",
        message:
          "Every device is disconnected and stays out until it scans the new code.",
      };
    case "addWorkspace":
      return {
        title: "Add Workspace",
        message: "Enter the folder’s path on the Mac running Ur.",
      };
    case "renameWorkspace":
      return {
        title: "Rename Workspace",
        message: `Leave the name empty to use the folder name, “${folderName(dialog.path)}”.`,
      };
    case "removeWorkspace":
      return {
        title: `Remove “${dialog.name}”?`,
        message: "The folder stays on disk.",
      };
  }
}

/** What the button that does what each question asks says. */
const actions = {
  unpair: "Unpair",
  addWorkspace: "Add",
  renameWorkspace: "Rename",
  removeWorkspace: "Remove",
} as const;

/**
 * The dialog the model shows: an alert, a question, or the prompt for a
 * workspace's path or name. The form has one submit button, so Return in a
 * field presses it. Writing aids are off: the text reaches urd as typed.
 */
export function AppDialog({ dialog }: { dialog: Dialog }) {
  const ref = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const description = useId();
  const [text, setText] = useState(
    dialog.kind === "renameWorkspace" ? dialog.name : "",
  );
  const field = {
    addWorkspace: "Absolute path",
    renameWorkspace: "Name",
    removeWorkspace: null,
    unpair: null,
    alert: null,
  }[dialog.kind];
  useLayoutEffect(() => {
    ref.current?.showModal();
  }, []);
  const { title, message } = wording(dialog);
  const cancel = () => ref.current?.close();
  return (
    <dialog
      ref={ref}
      role={field === null ? "alertdialog" : undefined}
      aria-labelledby={heading}
      aria-describedby={description}
      className={styles.modal}
      onClose={(event) => {
        store.closeDialog();
        if (!event.currentTarget.returnValue) return;
        switch (dialog.kind) {
          case "alert":
            break;
          case "unpair":
            void store.unpairDevices();
            break;
          case "addWorkspace":
            void store.addWorkspace(text, dialog.draft);
            break;
          case "renameWorkspace":
            void store.renameWorkspace(dialog.path, text);
            break;
          case "removeWorkspace":
            void store.removeWorkspace(dialog.path);
        }
      }}
    >
      <h2 id={heading}>{title}</h2>
      <p id={description}>{message}</p>
      <form className={styles.form} method="dialog">
        {field !== null && (
          <input
            className={styles.field}
            type="text"
            aria-label={field}
            placeholder={field}
            value={text}
            autoFocus
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            onChange={(event) => setText(event.target.value)}
          />
        )}
        {dialog.kind === "alert" ? (
          <Button type="submit" variant="prominent" autoFocus>
            OK
          </Button>
        ) : (
          <>
            <Button autoFocus={field === null} onClick={cancel}>
              Cancel
            </Button>
            <Button
              type="submit"
              value={dialog.kind}
              variant="prominent"
              disabled={dialog.kind === "addWorkspace" && !text.startsWith("/")}
            >
              {actions[dialog.kind]}
            </Button>
          </>
        )}
      </form>
    </dialog>
  );
}
