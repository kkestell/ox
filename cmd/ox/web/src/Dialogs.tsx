import { createSignal, createUniqueId, onSettled, Show } from "solid-js";

// The dialogs are SwiftUI's alerts and confirmation dialogs: centered alerts
// on both layouts, and confirmations that show as alerts on the Mac and as
// action sheets at the bottom on iPhone. Each opens modal as it mounts, and
// Escape cancels it.

// Alert is a message with an OK button, like SwiftUI's .alert. Escape and the
// button close it, and onClose reports that.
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
        <Show when={props.message}>{(message) => <p id={`${id}-message`}>{message()}</p>}</Show>
        <div class="buttons">
          <button type="submit" class="default" autofocus>
            {props.button ?? "OK"}
          </button>
        </div>
      </form>
    </dialog>
  );
}

// ConfirmationDialog asks before an action, like SwiftUI's
// .confirmationDialog: the action's button, red when it is destructive, and
// Cancel. Either button, and Escape, close it.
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
      class="alert confirmation"
      role="alertdialog"
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-message`}
      onClose={() => {
        if (dialog.returnValue === "confirm") props.onConfirm();
        props.onClose();
      }}
    >
      <form method="dialog">
        <div class="question">
          <h2 id={`${id}-title`}>{props.title}</h2>
          <p id={`${id}-message`}>{props.message}</p>
        </div>
        <div class="buttons">
          <button type="submit" value="confirm" class={props.destructive ? "destructive" : "default"}>
            {props.button}
          </button>
          <button type="submit" value="cancel" class="cancel" autofocus>
            Cancel
          </button>
        </div>
      </form>
    </dialog>
  );
}

// TextFieldAlert is an alert with a text field, like a SwiftUI .alert holding
// a TextField: the field's placeholder names it, and its button is enabled
// only while allows accepts the text. The button reports the text and
// closes the alert; Cancel and Escape close it.
export function TextFieldAlert(props: {
  title: string;
  message?: string;
  field: string;
  value?: string;
  button: string;
  allows(text: string): boolean;
  onSubmit(text: string): void;
  onClose(): void;
}) {
  const id = createUniqueId();
  const [text, setText] = createSignal(props.value ?? "");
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
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!props.allows(text())) return;
          props.onSubmit(text());
          dialog.close();
        }}
      >
        <h2 id={`${id}-title`}>{props.title}</h2>
        <Show when={props.message}>{(message) => <p id={`${id}-message`}>{message()}</p>}</Show>
        <input
          type="text"
          aria-label={props.field}
          placeholder={props.field}
          value={text()}
          onInput={(event) => setText(event.currentTarget.value)}
          autocapitalize="off"
          autocomplete="off"
          spellcheck={false}
          autofocus
        />
        <div class="buttons">
          <button type="submit" class="default" disabled={!props.allows(text())}>
            {props.button}
          </button>
          <button type="button" class="cancel" onClick={() => dialog.close()}>
            Cancel
          </button>
        </div>
      </form>
    </dialog>
  );
}
