import {
  avatarMediaType,
  hasAvatarHeader,
} from "@/lib/avatar/output";
import type { AvatarOutputFormat } from "@/lib/avatar/jobs";
import { aspectPreset, type VideoFrame } from "./frame";
import { transcodeInBrowser } from "@/lib/reels/browser-normalize";
import {
  COMPOSITION_HEIGHT,
  COMPOSITION_WIDTH,
  avatarPlacementPixels,
  type AvatarPlacement,
} from "./composition";

const MAX_AVATAR_BYTES = 256 * 1024 * 1024;
const AVATAR_LOAD_TIMEOUT_MS = 60_000;

export type LoadedAvatarVideo = {
  video: HTMLVideoElement;
  release: () => void;
};

export type PreparedAvatarVideoSource = {
  url: string;
  owned: boolean;
};

let managedS3Origin: string | null | undefined;
let managedS3OriginRequest: Promise<string | null> | null = null;
const avatarBlobRequests = new Map<string, Promise<Blob>>();

function normalizePublicOrigin(value: unknown): string | null {
  if (typeof value !== "string" || !value) return null;
  try {
    const url = new URL(value);
    if (
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      (url.protocol !== "https:" && url.protocol !== "http:")
    ) {
      return null;
    }
    return url.origin;
  } catch {
    return null;
  }
}

async function getManagedS3Origin(): Promise<string | null> {
  if (process.env.NEXT_PUBLIC_STORAGE_DRIVER?.trim() !== "s3") return null;
  if (managedS3Origin !== undefined) return managedS3Origin;
  if (!managedS3OriginRequest) {
    managedS3OriginRequest = (async () => {
      const controller = new AbortController();
      const timeout = setTimeout(
        () => controller.abort(),
        AVATAR_LOAD_TIMEOUT_MS,
      );
      try {
        const response = await fetch("/api/stage", {
          credentials: "same-origin",
          cache: "no-store",
          redirect: "error",
          signal: controller.signal,
        });
        if (!response.ok) return null;
        const data = (await response.json().catch(() => null)) as {
          publicOrigin?: unknown;
        } | null;
        return normalizePublicOrigin(data?.publicOrigin);
      } catch {
        return null;
      } finally {
        clearTimeout(timeout);
      }
    })().finally(() => {
      managedS3OriginRequest = null;
    });
  }
  const origin = await managedS3OriginRequest;
  if (origin) managedS3Origin = origin;
  return origin;
}

function allowedAvatarUrl(url: URL, s3Origin: string | null): boolean {
  if (url.username || url.password) return false;
  if (url.protocol === "blob:") return Boolean(url.pathname);
  if (url.origin === window.location.origin) {
    return url.protocol === "https:" || url.protocol === "http:";
  }
  if (s3Origin && url.origin === s3Origin) return true;
  if (url.protocol !== "https:") return false;
  const host = url.hostname.toLowerCase();
  return (
    host === "huggingface.co" ||
    host.endsWith(".public.blob.vercel-storage.com")
  );
}

async function readAvatarBlob(response: Response): Promise<Blob> {
  const contentLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > MAX_AVATAR_BYTES) {
    throw new Error("The avatar video is too large to composite in this browser.");
  }
  const contentType = response.headers.get("content-type")?.split(";")[0].trim();
  if (
    contentType &&
    contentType !== "video/mp4" &&
    contentType !== "video/webm" &&
    contentType !== "application/octet-stream" &&
    contentType !== "binary/octet-stream"
  ) {
    throw new Error("The avatar source is not an MP4 or WebM video.");
  }
  if (!response.body) {
    const blob = await response.blob();
    if (blob.size > MAX_AVATAR_BYTES) {
      throw new Error("The avatar video is too large to composite in this browser.");
    }
    return blob;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_AVATAR_BYTES) {
      await reader.cancel().catch(() => {});
      throw new Error("The avatar video is too large to composite in this browser.");
    }
    chunks.push(value);
  }
  return new Blob(chunks as BlobPart[], {
    type: contentType || "video/mp4",
  });
}

export async function fetchValidatedAvatarBlob(
  source: string,
): Promise<Blob> {
  const current = new URL(source, window.location.href);
  const s3Origin = await getManagedS3Origin();
  if (!allowedAvatarUrl(current, s3Origin)) {
    throw new Error("The avatar video source is not supported.");
  }
  const key = current.href;
  const existing = avatarBlobRequests.get(key);
  if (existing) return existing;

  const request = (async () => {
    const controller = new AbortController();
    const timeout = setTimeout(
      () => controller.abort(),
      AVATAR_LOAD_TIMEOUT_MS,
    );
    try {
      // Redirects are resolved server-side: avatar media is served by the
      // workspace-authenticated syntheses route, which validates every hop
      // against storage before streaming. A browser-side hop can neither be
      // inspected (`redirect: "manual"` yields opaque responses) nor safely
      // followed (`redirect: "follow"` would chase any host), so any 3xx
      // fails closed here.
      const response = await fetch(current, {
        credentials:
          current.origin === window.location.origin ? "same-origin" : "omit",
        redirect: "error",
        signal: controller.signal,
      });
      if (response.status >= 300 && response.status < 400) {
        throw new Error("The avatar video redirect could not be verified.");
      }
      if (!response.ok) {
        throw new Error("The avatar video could not be loaded for compositing.");
      }
      const finalUrl = new URL(response.url || current.href);
      if (!allowedAvatarUrl(finalUrl, s3Origin)) {
        throw new Error(
          "The avatar video response came from an unapproved source.",
        );
      }

      const blob = await readAvatarBlob(response);
      if (!blob.size) {
        throw new Error("The avatar video is empty.");
      }
      const header = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
      const outputFormat: AvatarOutputFormat | null = hasAvatarHeader(header, "mp4")
        ? "mp4"
        : hasAvatarHeader(header, "webm")
          ? "webm"
          : null;
      if (!outputFormat) {
        throw new Error("The avatar source is not a valid MP4 or WebM video.");
      }
      return blob.type === avatarMediaType(outputFormat)
        ? blob
        : blob.slice(0, blob.size, avatarMediaType(outputFormat));
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") {
        throw new Error("The avatar video took too long to load.");
      }
      throw error;
    } finally {
      clearTimeout(timeout);
    }
  })();

  avatarBlobRequests.set(key, request);
  try {
    return await request;
  } finally {
    if (avatarBlobRequests.get(key) === request) avatarBlobRequests.delete(key);
  }
}

