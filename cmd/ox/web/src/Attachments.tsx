import { Plus, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import styles from "./Attachments.module.css";
import { type Attachment, acceptImages } from "./attachment.ts";
import { IconButton } from "./Button.tsx";
import composerStyles from "./Composer.module.css";
import { classNames } from "./classNames.ts";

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
function Preview({ image, name }: { image: Attachment; name: string }) {
  const [url, setURL] = useState<string>();
  useEffect(() => {
    const url = URL.createObjectURL(new Blob([image.bytes], { type: image.type }));
    setURL(url);
    return () => URL.revokeObjectURL(url);
  }, [image]);
  return <img src={url} alt={name} />;
}
export function Attachments({
  images,
  stored,
  disabled,
  onRemove,
}: {
  images?: readonly Attachment[];
  stored?: { session: string; ids: string[] };
  disabled: boolean;
  onRemove: (key: string) => void;
}) {
  const all = [...(stored?.ids ?? []), ...(images ?? [])];
  if (!all.length) return null;
  return (
    <section
      className={classNames(composerStyles.backCard, styles.strip)}
      aria-label="Attachments"
      aria-disabled={disabled}
    >
      {all.map((image, i) => (
        <div className={styles.thumb} key={typeof image === "string" ? image : image.key}>
          {typeof image === "string" ? (
            <img
              src={`/images/${encodeURIComponent(stored!.session)}/${encodeURIComponent(image)}`}
              alt={`Attachment ${i + 1} of ${all.length}`}
            />
          ) : (
            <Preview image={image} name={`Image ${i + 1} of ${all.length}`} />
          )}
          <IconButton
            icon={X}
            label={`Remove Image ${i + 1}`}
            disabled={disabled}
            onClick={() => onRemove(typeof image === "string" ? image : image.key)}
          />
        </div>
      ))}
    </section>
  );
}
