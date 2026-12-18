import type { NarrationCaptionStyleId } from "@/lib/narration-captions";
import {
  readAvatarCaptionJobResponse,
  type PublicAvatarCaptionJob,
} from "./caption-jobs";

/**
 * Browser client for server-side avatar caption renders. The render
 * itself runs on the worker (headless Chromium frames + native ffmpeg),
 * so any browser can start/monitor/download it — no realtime tab bake.
 */

export async function enqueueAvatarCaptionJob(
  avatarJobId: string,
  captionStyleId: NarrationCaptionStyleId,
  captionFontScale?: number,
): Promise<PublicAvatarCaptionJob> {
  const response = await fetch(
    `/api/avatar/syntheses/${encodeURIComponent(avatarJobId)}/captions`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(
        captionFontScale === undefined
          ? { captionStyleId }
          : { captionStyleId, captionFontScale },
      ),
      credentials: "same-origin",
      cache: "no-store",
    },
  );
  return readAvatarCaptionJobResponse(
    response,
    "The captioned render could not be started.",
  );
}

export async function fetchAvatarCaptionJob(
  captionJobId: string,
): Promise<PublicAvatarCaptionJob> {
  const response = await fetch(
    `/api/avatar/captions/${encodeURIComponent(captionJobId)}`,
    { credentials: "same-origin", cache: "no-store" },
  );
  return readAvatarCaptionJobResponse(
    response,
    "The captioned render status could not be loaded.",
  );
}

export async function fetchLatestAvatarCaptionJob(
  avatarJobId: string,
): Promise<PublicAvatarCaptionJob | null> {
  const response = await fetch(
    `/api/avatar/syntheses/${encodeURIComponent(avatarJobId)}/captions`,
    { credentials: "same-origin", cache: "no-store" },
  );
  const data = (await response.json().catch(() => null)) as {
    job?: PublicAvatarCaptionJob | null;
    error?: string;
  } | null;
  if (!response.ok) {
    throw new Error(
      data?.error ?? "The captioned render status could not be loaded.",
    );
  }
  return data?.job ?? null;
}

export async function cancelAvatarCaptionJob(
  captionJobId: string,
): Promise<PublicAvatarCaptionJob> {
  const response = await fetch(
    `/api/avatar/captions/${encodeURIComponent(captionJobId)}`,
    { method: "DELETE", credentials: "same-origin", cache: "no-store" },
  );
  return readAvatarCaptionJobResponse(
    response,
    "The caption render could not be cancelled.",
  );
}

/** Same-origin attachment download (server sets the filename). */
export function triggerAvatarCaptionDownload(downloadUrl: string): void {
  const anchor = document.createElement("a");
  anchor.href = downloadUrl;
  anchor.download = "";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
}
