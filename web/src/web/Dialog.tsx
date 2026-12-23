import { useId, useLayoutEffect, useRef, useState } from "react";
import { Button } from "./Button";
import styles from "./Dialog.module.css";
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
        message: "Sessions in a workspace start in its folder.",
      };
  }
}

/**
 * The dialog the model shows: an alert, a question, or the prompt for a
 * workspace's path. Add is the form's only submit button, so Return adds, and does
 * nothing until the path is absolute. Writing aids are off: the path reaches
 * the server as typed.
 */
export function AppDialog({ dialog }: { dialog: Dialog }) {
  const ref = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const description = useId();
  const [path, setPath] = useState("");
  useLayoutEffect(() => {
    ref.current?.showModal();
  }, []);
  const { title, message } = wording(dialog);
  const cancel = () => ref.current?.close();
  return (
    <dialog
      ref={ref}
      role={dialog.kind === "addWorkspace" ? undefined : "alertdialog"}
      aria-labelledby={heading}
      aria-describedby={description}
      className={styles.modal}
      onClose={(event) => {
        store.closeDialog();
        if (!event.currentTarget.returnValue) return;
        if (dialog.kind === "addWorkspace") {
          void store.addWorkspace(path, dialog.draft);
        }
        if (dialog.kind === "unpair") void store.unpairDevices();
      }}
    >
      <h2 id={heading}>{title}</h2>
      <p id={description}>{message}</p>
      <form className={styles.form} method="dialog">
        {dialog.kind === "alert" && (
          <Button type="submit" variant="prominent" autoFocus>
            OK
          </Button>
        )}
        {dialog.kind === "unpair" && (
          <>
            <Button autoFocus onClick={cancel}>
              Cancel
            </Button>
            <Button type="submit" value="unpair" variant="prominent">
              Unpair
            </Button>
          </>
        )}
        {dialog.kind === "addWorkspace" && (
          <>
            <input
              className={styles.field}
              type="text"
              aria-label="Absolute path"
              placeholder="Absolute path"
              value={path}
              autoFocus
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              onChange={(event) => setPath(event.target.value)}
            />
            <Button onClick={cancel}>Cancel</Button>
            <Button
              type="submit"
              value="add"
              variant="prominent"
              disabled={!path.startsWith("/")}
            >
              Add
            </Button>
          </>
        )}
      </form>
    </dialog>
  );
}
