import { open } from "./navigation.ts";
import styles from "./Transcript.module.css";

export function TranscriptImages({
  session,
  images,
  label,
}: {
  session: string;
  images: readonly string[];
  label: string;
}) {
  if (!images.length) return null;
  return (
    <div className={styles.attachments}>
      {images.map((id, index) => (
        <button
          key={id}
          type="button"
          aria-label={`Open ${label.toLowerCase()} ${index + 1}`}
          onClick={() =>
            open({
              kind: "session",
              id: session,
              view: { kind: "image", image_id: id },
            })
          }
        >
          <img src={`/images/${encodeURIComponent(session)}/${encodeURIComponent(id)}`} alt={`${label} ${index + 1}`} />
        </button>
      ))}
    </div>
  );
}
