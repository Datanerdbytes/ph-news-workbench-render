import {
  MAX_REEL_PHOTO_BYTES,
  REEL_PHOTO_MAX_DIMENSION,
} from "./limits";

const PHOTO_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const PHOTO_EXTENSIONS = new Set([".jpg", ".jpeg", ".png", ".webp"]);

export type ReelPhoto = {
  id: string;
  file: File;
  url: string;
  name: string;
  width: number;
  height: number;
};

export function reelPhotoFileError(file: File): string | null {
  const extension = file.name.toLowerCase().match(/\.[^.]+$/)?.[0] ?? "";
  if (!PHOTO_TYPES.has(file.type) && !PHOTO_EXTENSIONS.has(extension)) {
    return "Choose a JPEG, PNG, or WebP image. Convert HEIC files before uploading.";
  }
  if (file.size > MAX_REEL_PHOTO_BYTES) {
    return "Each photo must be 20 MB or smaller.";
  }
  return null;
}

function readAsDataUrl(file: File, signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    const abort = () => {
      reader.abort();
      reject(new DOMException("Aborted", "AbortError"));
    };
    reader.onload = () => {
      signal?.removeEventListener("abort", abort);
      if (typeof reader.result === "string") resolve(reader.result);
      else reject(new Error("The photo could not be read."));
    };
    reader.onerror = () => {
      signal?.removeEventListener("abort", abort);
      reject(new Error("The photo could not be read."));
    };
    signal?.addEventListener("abort", abort, { once: true });
    reader.readAsDataURL(file);
  });
}

function loadImage(source: string, signal?: AbortSignal): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new window.Image();
    const abort = () => {
      image.onload = null;
      image.onerror = null;
      reject(new DOMException("Aborted", "AbortError"));
    };
    image.onload = () => {
      signal?.removeEventListener("abort", abort);
      resolve(image);
    };
    image.onerror = () => {
      signal?.removeEventListener("abort", abort);
      reject(new Error("The photo could not be decoded."));
    };
    signal?.addEventListener("abort", abort, { once: true });
    image.src = source;
  });
}

function canvasToBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new Error("The photo could not be compressed."));
      },
      "image/jpeg",
      0.85,
    );
  });
}

export async function prepareReelPhoto(
  file: File,
  signal?: AbortSignal,
): Promise<ReelPhoto> {
  const error = reelPhotoFileError(file);
  if (error) throw new Error(error);
  const source = await readAsDataUrl(file, signal);
  const image = await loadImage(source, signal);
  if (!image.naturalWidth || !image.naturalHeight) {
    throw new Error("The photo has no readable dimensions.");
  }
  const scale = Math.min(
    1,
    REEL_PHOTO_MAX_DIMENSION / Math.max(image.naturalWidth, image.naturalHeight),
  );
  const width = Math.max(1, Math.round(image.naturalWidth * scale));
  const height = Math.max(1, Math.round(image.naturalHeight * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Photo compression is unavailable in this browser.");
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, width, height);
  context.drawImage(image, 0, 0, width, height);
  const blob = await canvasToBlob(canvas);
  const compressed = new File(
    [blob],
    file.name.replace(/\.[^.]+$/, "") + ".jpg",
    { type: "image/jpeg" },
  );
  return {
    id: globalThis.crypto.randomUUID(),
    file: compressed,
    url: URL.createObjectURL(compressed),
    name: file.name,
    width,
    height,
  };
}

export function revokeReelPhoto(photo: ReelPhoto): void {
  URL.revokeObjectURL(photo.url);
}
