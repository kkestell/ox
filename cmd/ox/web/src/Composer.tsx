import type { JSX } from "@solidjs/web";
import { createUniqueId } from "solid-js";
import { AttachButton, pasteImages, Thumbnails } from "./Attachments";
import type { SessionControl } from "./sessionControl";

function sendOnEnter(event: KeyboardEvent & { currentTarget: HTMLTextAreaElement }) {
  // A phone keyboard has no Shift+Return, so Return there starts a new line and Send sends.
  if (matchMedia("(pointer: coarse)").matches) return;
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    if (!event.repeat) event.currentTarget.form?.requestSubmit();
  }
}

// keepPromptFocus leaves focus in the prompt when the user presses an icon
// button or a bare part of the composer's box, as a chat app keeps its
// keyboard up after Send. The composer's inset follows the prompt's focus, so
// a button that took focus would move under the pointer before the click. The
// settings and the popovers they open take focus as usual.
export function keepPromptFocus(event: PointerEvent) {
  if (!(event.target instanceof Element)) return;
  const control = event.target.closest("button, select, input, textarea, [popover]");
  if (!control || control.matches("button.icon")) event.preventDefault();
}

// PromptBox is the composer's box: attached images and the prompt, above a row
// of the attach button, the settings, and the action button its children
// supply. The form holds only the images and the prompt, so Enter in a setting
// submits nothing; the action button submits it by the form's ID.
export function PromptBox(props: {
  control: SessionControl;
  onSubmit: (event: SubmitEvent) => void;
  dragging: boolean;
  autofocus?: boolean;
  settings?: JSX.Element;
  children: (form: string) => JSX.Element;
}) {
  const form = createUniqueId();
  return (
    <div class={["box", { dragging: props.dragging }]} onPointerDown={keepPromptFocus}>
      <form id={form} onSubmit={props.onSubmit}>
        <Thumbnails control={props.control} />
        <textarea
          name="text"
          rows="1"
          aria-label="Prompt"
          required={!props.control.images().length}
          autofocus={props.autofocus}
          value={props.control.text()}
          onInput={(event) => props.control.setText(event.currentTarget.value)}
          onKeyDown={sendOnEnter}
          onPaste={pasteImages(props.control)}
        />
      </form>
      <div class="controls">
        <AttachButton control={props.control} />
        {props.settings}
        {props.children(form)}
      </div>
    </div>
  );
}
