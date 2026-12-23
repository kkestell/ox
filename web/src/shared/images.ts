/**
 * The media type of the image file `bytes`, if urd takes its format: as
 * `media_type` in `crates/ur-protocol/src/attachments.rs` tells it.
 */
export function mediaType(bytes: Uint8Array) {
  const start = String.fromCharCode(...bytes.subarray(0, 12));
  if (start.startsWith("\x89PNG\r\n\x1a\n")) return "image/png";
  if (start.startsWith("\xff\xd8\xff")) return "image/jpeg";
  if (start.startsWith("GIF87a") || start.startsWith("GIF89a")) {
    return "image/gif";
  }
  if (start.startsWith("RIFF") && start.startsWith("WEBP", 8)) {
    return "image/webp";
  }
  return null;
}
