export type DownloadStatus =
  | "queued"
  | "fetching"
  | "downloading"
  | "finalizing"
  | "done"
  | "failed"
  | "cancelled";

export const ACTIVE_DOWNLOAD_STATUSES: DownloadStatus[] = [
  "queued",
  "fetching",
  "downloading",
  "finalizing",
];

/** Row shape projected by the downloads routes (created_at as epoch ms). */
export type DownloadJobRow = {
  id: string;
  platform: string;
  quality: string;
  status: DownloadStatus;
  progress: number | null;
  status_message: string;
  file_name: string | null;
  blob_url: string | null;
  save_location: string | null;
  error: string | null;
  log_lines?: unknown;
  created_at_ms: number;
};

export function parseLogLines(value: unknown): string[] {
  if (!Array.isArray(value)) return [];

  return value.flatMap((entry) => {
    const line =
      typeof entry === "string"
        ? entry
        : entry !== null && typeof entry === "object" && "line" in entry && typeof entry.line === "string"
          ? entry.line
          : null;
    return line === null ? [] : [line.trim().slice(0, 1000)];
  });
}

export function publicDownloadRow(row: DownloadJobRow) {
  return {
    id: row.id,
    kind: "video" as const,
    platform: row.platform,
    quality: row.quality,
    status: row.status,
    progress: row.progress,
    statusMessage: row.status_message,
    logs: parseLogLines(row.log_lines),
    fileName: row.file_name,
    saveLocation: row.save_location ?? (row.blob_url ? "Cloud library" : null),
    source: "cloud" as const,
    error: row.error,
    createdAt: row.created_at_ms,
  };
}