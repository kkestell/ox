import { createSignal, For, onCleanup, Show, untrack } from "solid-js";
import { type Attachment, mimeType } from "./attachment";
import { Icon } from "./Icon";
import { imageTypes, type SessionControl } from "./sessionControl";

// filesOf is the files a drag or paste carries.
const filesOf = (data: DataTransfer | null) => [...(data?.files ?? [])];

const carriesFiles = (event: DragEvent) => event.dataTransfer?.types.includes("Files") === true;

// createImageDrop makes the transcript and composer take dropped files as
// attached images while the composer takes them, and reports while files are
// dragged over either. A file dropped while the composer is read-only is
// discarded rather than opened by the browser.
export function createImageDrop(control: SessionControl, composing: () => boolean) {
  const [dragging, setDragging] = createSignal(false);
  const handlers = {
    onDragOver(event: DragEvent) {
      if (!carriesFiles(event)) return;
      event.preventDefault();
      setDragging(composing());
    },
    onDragLeave(event: DragEvent & { currentTarget: HTMLElement }) {
      const to = event.relatedTarget;
      if (!(to instanceof Node) || !event.currentTarget.contains(to)) setDragging(false);
    },
    onDrop(event: DragEvent) {
      if (!carriesFiles(event)) return;
      event.preventDefault();
      setDragging(false);
      if (composing()) control.attach(filesOf(event.dataTransfer));
    },
  };
  return { dragging, handlers };
}

// pasteImages attaches the files a paste carries; text pastes as text.
export function pasteImages(control: SessionControl) {
  return (event: ClipboardEvent) => {
    const files = filesOf(event.clipboardData);
    if (!files.length) return;
    event.preventDefault();
    control.attach(files);
  };
}

// AttachButton opens the file picker for images.
export function AttachButton(props: { control: SessionControl; disabled?: boolean }) {
  let picker!: HTMLInputElement;
  return (
    <>
      <button
        type="button"
        class="attach"
        aria-label="Attach Image"
        title="Attach Image"
        disabled={props.disabled}
        onClick={() => picker.click()}
      >
        <Icon name="plus" />
      </button>
      <input
        ref={picker}
        type="file"
        accept={imageTypes.join(",")}
        multiple
        hidden
        onChange={(event) => {
          const files = [...(event.currentTarget.files ?? [])];
          event.currentTarget.value = "";
          props.control.attach(files);
        }}
      />
    </>
  );
}

// AttachmentsView is the images attached to an unsent prompt, each with a
// button that removes it.
export function AttachmentsView(props: { control: SessionControl }) {
  return (
    <Show when={props.control.images().length}>
      <div class="attachments">
        <For each={props.control.images()} keyed={(image) => image.id}>
          {(image, i) => (
            <Thumbnail
              image={image()}
              label={`Image ${i() + 1} of ${props.control.images().length}`}
              remove={`Remove Image ${i() + 1}`}
              onRemove={() => props.control.detach(image())}
            />
          )}
        </For>
      </div>
    </Show>
  );
}

// Thumbnail is an attached image, cropped to a square.
function Thumbnail(props: { image: Attachment; label: string; remove: string; onRemove(): void }) {
  const image = untrack(() => props.image);
  const url = URL.createObjectURL(new Blob([image.data as BlobPart], { type: mimeType(image.data) }));
  onCleanup(() => URL.revokeObjectURL(url));
  return (
    <div class="thumbnail">
      <img src={url} alt={props.label} />
      <button type="button" aria-label={props.remove} title="Remove" onClick={props.onRemove}>
        <Icon name="xmark.circle.fill" />
      </button>
    </div>
  );
}
