import { useId, useLayoutEffect, useRef, useState } from "react";
import { Button } from "./Button";
import styles from "./Dialog.module.css";
import { folderName } from "./groups";
import { type Dialog, store } from "./store";

function deletedToo(children: number) {
  if (children === 0) return "";
  const sessions =
    children === 1 ? "child session" : `${children} child sessions`;
  return `This also deletes its ${sessions}. `;
}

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
        message: "Enter the folder’s path on the Mac running Ox.",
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
    case "removeMcpServer":
      return {
        title: `Remove “${dialog.name}”?`,
        message: "Agents lose its tools, and Ox forgets its variables.",
      };
    case "renameSession":
      return {
        title: "Rename Session",
        message: "Ox and the agent won’t change a title you choose.",
      };
    case "deleteSession":
      return {
        title: `Delete “${dialog.title}”?`,
        message: `${deletedToo(dialog.children)}You can’t undo this. Files in the workspace stay.`,
      };
  }
}

/** What the button that does what each question asks says. */
const actions = {
  unpair: "Unpair",
  addWorkspace: "Add",
  renameWorkspace: "Rename",
  removeWorkspace: "Remove",
  removeMcpServer: "Remove",
  renameSession: "Rename",
  deleteSession: "Delete",
} as const;

/**
 * The dialog the model shows: an alert, a question, or the prompt for a
 * workspace's path or name or a session's title. The form has one submit
 * button, so Return in a field presses it. Writing aids are off: the text
 * reaches oxd as typed.
 */
export function AppDialog({ dialog }: { dialog: Dialog }) {
  const ref = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const description = useId();
  const [text, setText] = useState(
    dialog.kind === "renameWorkspace"
      ? dialog.name
      : dialog.kind === "renameSession"
        ? dialog.title
        : "",
  );
  const field = {
    addWorkspace: "Absolute path",
    renameWorkspace: "Name",
    renameSession: "Title",
    removeWorkspace: null,
    removeMcpServer: null,
    deleteSession: null,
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
            break;
          case "removeMcpServer":
            void store.removeMcpServer(dialog.name);
            break;
          case "renameSession":
            void store.renameSession(dialog.session, text);
            break;
          case "deleteSession":
            void store.deleteSession(dialog.session);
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
              variant={
                dialog.kind === "deleteSession" ? "destructive" : "prominent"
              }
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
