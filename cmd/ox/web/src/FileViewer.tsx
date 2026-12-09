import { LoaderCircle, TriangleAlert } from "lucide-react";
import { useMemo, useState } from "react";
import { EmptyState } from "./EmptyState.tsx";
import styles from "./FileViewer.module.css";
import { fileLanguage, type PreviewTarget } from "./files.ts";
import type { ImageData } from "./protocol.ts";
import { useOx } from "./store.ts";
import { highlightCode } from "./syntax.ts";

function FileError({ reason }: { reason: string }) {
  return <EmptyState prominent icon={TriangleAlert} title="Can’t Open File" description={reason} />;
}

function Source({ text, language }: { text: string; language?: string }) {
  const html = useMemo(() => (language ? highlightCode(text, language) : undefined), [text, language]);
  return (
    <pre className={styles.source}>
      {html !== undefined ? (
        // biome-ignore lint/security/noDangerouslySetInnerHtml: highlightCode escapes source and emits syntax spans.
        <code dangerouslySetInnerHTML={{ __html: html }} />
      ) : (
        <code>{text}</code>
      )}
    </pre>
  );
}

function Raster({ source, name }: { source: string; name: string }) {
  const [failed, setFailed] = useState(false);
  return failed ? (
    <FileError reason="Image could not be decoded" />
  ) : (
    <div className={styles.raster}>
      <img src={source} alt={name} onError={() => setFailed(true)} />
    </div>
  );
}

function ImageContent({ image, name }: { image: ImageData; name: string }) {
  if (!["image/png", "image/jpeg", "image/gif", "image/webp"].includes(image.mime_type))
    return <FileError reason="Unsupported image type" />;
  const source = `data:${image.mime_type};base64,${image.data}`;
  return <Raster key={source} source={source} name={name} />;
}

export function FileViewer({ target, title }: { target: PreviewTarget; title: string }) {
  const reading = useOx((s) => (s.preview?.key === target.key ? s.preview.reading : undefined));
  const data = reading && "data" in reading ? reading.data : undefined;
  return (
    <section
      className={styles.viewer}
      aria-label="File preview"
      // biome-ignore lint/a11y/noNoninteractiveTabindex: the scroll region accepts native keyboard scrolling.
      tabIndex={0}
      aria-busy={!data && reading?.status !== "failed"}
    >
      {reading?.status === "failed" ? (
        <FileError reason={reading.error} />
      ) : data?.image ? (
        <ImageContent image={data.image} name={title} />
      ) : data?.text !== undefined ? (
        <Source text={data.text} language={target.view.kind === "file" ? fileLanguage(target.view.path) : undefined} />
      ) : (
        <EmptyState icon={LoaderCircle} title="Loading…" />
      )}
    </section>
  );
}
