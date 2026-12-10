import { LoaderCircle, TriangleAlert } from "lucide-react";
import { lazy, Suspense, useMemo, useState } from "react";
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

const ZoomImage = lazy(() => import("./ZoomImage.tsx"));

const loading = <EmptyState icon={LoaderCircle} title="Loading…" />;

function Raster({ source, name, onBackdrop }: { source: string; name: string; onBackdrop?: () => void }) {
  const [decoded, setDecoded] = useState<{ width: number; height: number } | "failed">();
  const fail = () => setDecoded("failed");
  if (decoded === "failed") return <FileError reason="Image could not be decoded" />;
  if (!decoded)
    return (
      <>
        {loading}
        <img
          hidden
          src={source}
          alt=""
          onError={fail}
          onLoad={({ currentTarget }) =>
            setDecoded({ width: currentTarget.naturalWidth, height: currentTarget.naturalHeight })
          }
        />
      </>
    );
  return (
    <Suspense fallback={loading}>
      <ZoomImage source={source} name={name} {...decoded} onBackdrop={onBackdrop} />
    </Suspense>
  );
}

function ImageContent({ image, name, onBackdrop }: { image: ImageData; name: string; onBackdrop?: () => void }) {
  if (!["image/png", "image/jpeg", "image/gif", "image/webp"].includes(image.mime_type))
    return <FileError reason="Unsupported image type" />;
  const source = `data:${image.mime_type};base64,${image.data}`;
  return <Raster key={source} source={source} name={name} onBackdrop={onBackdrop} />;
}

export function FileViewer({
  target,
  title,
  onBackdrop,
}: {
  target: PreviewTarget;
  title: string;
  onBackdrop?: () => void;
}) {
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
        <ImageContent image={data.image} name={title} onBackdrop={onBackdrop} />
      ) : data?.text !== undefined ? (
        <Source text={data.text} language={target.view.kind === "file" ? fileLanguage(target.view.path) : undefined} />
      ) : (
        loading
      )}
    </section>
  );
}
