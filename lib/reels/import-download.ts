/**
 * Pulls a finished download back into the Reels composer. The worker uploads
 * a Safari-safe H.264 rendition, so the imported file previews everywhere.
 */

export type DownloadedVideo = {
  file: File;
  fileName: string;
  platform: string;
};

/** Reads the `?video=<jobId>` handoff parameter from a query string. */
export function parseVideoParam(search: string): string | null {
  const params = new URLSearchParams(search);
  const value = params.get("video")?.trim();
  return value ? value : null;
}

export async function fetchDownloadedVideo(jobId: string): Promise<DownloadedVideo> {
  const meta = await fetch(`/api/downloads/${jobId}`, { cache: "no-store" });
  const metaData = (await meta.json().catch(() => null)) as
    | { job?: { fileName?: string | null; platform?: string }; error?: string }
    | null;
  if (!meta.ok) {
    throw new Error(metaData?.error ?? "The download could not be opened.");
  }

  const res = await fetch(`/api/downloads/${jobId}/file`, { cache: "no-store" });
  if (!res.ok) {
    // The file route redirects cloud jobs to the Blob CDN, so its status is
    // the CDN's: 409 means the job hasn't finished, but 404 means the stored
    // blob is gone (e.g. the store was wiped) and only a re-download helps.
    throw new Error(
      res.status === 404
        ? "The stored video is no longer in the cloud library. Re-download it from the Downloads page."
        : "The downloaded video file is not ready yet.",
    );
  }
  const blob = await res.blob();
  const fileName = metaData?.job?.fileName?.trim() || `${jobId}.mp4`;
  return {
    file: new File([blob], fileName, { type: blob.type || "video/mp4" }),
    fileName,
    platform: metaData?.job?.platform ?? "",
  };
}
