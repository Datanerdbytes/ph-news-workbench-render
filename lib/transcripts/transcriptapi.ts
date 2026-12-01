import { transcriptLimits } from "./config";

const TRANSCRIPT_ENDPOINT = "https://transcriptapi.com/api/v2/youtube/transcript";
const MAX_ERROR_BYTES = 64 * 1024;

export type TranscriptSegment = {
  text: string;
  start: number;
  duration: number;
};

export type TranscriptMetadata = {
  title: string | null;
  authorName: string | null;
  authorUrl: string | null;
  thumbnailUrl: string | null;
};

export type TranscriptResult = {
  videoId: string;
  language: string;
  metadata: TranscriptMetadata;
  segments: TranscriptSegment[];
  durationSeconds: number | null;
  lengthText: string | null;
  providerCacheStatus: string | null;
};

export class TranscriptApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly retryable: boolean,
    public readonly retryAfterSeconds?: number,
    public readonly mayHaveChargedCredit = false,
  ) {
    super(message);
    this.name = "TranscriptApiError";
  }
}

function retryAfterSeconds(response: Response): number | undefined {
  const value = response.headers.get("retry-after");
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds);
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return undefined;
  return Math.max(0, Math.ceil((timestamp - Date.now()) / 1000));
}

async function readLimitedBytes(response: Response, maxBytes: number): Promise<Uint8Array> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new TranscriptApiError(
      502,
      "invalid_response",
      "The transcript service returned an oversized response.",
      false,
      undefined,
      true,
    );
  }

  const reader = response.body?.getReader();
  if (!reader) {
    const buffer = await response.arrayBuffer();
    if (buffer.byteLength > maxBytes) {
      throw new TranscriptApiError(
        502,
        "invalid_response",
        "The transcript service returned an oversized response.",
        false,
        undefined,
        true,
      );
    }
    return new Uint8Array(buffer);
  }

  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new TranscriptApiError(
        502,
        "invalid_response",
        "The transcript service returned an oversized response.",
        false,
        undefined,
        true,
      );
    }
    chunks.push(value);
  }

  const output = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return output;
}

function providerError(response: Response, body: string): TranscriptApiError {
  let code = "";
  try {
    const parsed = JSON.parse(body) as { code?: unknown };
    if (typeof parsed.code === "string") code = parsed.code;
  } catch {
    // The status code is still enough to return a safe error.
  }

  if (response.status === 401) {
    return new TranscriptApiError(
      503,
      "not_configured",
      "The saved TranscriptAPI key was rejected. Update it in Settings.",
      false,
    );
  }
  if (response.status === 402) {
    return new TranscriptApiError(
      402,
      "insufficient_credits",
      "The TranscriptAPI account is out of credits.",
      false,
    );
  }
  if (response.status === 404) {
    const messages: Record<string, [number, string, string]> = {
      no_captions: [422, "no_captions", "This video does not have captions available."],
      video_unavailable: [422, "video_unavailable", "This YouTube video is unavailable."],
      age_restricted: [422, "age_restricted", "This YouTube video is age-restricted."],
      live_not_started: [409, "live_not_started", "This live stream has not started yet."],
    };
    const mapped = messages[code];
    if (mapped) {
      return new TranscriptApiError(mapped[0], mapped[1], mapped[2], false);
    }
    return new TranscriptApiError(
      422,
      "transcript_unavailable",
      "A transcript is not available for this video.",
      false,
    );
  }
  if (response.status === 429) {
    return new TranscriptApiError(
      429,
      "rate_limited",
      "The transcript service is busy. Please try again shortly.",
      true,
      retryAfterSeconds(response),
    );
  }
  if (response.status >= 500) {
    return new TranscriptApiError(
      502,
      "provider_error",
      "The transcript service is unavailable. Please try again shortly.",
      true,
      undefined,
      true,
    );
  }
  return new TranscriptApiError(
    400,
    "provider_rejected",
    "The transcript service could not process this video.",
    false,
  );
}

function safeMetadata(value: unknown): TranscriptMetadata {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return {
      title: null,
      authorName: null,
      authorUrl: null,
      thumbnailUrl: null,
    };
  }
  const row = value as Record<string, unknown>;
  const text = (key: string) =>
    typeof row[key] === "string" && row[key].length <= 2048
      ? row[key] as string
      : null;
  return {
    title: text("title"),
    authorName: text("author_name"),
    authorUrl: text("author_url"),
    thumbnailUrl: text("thumbnail_url"),
  };
}

