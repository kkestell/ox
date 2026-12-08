import { createUniqueId, onSettled, Show } from "solid-js";

// Alert is a modal message with one button, like SwiftUI's .alert. Escape
// and the button close it, and onClose reports that.
export function Alert(props: { title: string; message?: string; button?: string; onClose(): void }) {
  const id = createUniqueId();
  let dialog!: HTMLDialogElement;
  onSettled(() => dialog.showModal());
  return (
    <dialog
      ref={dialog}
      class="alert"
      role="alertdialog"
      aria-labelledby={`${id}-title`}
      aria-describedby={props.message ? `${id}-message` : undefined}
      onClose={() => props.onClose()}
    >
      <form method="dialog">
        <h2 id={`${id}-title`}>{props.title}</h2>
        <Show when={props.message}>
          {(message) => (
            <p id={`${id}-message`} class="description">
              {message()}
            </p>
          )}
        </Show>
        <button type="submit" class="primary" autofocus>
          {props.button ?? "OK"}
        </button>
      </form>
    </dialog>
  );
}

// ConfirmationDialog asks before an action, like SwiftUI's
// .confirmationDialog: Cancel, and a button that takes the action. A
// destructive action's button is red. Either button, and Escape, close it.
export function ConfirmationDialog(props: {
  title: string;
  message: string;
  button: string;
  destructive?: boolean;
  onConfirm(): void;
  onClose(): void;
}) {
  const id = createUniqueId();
  let dialog!: HTMLDialogElement;
  onSettled(() => dialog.showModal());
  return (
    <dialog
      ref={dialog}
      class="alert"
      role="alertdialog"
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-message`}
      onClose={() => {
        if (dialog.returnValue === "confirm") props.onConfirm();
        props.onClose();
      }}
    >
      <form method="dialog">
        <h2 id={`${id}-title`}>{props.title}</h2>
        <p id={`${id}-message`} class="description">
          {props.message}
        </p>
        <button type="submit" value="cancel" class="outline">
          Cancel
        </button>
        <button type="submit" value="confirm" class={props.destructive ? "destructive" : "primary"}>
          {props.button}
        </button>
      </form>
    </dialog>
  );
}
