// Export format labelling for the compose video editor (Phase 3).
//
// MediaRecorder prefers MP4 but can fall back to WebM depending on the
// browser. The export UI labels which container the recording actually used
// so the user is never surprised by the downloaded file's extension.

/**
 * Short user-facing label for a recorded container type. Unknown or empty
 * types fall back to a generic "Video" label rather than guessing.
 */
export function exportFormatLabel(mimeType: string | null | undefined): string {
  if (!mimeType) return "Video";
  const normalized = mimeType.toLowerCase();
  if (normalized.includes("mp4")) return "MP4";
  if (normalized.includes("webm")) return "WebM";
  return "Video";
}

/**
 * Elapsed time for the export progress hint. The bake is a realtime
 * MediaRecorder capture, so "how long has this been running" is the honest
 * progress signal the user can act on — format it as M:SS.
 */
export function formatExportElapsed(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const total = Math.floor(seconds);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}
