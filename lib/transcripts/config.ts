function positiveInteger(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

export function youtubeTranscriptsEnabled(): boolean {
  return process.env.YOUTUBE_TRANSCRIPTS_ENABLED === "true";
}

export function transcriptLimits() {
  return {
    dailyCredits: positiveInteger("YOUTUBE_TRANSCRIPT_DAILY_CREDITS", 20),
    timeoutMs: positiveInteger("YOUTUBE_TRANSCRIPT_TIMEOUT_MS", 45_000),
    maxResponseBytes: positiveInteger(
      "YOUTUBE_TRANSCRIPT_MAX_RESPONSE_BYTES",
      5 * 1024 * 1024,
    ),
    maxSegments: positiveInteger("YOUTUBE_TRANSCRIPT_MAX_SEGMENTS", 10_000),
    maxTextCharacters: positiveInteger(
      "YOUTUBE_TRANSCRIPT_MAX_TEXT_CHARACTERS",
      2_000_000,
    ),
  };
}
