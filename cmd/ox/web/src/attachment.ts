// Images attached to an unsent prompt, the port of OxKit's Attachment.swift.

// Attachment is an image attached to an unsent prompt: bytes that begin with
// a PNG, JPEG, GIF, or WebP signature, the types oxd takes. Its ID names it in
// the composer and in saved drafts.
export type Attachment = { id: string; data: Uint8Array };

// maxImageBytes is the most image data one prompt carries, as oxd allows.
export const maxImageBytes = 10 << 20;

export const notImages = "attach PNG, JPEG, GIF, or WebP images";
export const tooLarge = "images are larger than 10 MiB";

// A signature is a byte pattern at the start of a file; null matches any byte.
const signature = (text: string, any: number[] = []) =>
  [...text].map((c, i) => (any.includes(i) ? null : c.charCodeAt(0)));

// imageSignatures are http.DetectContentType's PNG, JPEG, GIF, and WebP
// patterns, as oxd tells the types from the bytes.
const imageSignatures: (number | null)[][] = [
  [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  [0xff, 0xd8, 0xff],
  signature("GIF87a"),
  signature("GIF89a"),
  signature("RIFF....WEBPVP", [4, 5, 6, 7]),
];

// isImage is whether data is one of the four image types.
export const isImage = (data: Uint8Array) =>
  imageSignatures.some((s) => data.length >= s.length && s.every((b, i) => b === null || b === data[i]));

// mimeType is an image's type by its signature.
export function mimeType(data: Uint8Array): string {
  if (data[0] === 0x89) return "image/png";
  if (data[0] === 0xff) return "image/jpeg";
  if (data[0] === 0x47) return "image/gif";
  return "image/webp";
}

// attach adds data to images, or refuses all of it with the error to show:
// data that is not a PNG, JPEG, GIF, or WebP image, or a total over 10 MiB.
export function attach(
  data: Uint8Array[],
  images: Attachment[],
  id: () => string = () => crypto.randomUUID(),
): { images: Attachment[] } | { error: string } {
  if (!data.every(isImage)) return { error: notImages };
  const all = [...images, ...data.map((d) => ({ id: id(), data: d }))];
  if (all.reduce((sum, a) => sum + a.data.length, 0) > maxImageBytes) return { error: tooLarge };
  return { images: all };
}

// base64 is data as base64, as oxd takes a prompt's images.
export function base64(data: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < data.length; i += 0x8000) binary += String.fromCharCode(...data.subarray(i, i + 0x8000));
  return btoa(binary);
}

// fileOf is an attachment as a file, for views that show local files.
export const fileOf = (image: Attachment) =>
  new File([image.data as BlobPart], image.id, { type: mimeType(image.data) });
