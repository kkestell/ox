import { LoaderCircle, TriangleAlert } from "lucide-react";
import { lazy, Suspense, useMemo, useState } from "react";
import { classNames } from "./classNames.ts";
import { EmptyState } from "./EmptyState.tsx";
import styles from "./FileViewer.module.css";
import { type FileLinks, fileLanguage, type PreviewTarget } from "./files.ts";
import { useLayout } from "./layout.ts";
import markdown from "./Markdown.module.css";
import { renderReply } from "./markdown.ts";
import { openFileLink } from "./navigation.ts";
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

function Rendered({ text, links }: { text: string; links?: FileLinks }) {
  const html = useMemo(() => renderReply(text, links), [text, links]);
  // biome-ignore lint/security/noDangerouslySetInnerHtml: renderReply emits only validated Markdown HTML.
  return <div className={classNames(styles.rendered, markdown.markdown)} dangerouslySetInnerHTML={html} />;
}

const PhoneImage = lazy(() => import("./PhoneImage.tsx"));

const loading = <EmptyState icon={LoaderCircle} title="Loading…" />;

function Raster({ source, name }: { source: string; name: string }) {
  const layout = useLayout();
  const [decoded, setDecoded] = useState<{ width: number; height: number } | "failed">();
  const fail = () => setDecoded("failed");
  if (decoded === "failed") return <FileError reason="Image could not be decoded" />;
  if (layout === "desktop")
    return (
      <div className={styles.raster}>
        <img src={source} alt={name} onError={fail} />
      </div>
    );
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
      <PhoneImage source={source} name={name} {...decoded} />
    </Suspense>
  );
}

function ImageContent({ image, name }: { image: ImageData; name: string }) {
  if (!["image/png", "image/jpeg", "image/gif", "image/webp"].includes(image.mime_type))
    return <FileError reason="Unsupported image type" />;
  const source = `data:${image.mime_type};base64,${image.data}`;
  return <Raster key={source} source={source} name={name} />;
}

// FileViewer shows target's file or image. With rendered, a text file shows as
// Markdown, its local links resolved through rendered.links.
export function FileViewer({
  target,
  title,
  rendered,
}: {
  target: PreviewTarget;
  title: string;
  rendered?: { links?: FileLinks };
}) {
  const layout = useLayout();
  const reading = useOx((s) => (s.preview?.key === target.key ? s.preview.reading : undefined));
  const data = reading && "data" in reading ? reading.data : undefined;
  return (
    <section
      className={styles.viewer}
      aria-label="File preview"
      // biome-ignore lint/a11y/noNoninteractiveTabindex: the scroll region accepts native keyboard scrolling.
      tabIndex={0}
      aria-busy={!data && reading?.status !== "failed"}
      onClick={(event) => openFileLink(event.nativeEvent, layout)}
    >
      {reading?.status === "failed" ? (
        <FileError reason={reading.error} />
      ) : data?.image ? (
        <ImageContent image={data.image} name={title} />
      ) : data?.text !== undefined && rendered ? (
        <Rendered text={data.text} links={rendered.links} />
      ) : data?.text !== undefined ? (
        <Source text={data.text} language={target.view.kind === "file" ? fileLanguage(target.view.path) : undefined} />
      ) : (
        loading
      )}
    </section>
  );
}
