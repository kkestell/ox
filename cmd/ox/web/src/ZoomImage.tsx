import PhotoSwipe from "photoswipe";
import "photoswipe/style.css";
import { useLayoutEffect, useRef } from "react";
import styles from "./FileViewer.module.css";

// PhotoSwipe owns the image surface; its enclosing preview owns navigation and focus.
export default function ZoomImage({
  source,
  name,
  width,
  height,
  onBackdrop,
}: {
  source: string;
  name: string;
  width: number;
  height: number;
  onBackdrop?: () => void;
}) {
  const surface = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const host = surface.current!;
    const viewer = new PhotoSwipe({
      dataSource: [{ src: source, alt: name, width, height }],
      appendToEl: host,
      mainClass: styles.imageSlide,
      getViewportSizeFn: () => ({ x: host.clientWidth, y: host.clientHeight }),
      showHideAnimationType: "none",
      trapFocus: false,
      close: false,
      counter: false,
      zoom: false,
      escKey: false,
      pinchToClose: false,
      closeOnVerticalDrag: false,
      bgClickAction: onBackdrop ?? false,
      imageClickAction: "zoom",
      secondaryZoomLevel: (levels) => levels.fit * 2,
      tapAction: false,
      wheelToZoom: true,
    });
    // PhotoSwipe normally measures touches from the page origin, not a nested surface.
    viewer.on("updateScrollOffset", () => {
      const bounds = host.getBoundingClientRect();
      viewer.offset.x = bounds.left + window.scrollX;
      viewer.offset.y = bounds.top + window.scrollY;
    });
    viewer.on("keydown", (event) => {
      if (!host.contains(document.activeElement) || event.originalEvent.key === "Tab") event.preventDefault();
    });
    viewer.init();
    viewer.element?.setAttribute("role", "group");
    viewer.element?.setAttribute("aria-label", "Image viewer");
    const observer = new ResizeObserver(() => viewer.updateSize(true));
    observer.observe(host);
    return () => {
      observer.disconnect();
      viewer.destroy();
    };
  }, [source, name, width, height, onBackdrop]);
  return <div className={styles.imageSurface} ref={surface} />;
}
