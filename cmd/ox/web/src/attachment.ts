export const maxImageBytes = 10 << 20;
export const tooLarge = "Images are larger than 10 MiB.";
export const acceptImages = "image/png,image/jpeg,image/gif,image/webp";
export type Attachment = {
  readonly key: string;
  readonly memoryOnly?: true;
  readonly bytes: Uint8Array<ArrayBuffer>;
  readonly type: string;
};
export const localId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) => n.toString(16).padStart(2, "0")).join("");

export function imageType(bytes: Uint8Array) {
  const starts = (...signature: number[]) => signature.every((n, i) => bytes[i] === n);
  if (starts(137, 80, 78, 71, 13, 10, 26, 10)) return "image/png";
  if (starts(255, 216, 255)) return "image/jpeg";
  const head = String.fromCharCode(...bytes.subarray(0, 14));
  if (head.startsWith("GIF87a") || head.startsWith("GIF89a")) return "image/gif";
  if (head.startsWith("RIFF") && head.slice(8) === "WEBPVP") return "image/webp";
  return undefined;
}

export const storedKeys = (images: readonly Attachment[] = []) =>
  images.filter((image) => !image.memoryOnly).map((image) => image.key);
export const byteCount = (images: readonly Attachment[] = []) =>
  images.reduce((sum, image) => sum + image.bytes.length, 0);

export async function readImages(files: readonly File[], existing: number): Promise<Attachment[]> {
  if (files.reduce((n, f) => n + f.size, existing) > maxImageBytes) throw new Error(tooLarge);
  return Promise.all(
    files.map(async (file) => {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const type = imageType(bytes);
      if (!type) throw new Error("Attach PNG, JPEG, GIF, or WebP images.");
      return { key: localId(), bytes, type };
    }),
  );
}

export function base64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

export function pastedImages(data: DataTransfer): File[] {
  const files = Array.from(data.items)
    .filter((item) => item.kind === "file")
    .flatMap((item) => item.getAsFile() ?? []);
  return (files.length ? files : Array.from(data.files)).filter((file) => file.type.startsWith("image/"));
}
