export const maxImageBytes = 10 << 20;
export const tooLarge = "Images are larger than 10 MiB.";
export const acceptImages = "image/png,image/jpeg,image/gif,image/webp";
export type Attachment = {
  readonly key: string;
  readonly memoryOnly?: true;
  readonly bytes: Uint8Array<ArrayBuffer>;
  readonly type: string;
};
export type Rejection = { key: string; name: string; reason: string };
export type AttachmentItem = Attachment | Rejection;
export const isImage = <T extends AttachmentItem>(item: T): item is Extract<T, Attachment> => "bytes" in item;
export const storedImageURL = (session: string, id: string) =>
  `/images/${encodeURIComponent(session)}/${encodeURIComponent(id)}`;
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

export const storedKeys = (items: readonly AttachmentItem[] = []) =>
  items
    .filter(isImage)
    .filter((image) => !image.memoryOnly)
    .map((image) => image.key);
export const byteCount = (items: readonly AttachmentItem[] = []) =>
  items.reduce((sum, item) => sum + (isImage(item) ? item.bytes.length : 0), 0);

export function sizeRejection(size: number, existing: number) {
  if (existing + size <= maxImageBytes) return undefined;
  const label =
    size < 1024
      ? `${size} B`
      : size < 1 << 20
        ? `${Math.ceil(size / 1024)} KB`
        : `${Number((size / (1 << 20)).toFixed(1))} MB`;
  return `${label} · max ${maxImageBytes >> 20} MB total`;
}

export async function readImages(files: readonly File[], existing: number) {
  const items: (AttachmentItem & { name: string })[] = [];
  for (const file of files) {
    const key = localId(),
      name = file.name;
    let reason = sizeRejection(file.size, existing);
    if (!reason) {
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const type = imageType(bytes);
        if (type) {
          items.push({ key, name, bytes, type });
          existing += bytes.length;
          continue;
        }
        const extension = name.match(/\.[^.]+$/)?.[0];
        reason = extension ? `${extension} · images only` : "Images only";
      } catch {
        reason = "Could not read file";
      }
    }
    items.push({ key, name, reason });
  }
  return items;
}

export function base64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

export function transferredFiles(data: DataTransfer): File[] {
  const files = Array.from(data.items)
    .filter((item) => item.kind === "file")
    .flatMap((item) => item.getAsFile() ?? []);
  return files.length ? files : Array.from(data.files);
}
