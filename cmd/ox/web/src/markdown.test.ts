// @vitest-environment jsdom
import { expect, it } from "vitest";
import { type Preview, previewMarkdown, renderRow } from "./markdown.ts";

function documentOf(html: string) {
  return new DOMParser().parseFromString(html, "text/html").body;
}
function visible(preview: Preview) {
  return documentOf([...preview.stable, ...preview.open].map((b) => b.html.__html).join(""));
}
it("keeps prompt breaks, escapes markup and image alt text, and preserves safe links", () => {
  const text = "one\ntwo <u>raw</u> ![*<b>* & \\>](photo.png) [site](https://example.org) [unsafe](javascript:alert)";
  const row = { key: 0, kind: "prompt", text } as const;
  const html = renderRow(row);
  expect(renderRow(row)).toBe(html);
  const prompt = documentOf(html.__html);
  expect(prompt.querySelector("br")).not.toBeNull();
  expect(prompt.querySelector("u, b, img")).toBeNull();
  expect(prompt.textContent).toContain("<u>raw</u> <b> & >");
  expect(prompt.textContent).not.toContain("photo.png");
  expect(Array.from(prompt.querySelectorAll("a"), (a) => a.href)).toEqual(["https://example.org/"]);
  expect(documentOf(renderRow({ ...row, kind: "reply" }).__html).querySelector("br")).toBeNull();
});

it("freezes only stable top-level blocks and resolves forward references in the finished document", () => {
  let text = "[later][target]\r\n\r\n```\r\na\r\n\r\nb\r\n```\r\n\r\n- loose\r\n\r\n  second paragraph\r\n";
  const first = previewMarkdown(text);
  expect(visible(first).querySelector("code")?.textContent).toBe("a\n\nb\n");
  text += "- another\r\n\r\n[target]: https://example.org\r\n";
  const next = previewMarkdown(text, first);
  expect(next.stable[0]).toBe(first.stable[0]);
  expect(next.stable[1]).toBe(first.stable[1]);
  expect(visible(next).querySelectorAll("ul")).toHaveLength(1);
  expect(visible(next).querySelectorAll("li")).toHaveLength(2);
  text += "\r\nSee [later][target].";
  const last = previewMarkdown(text, next);
  expect(visible(last).querySelector("a")?.textContent).toBe("later");
  const finished = documentOf(renderRow({ key: 0, kind: "reply", text }).__html);
  expect(finished.querySelectorAll('a[href="https://example.org"]')).toHaveLength(2);
  expect(finished.querySelectorAll("li p")).toHaveLength(3);
  expect(finished.querySelector("code")?.textContent).toBe("a\n\nb\n");
});

it("keeps a provisional table boundary open until its delimiter line ends", () => {
  const source = "paragraph\ncolumn A | column B\n---|---";
  const preview = previewMarkdown(source);
  expect(visible(preview).querySelector("table")).not.toBeNull();
  expect(preview.stable).toHaveLength(0);
  const invalidated = visible(previewMarkdown(`${source}x`, preview));
  expect(invalidated.querySelector("table")).toBeNull();
  expect(invalidated.querySelector("p")?.textContent).toBe(`${source}x`);
  const confirmed = previewMarkdown(`${source}\n`, preview);
  expect(confirmed.stable).toHaveLength(1);
  expect(visible(confirmed).querySelector("table")).not.toBeNull();
});

it("keeps a provisional heading marker open until its line ends", () => {
  const source = "paragraph\n#";
  const preview = previewMarkdown(source);
  expect(preview.stable).toHaveLength(0);
  expect(visible(previewMarkdown(`${source}not a heading`, preview)).querySelector("p")?.textContent).toBe(
    "paragraph\n#not a heading",
  );
});
