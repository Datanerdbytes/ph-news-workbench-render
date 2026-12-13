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
