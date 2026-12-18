import {
  MAX_POST_IMAGES,
  parseImages,
  type PublishImage,
} from "@/lib/facebook";
import {
  isLocalStagedUrl,
  stagedFileExtension,
  stagedFileSize,
  stagedFileToBuffer,
} from "@/lib/storage";

// Mirrors the /api/stage image cap: staged bytes are loaded into memory for
// the multipart photo upload, so anything larger must fail before the read
// instead of buffering unbounded staged content.
const MAX_LOCAL_IMAGE_BYTES = 10 * 1024 * 1024;

const LOCAL_IMAGE_TYPES: Record<string, { type: string; filename: string }> = {
  ".jpg": { type: "image/jpeg", filename: "post.jpg" },
  ".jpeg": { type: "image/jpeg", filename: "post.jpg" },
  ".png": { type: "image/png", filename: "post.png" },
  ".webp": { type: "image/webp", filename: "post.webp" },
};

/**
 * Resolve stored post image entries for Facebook publishing. `parseImages`
 * handles the existing shapes (public https URLs Facebook fetches itself,
 * and data URLs uploaded as bytes); local-driver staged photos are neither
 * — Facebook cannot fetch a `local-staged://` URL — so their bytes are read
 * from the local storage root and uploaded the same way data URLs are.
 * A missing local photo fails loudly instead of silently publishing a
 * text-only post.
 */
export async function resolvePublishImages(
  value: unknown,
): Promise<PublishImage[]> {
  if (!Array.isArray(value)) return [];
  const images: PublishImage[] = [];
  for (const entry of value) {
    if (images.length >= MAX_POST_IMAGES) break;
    if (typeof entry === "string" && isLocalStagedUrl(entry)) {
      const kind = LOCAL_IMAGE_TYPES[stagedFileExtension(entry)];
      if (!kind) {
        throw new Error("A staged photo has an unsupported file type.");
      }
      let size: number;
      try {
        size = await stagedFileSize(entry);
      } catch {
        throw new Error(
          "A staged photo could not be read from local storage.",
        );
      }
      if (size > MAX_LOCAL_IMAGE_BYTES) {
        throw new Error(
          "A staged photo is too large to publish (10 MB limit).",
        );
      }
      let bytes: Buffer;
      try {
        bytes = await stagedFileToBuffer(entry);
      } catch {
        throw new Error(
          "A staged photo could not be read from local storage.",
        );
      }
      images.push({
        base64: bytes.toString("base64"),
        type: kind.type,
        filename: kind.filename,
      });
      continue;
    }
    const [parsed] = parseImages([entry]);
    if (parsed) images.push(parsed);
  }
  return images;
}
