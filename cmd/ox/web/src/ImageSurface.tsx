import PhotoSwipe from "photoswipe";
import "photoswipe/style.css";
import { useLayoutEffect, useRef } from "react";
import styles from "./FileViewer.module.css";

// PhotoSwipe owns the image surface; the surrounding layout owns navigation and focus.
export default function ImageSurface({
  source,
  name,
  width,
  height,
}: {
  source: string;
  name: string;
  width: number;
  height: number;
}) {
  const surface = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const host = surface.current!;
    const viewer = new PhotoSwipe({
      dataSource: [{ src: source, alt: name, width, height }],
      appendToEl: host,
      mainClass: styles.slide,
      getViewportSizeFn: () => ({ x: host.clientWidth, y: host.clientHeight }),
      showHideAnimationType: "none",
      trapFocus: false,
      close: false,
      counter: false,
      zoom: false,
      escKey: false,
      pinchToClose: false,
      closeOnVerticalDrag: false,
      bgClickAction: false,
      imageClickAction: "zoom",
      tapAction: false,
    });
    // PhotoSwipe normally measures touches from the page origin, not a nested surface.
    viewer.on("updateScrollOffset", () => {
      const bounds = host.getBoundingClientRect();
      viewer.offset.x = bounds.left + window.scrollX;
      viewer.offset.y = bounds.top + window.scrollY;
    });
    // PhotoSwipe's wheel zoom assumes a full-window slide. Anchor it inside the pane instead.
    viewer.on("wheel", (event) => {
      event.preventDefault();
      const { clientX, clientY, deltaY, deltaMode } = event.originalEvent;
      const bounds = host.getBoundingClientRect();
      const units =
        deltaMode === WheelEvent.DOM_DELTA_LINE ? 0.05 : deltaMode === WheelEvent.DOM_DELTA_PAGE ? 1 : 0.002;
      const slide = viewer.currSlide;
      slide?.zoomTo(slide.currZoomLevel * 2 ** (-deltaY * units), {
        x: clientX - bounds.left,
        y: clientY - bounds.top,
      });
    });
    // PhotoSwipe listens on window for drag moves; leave native selection outside the pane alone.
    viewer.addFilter("preventPointerEvent", (prevent, event) => prevent && event.composedPath().includes(host));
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
  }, [source, name, width, height]);
  return <div className={styles.imageSurface} ref={surface} />;
}
