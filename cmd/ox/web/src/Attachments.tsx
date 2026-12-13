import { ImagePlus, Plus, TriangleAlert, X } from "lucide-react";
import { type DragEvent, useEffect, useRef, useState } from "react";
import styles from "./Attachments.module.css";
import {
  type Attachment,
  type AttachmentItem,
  acceptImages,
  isImage,
  storedImageURL,
  transferredFiles,
} from "./attachment.ts";
import { IconButton } from "./Button.tsx";
import { classNames } from "./classNames.ts";
import { Modal } from "./Dialog.tsx";
import { Raster } from "./FileViewer.tsx";

export function AttachButton({ disabled, onFiles }: { disabled: boolean; onFiles: (files: File[]) => void }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <IconButton icon={Plus} label="Attach Images" disabled={disabled} onClick={() => input.current?.click()} />
      <input
        hidden
        type="file"
        aria-label="Image files"
        multiple
        accept={acceptImages}
        disabled={disabled}
        ref={input}
        onChange={(event) => {
          onFiles(Array.from(event.currentTarget.files ?? []));
          event.currentTarget.value = "";
        }}
      />
    </>
  );
}
function Thumbnail({ image, name, disabled }: { image: Attachment | string; name: string; disabled: boolean }) {
  const [blobURL, setBlobURL] = useState<string>();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (typeof image === "string") return;
    const url = URL.createObjectURL(new Blob([image.bytes], { type: image.type }));
    setBlobURL(url);
    return () => URL.revokeObjectURL(url);
  }, [image]);
  const url = typeof image === "string" ? image : blobURL;
  return (
    <>
      <button
        type="button"
        ref={trigger}
        className={styles.thumb}
        aria-label={`View ${name}`}
        aria-haspopup="dialog"
        disabled={disabled || !url}
        onClick={() => setOpen(true)}
      >
        <img src={url} alt={name} />
      </button>
      {open && url && (
        <Modal
          kind="image"
          title={name}
          onClose={() => {
            setOpen(false);
            trigger.current?.focus({ preventScroll: true });
          }}
        >
          <Raster source={url} name={name} />
        </Modal>
      )}
    </>
  );
}

export function useImageDrop(onFiles: ((files: File[]) => void) | undefined) {
  const [over, setOver] = useState(false);
  if (over && !onFiles) setOver(false);
  const dragOver = (event: DragEvent) => {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = onFiles ? "copy" : "none";
    setOver(!!onFiles);
  };
  return {
    handlers: {
      onDragEnter: dragOver,
      onDragOver: dragOver,
      onDragLeave: (event: DragEvent) => {
        if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) setOver(false);
      },
      onDrop: (event: DragEvent) => {
        setOver(false);
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        onFiles?.(transferredFiles(event.dataTransfer));
      },
    },
    overlay: over && (
      <div className={styles.drop}>
        <ImagePlus aria-hidden /> Drop images to attach
      </div>
    ),
  };
}
export function Attachments({
  className,
  items = [],
  stored,
  disabled,
  onRemove,
}: {
  className?: string;
  items?: readonly AttachmentItem[];
  stored?: { session: string; ids: string[] };
  disabled: boolean;
  onRemove: (key: string) => void;
}) {
  const all = [...(stored?.ids ?? []), ...items];
  if (!all.length) return null;
  const count = (stored?.ids.length ?? 0) + items.filter(isImage).length;
  let number = 0;
  return (
    <section className={classNames(styles.strip, className)} aria-label="Attachments" aria-disabled={disabled}>
      {all.map((image) => {
        if (typeof image !== "string" && !isImage(image))
          return (
            <div className={styles.tile} key={image.key}>
              <TriangleAlert aria-hidden className={styles.warning} />
              <div className={styles.reason} role="status">
                <strong>{image.name}</strong>
                <span>{image.reason}</span>
              </div>
              <IconButton
                icon={X}
                label={`Dismiss ${image.name}`}
                disabled={disabled}
                onClick={() => onRemove(image.key)}
              />
            </div>
          );
        number++;
        return (
          <div className={styles.image} key={typeof image === "string" ? image : image.key}>
            <Thumbnail
              disabled={disabled}
              image={typeof image === "string" ? storedImageURL(stored!.session, image) : image}
              name={`${typeof image === "string" ? "Attachment" : "Image"} ${number} of ${count}`}
            />
            <IconButton
              icon={X}
              label={`Remove Image ${number}`}
              disabled={disabled}
              onClick={() => onRemove(typeof image === "string" ? image : image.key)}
            />
          </div>
        );
      })}
    </section>
  );
}
