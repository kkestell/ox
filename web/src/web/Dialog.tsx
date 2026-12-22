import { useId, useLayoutEffect, useRef, useState } from "react";
import { Button } from "./Button";
import styles from "./Dialog.module.css";
import { type Dialog, store } from "./store";

/**
 * The dialog the model shows: an alert, or the prompt for a workspace's
 * path. Add is the form's only submit button, so Return adds, and does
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
  const alert = dialog.kind === "alert";
  return (
    <dialog
      ref={ref}
      role={alert ? "alertdialog" : undefined}
      aria-labelledby={heading}
      aria-describedby={description}
      className={styles.modal}
      onClose={(event) => {
        store.closeDialog();
        if (dialog.kind === "addWorkspace" && event.currentTarget.returnValue) {
          void store.addWorkspace(path, dialog.draft);
        }
      }}
    >
      <h2 id={heading}>{alert ? dialog.title : "Add Workspace"}</h2>
      <p id={description}>
        {alert
          ? dialog.message
          : "Sessions in a workspace start in its folder."}
      </p>
      <form className={styles.form} method="dialog">
        {alert ? (
          <Button type="submit" variant="prominent" autoFocus>
            OK
          </Button>
        ) : (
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
            <Button
              onClick={(event) =>
                event.currentTarget.closest("dialog")?.close()
              }
            >
              Cancel
            </Button>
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