function parseTranscriptPayload(payload: unknown, videoId: string): TranscriptResult {
  const limits = transcriptLimits();
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("invalid payload");
  }
  const row = payload as Record<string, unknown>;
  if (row.video_id !== videoId) throw new Error("video id mismatch");
  if (typeof row.language !== "string" || !row.language || row.language.length > 64) {
    throw new Error("invalid language");
  }
  if (!Array.isArray(row.transcript) || !row.transcript.length) {
    throw new Error("empty transcript");
  }
  if (row.transcript.length > limits.maxSegments) {
    throw new Error("too many segments");
  }

  let textCharacters = 0;
  const segments = row.transcript.map((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new Error("invalid segment");
    }
    const segment = entry as Record<string, unknown>;
    if (
      typeof segment.text !== "string" ||
      !segment.text.trim() ||
      typeof segment.start !== "number" ||
      !Number.isFinite(segment.start) ||
      segment.start < 0 ||
      typeof segment.duration !== "number" ||
      !Number.isFinite(segment.duration) ||
      segment.duration < 0
    ) {
      throw new Error("invalid segment");
    }
    textCharacters += segment.text.length;
    if (textCharacters > limits.maxTextCharacters) {
      throw new Error("transcript too long");
    }
    return {
      text: segment.text,
      start: segment.start,
      duration: segment.duration,
    };
  });
  segments.sort((a, b) => a.start - b.start);

  return {
    videoId,
    language: row.language,
    metadata: safeMetadata(row.metadata),
    segments,
    durationSeconds:
      typeof row.length_seconds === "number" && Number.isFinite(row.length_seconds)
        ? Math.max(0, Math.round(row.length_seconds))
        : null,
    lengthText: typeof row.lengthText === "string" ? row.lengthText.slice(0, 64) : null,
    providerCacheStatus: null,
  };
}

export async function fetchYouTubeTranscript(input: {
  videoId: string;
  canonicalUrl: string;
  apiKey: string;
  signal?: AbortSignal;
}): Promise<TranscriptResult> {
  const apiKey = input.apiKey.trim();
  if (!apiKey) {
    throw new TranscriptApiError(
      503,
      "not_configured",
      "TranscriptAPI is not configured for this workspace.",
      false,
    );
  }

  const url = new URL(TRANSCRIPT_ENDPOINT);
  url.searchParams.set("video_url", input.canonicalUrl);
  url.searchParams.set("format", "json");
  url.searchParams.set("include_timestamp", "true");
  url.searchParams.set("send_metadata", "true");
  const limits = transcriptLimits();
  const timeout = AbortSignal.timeout(limits.timeoutMs);
  const signal = input.signal
    ? AbortSignal.any([input.signal, timeout])
    : timeout;

  let response: Response;
  try {
    response = await fetch(url, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: "application/json",
        "User-Agent": "PH-News-Workbench/1.0",
      },
      cache: "no-store",
      redirect: "error",
      signal,
    });
  } catch (error) {
    const timedOut = error instanceof Error && error.name === "TimeoutError";
    throw new TranscriptApiError(
      timedOut ? 504 : 502,
      timedOut ? "timeout" : "provider_error",
      timedOut
        ? "The transcript service took too long. Please try again."
        : "The transcript service could not be reached. Please try again.",
      true,
      undefined,
      true,
    );
  }

  if (!response.ok) {
    const bytes = await readLimitedBytes(response, MAX_ERROR_BYTES).catch(
      () => new Uint8Array(),
    );
    throw providerError(response, new TextDecoder().decode(bytes));
  }

  const bytes = await readLimitedBytes(response, limits.maxResponseBytes);
  let payload: unknown;
  try {
    payload = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new TranscriptApiError(
      502,
      "invalid_response",
      "The transcript service returned an unreadable response.",
      false,
      undefined,
      true,
    );
  }

  try {
    const result = parseTranscriptPayload(payload, input.videoId);
    return {
      ...result,
      providerCacheStatus: response.headers.get("x-cache-status"),
    };
  } catch {
    throw new TranscriptApiError(
      502,
      "invalid_response",
      "The transcript service returned an invalid response.",
      false,
      undefined,
      true,
    );
  }
}
