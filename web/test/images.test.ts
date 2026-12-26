import { expect, test } from "bun:test";
import { mediaType } from "../src/shared/images";

test("a file's first bytes say its format, where oxd looks for them", () => {
  const types = [
    "\x89PNG\r\n\x1a\nrest",
    "\xff\xd8\xff\xe0rest",
    "GIF87arest",
    "GIF89arest",
    "RIFF\x04\0\0\0WEBPrest",
    "RIFF\x04\0\0\0WAVErest",
  ].map((file) =>
    mediaType(Uint8Array.from(file, (each) => each.charCodeAt(0))),
  );
  expect(types).toEqual([
    "image/png",
    "image/jpeg",
    "image/gif",
    "image/gif",
    "image/webp",
    null,
  ]);
});
