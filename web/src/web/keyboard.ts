/**
 * Keeps the page in what an on-screen keyboard leaves of the window, whose
 * height it gives the CSS. Safari on an iPhone doesn't shrink the page for its
 * keyboard: it scrolls it, which can leave the send button under the keyboard.
 */
export function fitAboveKeyboard(viewport: VisualViewport) {
  const fit = () => {
    // As tall as it would be unzoomed: zooming in is no keyboard.
    const height = viewport.height * viewport.scale;
    document.documentElement.style.setProperty(
      "--visible-height",
      `${height}px`,
    );
    // The page fits, so nothing of it needs scrolling into view.
    if (viewport.scale === 1 && scrollY > 0) scrollTo(0, 0);
  };
  fit();
  viewport.addEventListener("resize", fit);
  // Safari scrolls again once it has resized.
  viewport.addEventListener("scroll", fit);
}