export async function prepareAvatarVideoSource(
  source: string,
  options: { progressive?: boolean } = {},
): Promise<PreparedAvatarVideoSource> {
  const current = new URL(source, window.location.href);
  if (current.protocol === "blob:") {
    return { url: current.href, owned: false };
  }
  if (options.progressive && current.origin === window.location.origin) {
    // Same-origin avatar media routes validate the stream server-side
    // (status, content-type, size cap, and MP4/WebM magic bytes). Handing the
    // route to the video element lets the browser start playing as bytes
    // arrive instead of downloading the entire avatar into a Blob first —
    // a large avatar would otherwise exceed the load timeout on a slow
    // connection before the preview ever shows a frame. The video element
    // attaches the session cookie automatically.
    return { url: current.href, owned: false };
  }
  const blob = await fetchValidatedAvatarBlob(source);
  return { url: URL.createObjectURL(blob), owned: true };
}

export async function loadAvatarVideo(source: string): Promise<LoadedAvatarVideo> {
  let local: PreparedAvatarVideoSource | undefined;
  const video = document.createElement("video");
  video.playsInline = true;
  video.preload = "auto";

  try {
    // Use progressive loading so same-origin avatar routes stream directly
    // into the video element — loadeddata fires when the first frames arrive,
    // not after the entire file downloads. Canvas compositing (bake/slideshow)
    // buffers the rest in the background via preload="auto".
    local = await prepareAvatarVideoSource(source, { progressive: true });
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        video.onloadeddata = null;
        video.onerror = null;
        reject(new Error("The avatar video took too long to load."));
      }, AVATAR_LOAD_TIMEOUT_MS);
      video.onloadeddata = () => {
        clearTimeout(timer);
        video.onloadeddata = null;
        video.onerror = null;
        resolve();
      };
      video.onerror = () => {
        clearTimeout(timer);
        video.onloadeddata = null;
        video.onerror = null;
        reject(new Error("The avatar video could not be decoded."));
      };
      video.src = local!.url;
      video.load();
    });
    if (
      !Number.isFinite(video.duration) ||
      video.duration <= 0 ||
      !video.videoWidth ||
      !video.videoHeight
    ) {
      throw new Error("The avatar video has no playable media.");
    }
    video.currentTime = 0;
    return {
      video,
      release: () => {
        video.onloadeddata = null;
        video.onerror = null;
        video.pause();
        video.removeAttribute("src");
        video.load();
        if (local?.owned) URL.revokeObjectURL(local.url);
      },
    };
  } catch (error) {
    video.pause();
    video.removeAttribute("src");
    video.load();
    if (local?.owned) URL.revokeObjectURL(local.url);
    if (error instanceof Error && error.name === "AbortError") {
      throw new Error("The avatar video took too long to load.");
    }
    throw error;
  }
}

export async function flattenTransparentAvatar(
  source: string,
  onProgress?: (ratio: number) => void,
  frame?: VideoFrame,
): Promise<File> {
  const blob = await fetchValidatedAvatarBlob(source);
  if (!hasAvatarHeader(new Uint8Array(await blob.slice(0, 4).arrayBuffer()), "webm")) {
    throw new Error("The transparent avatar source is not a valid WebM video.");
  }
  const preset = frame ? aspectPreset(frame.presetId) : null;
  return transcodeInBrowser(
    blob,
    "avatar.webm",
    onProgress,
    preset
      ? {
          outputSize: {
            width: preset.width,
            height: preset.height,
            fit: frame?.fit ?? "fit",
          },
        }
      : { preserveAspect: true },
  );
}

export function drawAvatarVideo(
  context: CanvasRenderingContext2D,
  video: HTMLVideoElement,
  placement: AvatarPlacement,
  width = COMPOSITION_WIDTH,
  height = COMPOSITION_HEIGHT,
): void {
  if (video.readyState < 2) return;
  const sourceWidth = video.videoWidth || 16;
  const sourceHeight = video.videoHeight || 9;
  const pixels = avatarPlacementPixels(
    placement,
    sourceWidth / sourceHeight,
    width,
    height,
  );
  context.drawImage(
    video,
    pixels.x,
    pixels.y,
    pixels.width,
    pixels.height,
  );
}
