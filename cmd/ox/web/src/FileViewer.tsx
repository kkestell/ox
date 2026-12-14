import { CodeXml, Eye, LoaderCircle, TriangleAlert } from "lucide-react";
import { lazy, Suspense, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { IconButton } from "./Button.tsx";
import { readFile } from "./calls.ts";
import { EmptyState } from "./EmptyState.tsx";
import styles from "./FileViewer.module.css";
import {
  type FileLinks,
  fileLanguage,
  markdownFile,
  type PreviewTarget,
  renderedFileLinks,
  sessionFileLinks,
} from "./files.ts";
import { useLayout } from "./layout.ts";
import { Markdown } from "./Markdown.tsx";
import { renderMarkdownFile } from "./markdownFile.ts";
import { followLink } from "./navigation.ts";
import type { ImageData } from "./protocol.ts";
import { store, useOx } from "./store.ts";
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

const dark = matchMedia("(prefers-color-scheme: dark)");
function subscribeTheme(change: () => void) {
  dark.addEventListener("change", change);
  return () => dark.removeEventListener("change", change);
}

function Rendered({ file, links }: { file: { text: string }; links?: FileLinks }) {
  const isDark = useSyncExternalStore(subscribeTheme, () => dark.matches);
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const { content, images } = renderMarkdownFile(file.text, links, isDark);
    root.current!.replaceChildren(content);
    if (links) {
      const { session } = links;
      const reads = new Map<string, Promise<string | undefined>>();
      for (const [img, path] of images) {
        const read = reads.get(path) ?? readFile(session, path).then(({ image }) => image && rasterSource(image));
        reads.set(path, read);
        const showAlt = () => img.replaceWith(img.alt);
        read.then((src) => {
          if (!img.isConnected) return;
          if (!src) return showAlt();
          img.onerror = showAlt;
          img.src = src;
        }, showAlt);
      }
    }
  }, [file.text, links, isDark]);
  return <Markdown ref={root} className={styles.rendered} />;
}

const ImageSurface = lazy(() => import("./ImageSurface.tsx"));

const loading = <EmptyState icon={LoaderCircle} title="Loading…" />;

export function Raster({ source, name }: { source: string; name: string }) {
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
      <ImageSurface source={source} name={name} {...decoded} />
    </Suspense>
  );
}

function rasterSource(image: ImageData) {
  if (["image/png", "image/jpeg", "image/gif", "image/webp"].includes(image.mime_type))
    return `data:${image.mime_type};base64,${image.data}`;
  return undefined;
}

function ImageContent({ image, name }: { image: ImageData; name: string }) {
  const source = rasterSource(image);
  if (!source) return <FileError reason="Unsupported image type" />;
  return <Raster key={source} source={source} name={name} />;
}

export function SourceToggle({ target }: { target: PreviewTarget }) {
  const source = useOx((s) => s.sourceShown.has(target.key));
  if (!markdownFile(target.view)) return null;
  return (
    <IconButton
      icon={source ? Eye : CodeXml}
      label={source ? "Show Preview" : "Show Source"}
      onClick={() => store.toggleSource(target.key)}
    />
  );
}

export function FileViewer({ target, title }: { target: PreviewTarget; title: string }) {
  const layout = useLayout();
  const reading = useOx((s) => s.previews.get(target.key));
  const source = useOx((s) => s.sourceShown.has(target.key));
  const path = !source && target.view.kind === "file" && markdownFile(target.view) ? target.view.path : undefined;
  const links = useOx((s) => (path === undefined ? undefined : sessionFileLinks(s.listing, target.id)));
  const rendered = useMemo(() => (path === undefined ? undefined : renderedFileLinks(links, path)), [path, links]);
  const data = reading && "data" in reading ? reading.data : undefined;
  return (
    <section
      className={styles.viewer}
      aria-label="File preview"
      // biome-ignore lint/a11y/noNoninteractiveTabindex: the scroll region accepts native keyboard scrolling.
      tabIndex={0}
      aria-busy={!data && reading?.status !== "failed"}
      onClick={(event) => followLink(event.nativeEvent, layout)}
    >
      {reading?.status === "failed" ? (
        <FileError reason={reading.error} />
      ) : data?.image ? (
        <ImageContent image={data.image} name={title} />
      ) : data?.text !== undefined && path !== undefined ? (
        <Rendered file={data} links={rendered} />
      ) : data?.text !== undefined ? (
        <Source text={data.text} language={target.view.kind === "file" ? fileLanguage(target.view.path) : undefined} />
      ) : (
        loading
      )}
    </section>
  );
}
