// @vitest-environment jsdom
import { expect, it } from "vitest";
import { renderedFileLinks } from "./files.ts";
import { renderMarkdownFile } from "./markdownFile.ts";

const links = { session: "Aa1", directory: "/repo", base: "/repo/docs", checkouts: ["/checkout"] };

it("admits document markup, not active content or caller-supplied link routing", () => {
  const { content } = renderMarkdownFile(
    `<details open><summary>Guide</summary>
<a href="next.md" onclick="void 0" data-ox-fragment="wrong">Next</a>
<a href="javascript:void(0)">Unsafe</a><a href="../../outside">Outside</a>
<script>void 0</script><iframe src="https://example.org"></iframe>
<style>p {display:none}</style><form><input></form><svg></svg>
<img src="safe.png" onerror="void 0" style="display:none"></details>

See /checkout/docs/guide.md.`,
    links,
    false,
  );
  expect(content.querySelector("details[open] summary")?.textContent).toBe("Guide");
  expect(
    content.querySelector("script, iframe, style, form, input, svg, [onclick], [onerror], [style], [data-ox-fragment]"),
  ).toBeNull();
  expect([...content.querySelectorAll("a")].map((a) => a.getAttribute("href"))).toEqual(["#Aa1/files/docs/next.md"]);
  expect(content.textContent).toContain("UnsafeOutside");
  expect(content.textContent).toContain("See /checkout/docs/guide.md.");
});

it.each([false, true])("chooses the first matching picture source or img fallback (dark=%s)", (dark) => {
  const text = `<picture><source media="(prefers-color-scheme: dark)" srcset="dark.png"><img alt="one" src="fallback.png"></picture>
<picture><source media="(prefers-color-scheme: light)" srcset="light.png"><source srcset="default.png"><img alt="two" src="unused.png"></picture>`;
  const { images, content } = renderMarkdownFile(text, links, dark);
  expect([...images.values()]).toEqual(
    dark ? ["docs/dark.png", "docs/default.png"] : ["docs/fallback.png", "docs/light.png"],
  );
  expect(content.querySelector("source, [src], [srcset]")).toBeNull();
});

it("loads only relative session paths; all other image sources become text", () => {
  const paths = [
    "https://example.org/x",
    "//example.org/x",
    "data:image/png;base64,AAAA",
    "/etc/x",
    "/repo/x",
    "file:///repo/x",
    "../../x",
    "#heading",
  ];
  const text = `![Logo](../a%20b.png)\n\n<img src="local.png" width="90" height="30" srcset="unwanted.png">\n\n${paths.map((path, i) => `![Unavailable ${i}](${path})`).join("\n\n")}`;
  const { images, content } = renderMarkdownFile(text, links, false);
  expect([...images.values()]).toEqual(["a b.png", "docs/local.png"]);
  expect(content.querySelectorAll("img")).toHaveLength(2);
  expect(content.querySelector('img[width="90"][height="30"]')).not.toBeNull();
  expect(content.querySelector("[src], [srcset]")).toBeNull();
  for (const i of paths.keys()) expect(content.textContent).toContain(`Unavailable ${i}`);
});

it("resolves a checkout's local images and links from the rendered file", () => {
  const relative = renderedFileLinks(links, "/checkout/docs/guide.md");
  const { content, images } = renderMarkdownFile("[Notes](notes.md) ![Diagram](../picture.png)", relative, false);
  expect(content.querySelector("a")?.getAttribute("href")).toBe("#Aa1/files//checkout/docs/notes.md");
  expect([...images.values()]).toEqual(["/checkout/picture.png"]);
});
