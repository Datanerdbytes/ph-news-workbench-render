import type { TranscriptSegment } from "./transcriptapi";

export type TranscriptFormat = "txt" | "srt" | "vtt";

function orderedSegments(segments: TranscriptSegment[]): TranscriptSegment[] {
  return [...segments].sort((a, b) => a.start - b.start);
}

function timestamp(seconds: number, separator: "," | "."): string {
  const totalMs = Math.max(0, Math.round(seconds * 1000));
  const hours = Math.floor(totalMs / 3_600_000);
  const minutes = Math.floor((totalMs % 3_600_000) / 60_000);
  const secs = Math.floor((totalMs % 60_000) / 1000);
  const ms = totalMs % 1000;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}${separator}${String(ms).padStart(3, "0")}`;
}

function escapeVtt(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function formatTranscriptText(segments: TranscriptSegment[]): string {
  const text = orderedSegments(segments)
    .map((segment) => segment.text.trim())
    .filter(Boolean)
    .join("\n");
  return text ? `${text}\n` : "";
}

export function formatSrt(segments: TranscriptSegment[]): string {
  const ordered = orderedSegments(segments);
  return ordered
    .map((segment, index) => {
      const next = ordered[index + 1];
      const fallbackDuration = segment.duration > 0 ? segment.duration : 2;
      let end = segment.start + fallbackDuration;
      if (next) end = Math.min(end, Math.max(segment.start, next.start));
      return `${index + 1}\n${timestamp(segment.start, ",")} --> ${timestamp(end, ",")}\n${segment.text.trim()}\n`;
    })
    .join("\n");
}

export function formatVtt(segments: TranscriptSegment[]): string {
  const ordered = orderedSegments(segments);
  const cues = ordered
    .map((segment, index) => {
      const next = ordered[index + 1];
      const fallbackDuration = segment.duration > 0 ? segment.duration : 2;
      let end = segment.start + fallbackDuration;
      if (next) end = Math.min(end, Math.max(segment.start, next.start));
      return `${timestamp(segment.start, ".")} --> ${timestamp(end, ".")}\n${escapeVtt(segment.text.trim())}\n`;
    })
    .join("\n");
  return `WEBVTT\n\n${cues}`;
}

export function transcriptFileName(title: string | null, videoId: string, format: TranscriptFormat): string {
  const safeTitle = (title ?? "youtube-transcript")
    .normalize("NFKD")
    .replace(/[^A-Za-z0-9 _-]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80) || "youtube-transcript";
  return `${safeTitle}-${videoId}.${format}`;
}
