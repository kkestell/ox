import { ImageOff, X } from "lucide-react";
import { useEffect, useState } from "react";
import { imagePath } from "../shared/api";
import type { Image } from "../shared/urd";
import { IconButton } from "./Button";
import styles from "./Images.module.css";

/** One image of a message. It opens full size in a tab of its own. */
function SentImage({ image }: { image: Image }) {
  // As when the link closes. The history that follows shows it anew.
  const [failed, setFailed] = useState(false);
  if (failed) {
    return (
      <span className={styles.sent}>
        <ImageOff role="img" aria-label="Image unavailable" />
      </span>
    );
  }
  const url = `${imagePath}/${image.id}`;
  return (
    <a
      className={styles.sent}
      href={url}
      target="_blank"
      rel="noreferrer"
      title="Open Image"
    >
      <img
        src={url}
        alt="Attached to the prompt"
        onError={() => setFailed(true)}
      />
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
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    const made = URL.createObjectURL(file);
    setUrl(made);
    return () => URL.revokeObjectURL(made);
  }, [file]);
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
