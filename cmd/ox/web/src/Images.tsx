import { Portal } from "@solidjs/web";
import { createSignal, For, onCleanup, onSettled, Show, untrack } from "solid-js";
import { Spinner } from "./Spinner";

export function Images(props: { sessionId: string; ids: readonly string[] }) {
  return (
    <div class="images">
      <For each={props.ids}>
        {(id, i) => (
          <StoredImage src={`/images/${props.sessionId}/${id}`} label={`Image ${i() + 1} of ${props.ids.length}`} />
        )}
      </For>
    </div>
  );
}

function StoredImage(props: { src: string; label: string }) {
  const [status, setStatus] = createSignal<"loading" | "ready" | "failed">("loading");
  const [open, setOpen] = createSignal(false);
  return (
    <>
      <button
        type="button"
        class="transcript-image"
        aria-label={props.label}
        title="Open Image"
        disabled={status() !== "ready"}
        onClick={() => setOpen(true)}
      >
        <Show when={status() === "loading"}>
          <span class="image-loading">
            <Spinner label={`Loading ${props.label}`} />
          </span>
        </Show>
        <Show when={status() === "failed"}>
          <span>Can't Load Image</span>
        </Show>
        <img
          class={{ loading: status() !== "ready" }}
          loading="lazy"
          src={props.src}
          alt="Attachment"
          onLoad={() => setStatus("ready")}
          onError={() => setStatus("failed")}
        />
      </button>
      <Show when={open()}>
        <Portal>
          <Lightbox src={props.src} label={props.label} onClose={() => setOpen(false)} />
        </Portal>
      </Show>
    </>
  );
}

function Lightbox(props: { src: string; label: string; onClose(): void }) {
  let dialog!: HTMLDialogElement;
  onSettled(() => {
    dialog.showModal();
  });
  return (
    <dialog ref={dialog} class="image-lightbox" aria-label={props.label} onClose={props.onClose}>
      <button type="button" aria-label="Close image" onClick={() => dialog.close()}>
        Close
      </button>
      <img src={props.src} alt="Attachment" />
    </dialog>
  );
}

export function LocalImage(props: { file: File }) {
  const url = URL.createObjectURL(untrack(() => props.file));
  onCleanup(() => URL.revokeObjectURL(url));
  return <img class="queued-thumbnail" src={url} alt="Attachment" />;
}
