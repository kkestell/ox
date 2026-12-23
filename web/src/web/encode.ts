// The files a user attaches to a prompt, as the images urd takes.

import { imagesLimit } from "./urd";

/** Whether `bytes` start as a file of a format urd takes: PNG, JPEG, GIF, or WebP. */
function accepted(bytes: Uint8Array) {
  const start = String.fromCharCode(...bytes.subarray(0, 12));
  return (
    start.startsWith("\x89PNG\r\n\x1a\n") ||
    start.startsWith("\xff\xd8\xff") ||
    start.startsWith("GIF87a") ||
    start.startsWith("GIF89a") ||
    (start.startsWith("RIFF") && start.endsWith("WEBP"))
  );
}

/** `file`, an image in a format this browser reads, as a JPEG. */
async function convert(file: File) {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext("2d");
    if (context === null) throw new Error("no canvas");
    // A JPEG has no transparency, and would show black for it.
    context.fillStyle = "white";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0);
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/jpeg", 0.9),
    );
    if (blob === null) throw new Error("no image");
    return new Uint8Array(await blob.arrayBuffer());
  } catch (cause) {
    throw new Error(
      `This browser can’t read “${file.name}” as an image. Remove it, or attach it as a PNG, JPEG, GIF, or WebP.`,
      { cause },
    );
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * `files` in base64, those in other formats converted. Rejects if one is not
 * an image, or if they are too large together.
 */
export async function encode(files: readonly File[]) {
  const images = await Promise.all(
    files.map(async (file) => {
      const bytes = new Uint8Array(await file.arrayBuffer());
      return accepted(bytes) ? bytes : convert(file);
    }),
  );
  const size = images.reduce((sum, { length }) => sum + length, 0);
  if (size > imagesLimit) {
    throw new Error(
      `A prompt’s images can take ${imagesLimit >> 20} MB together, and these take ${(size / 2 ** 20).toFixed(1)} MB. Remove some.`,
    );
  }
  return images.map((bytes) => bytes.toBase64());
}
