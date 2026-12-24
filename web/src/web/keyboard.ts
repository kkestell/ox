/** Size dialogs above the keyboard, leaving the browser to pan the page. */
export function fitDialogsAboveKeyboard(viewport: VisualViewport) {
  const fit = () => {
    // As tall as it would be unzoomed: zooming in is no keyboard.
    const height = viewport.height * viewport.scale;
    document.documentElement.style.setProperty(
      "--visible-height",
      `${height}px`,
    );
  };
  fit();
  viewport.addEventListener("resize", fit);
}
