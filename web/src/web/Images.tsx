import { ImageOff, X } from "lucide-react";
import { useEffect, useState } from "react";
import { IconButton } from "./Button";
import styles from "./Images.module.css";
import { store } from "./store";
import type { Image } from "./urd";

/** A URL for `blob` while it is shown. */
function useUrl(blob: Blob | null) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    if (blob === null) return;
    const made = URL.createObjectURL(blob);
    setUrl(made);
    return () => URL.revokeObjectURL(made);
  }, [blob]);
  return url;
}

/** One image of a message, fetched once shown. It opens full size in a tab of its own. */
function SentImage({ image: { id, media_type: type } }: { image: Image }) {
  const [blob, setBlob] = useState<Blob | null>(null);
  const [failed, setFailed] = useState(false);
  const url = useUrl(blob);
  useEffect(() => {
    let shown = true;
    store.image(id).then(
      (data) => {
        if (shown) setBlob(new Blob([Uint8Array.fromBase64(data)], { type }));
      },
      // As when the link closes. The history that follows shows it anew.
      () => {
        if (shown) setFailed(true);
      },
    );
    return () => {
      shown = false;
    };
  }, [id, type]);
  if (failed) {
    return (
      <span className={styles.sent}>
        <ImageOff role="img" aria-label="Image unavailable" />
      </span>
    );
  }
  return (
    <a
      className={styles.sent}
      href={url}
      target="_blank"
      rel="noreferrer"
      title="Open Image"
    >
      {url !== undefined && <img src={url} alt="Attached to the prompt" />}
    </a>
  );
}

/** The images of a message, if it has any. */
export function SentImages({ images }: { images: readonly Image[] }) {
  if (images.length === 0) return null;
  return (
    <div className={styles.images}>
      {images.map((image) => (
        <SentImage key={image.id} image={image} />
      ))}
    </div>
  );
}

function Preview({
  file,
  onRemove,
}: {
  file: File;
  /** Absent while it cannot be removed. */
  onRemove: (() => void) | undefined;
}) {
  const url = useUrl(file);
  return (
    <li className={styles.preview} title={file.name}>
      {/* A file this browser cannot show shows its name. */}
      <img src={url} alt={file.name} />
      {onRemove && (
        <IconButton
          icon={X}
          label={`Remove ${file.name}`}
          className={styles.remove}
          onClick={onRemove}
        />
      )}
    </li>
  );
}

/** The files attached to a prompt not yet sent, if any. */
export function Previews({
  files,
  onChange,
}: {
  files: readonly File[];
  /** Absent while they cannot change. */
  onChange: ((files: readonly File[]) => void) | undefined;
}) {
  if (files.length === 0) return null;
  return (
    <ul className={styles.previews} aria-label="Attached images">
      {files.map((file, index) => (
        <Preview
          key={index}
          file={file}
          onRemove={onChange && (() => onChange(files.toSpliced(index, 1)))}
        />
      ))}
    </ul>
  );
}
