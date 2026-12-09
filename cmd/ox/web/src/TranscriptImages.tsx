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
        <img
          key={id}
          src={`/images/${encodeURIComponent(session)}/${encodeURIComponent(id)}`}
          alt={`${label} ${index + 1}`}
        />
      ))}
    </div>
  );
}
