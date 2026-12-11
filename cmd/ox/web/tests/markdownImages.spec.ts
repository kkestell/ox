import { expect, test } from "./oxd.ts";

const markup = `<script>document.title = "Payload ran"</script>
<p><a href="next.txt"><img src="linked.png" alt="Open notes"></a></p>
<picture><source media="(prefers-color-scheme: dark)" srcset="dark.png"><img src="light.png" alt="Theme example"></picture>

![Diagram](linked.png)

<img src="missing.png" alt="Missing screenshot" onerror="document.title = 'Payload ran'">

<img src="https://unwanted.invalid/image.png" alt="Remote screenshot">

![Not an image](next.txt)

![Broken PNG](broken.png)`;
const image = (size: string) => ({ size, fill: "xc:gray" });
test.use({
  scene: {
    workspaces: [{ name: "atlas", ago: 60, sessions: [{ id: "Aa1", label: "Alpha", state: "idle", ago: 10 }] }],
    histories: {
      Aa1: [
        { type: "prompt", text: "Show the literal tags." },
        { type: "text", text: "Literal <b>tags</b>" },
        { type: "done" },
      ],
    },
    directories: {
      Aa1: {
        file_contents: { "docs/guide.md": markup, "docs/next.txt": "Notes opened" },
        file_images: {
          "docs/linked.png": image("16x16"),
          "docs/broken.png": { ...image("2x2"), corrupt: true },
          "docs/light.png": image("12x12"),
          "docs/dark.png": image("24x24"),
        },
      },
    },
  },
});

test("loads local Markdown and HTML images, follows the theme and preserves linked images", async ({ page }) => {
  const unwanted: string[] = [];
  await page.route("https://unwanted.invalid/**", (route) => {
    unwanted.push(route.request().url());
    return route.abort();
  });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/#Aa1/files/docs/guide.md");
  const preview = page.getByRole("region", { name: "File preview" });
  const decoded = (name: string) =>
    expect.poll(() => preview.getByRole("img", { name }).evaluate((img: HTMLImageElement) => img.naturalWidth));
  await decoded("Open notes").toBe(16);
  await decoded("Diagram").toBe(16);
  await decoded("Theme example").toBe(24);
  for (const alt of ["Missing screenshot", "Remote screenshot", "Not an image", "Broken PNG"]) {
    await expect(preview).toContainText(alt);
    await expect(preview.getByRole("img", { name: alt })).toHaveCount(0);
  }
  await page.emulateMedia({ colorScheme: "light" });
  await decoded("Theme example").toBe(12);
  await expect(page).not.toHaveTitle("Payload ran");
  expect(unwanted).toEqual([]);
  await preview.getByRole("link", { name: "Open notes" }).click();
  await expect(preview).toHaveText("Notes opened");
  await page.goto("/#Aa1");
  await expect(page.getByRole("region", { name: "Transcript" }).getByText("Literal <b>tags</b>")).toBeVisible();
});
