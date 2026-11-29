export type TtsWordBoundary = {
  text: string;
  offsetMs: number;
  durationMs: number;
};

export function normalizeTtsWordBoundaries(value: unknown): TtsWordBoundary[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error("The speech service returned no word timings.");
  }

  const boundaries = value
    .filter(
      (entry): entry is TtsWordBoundary =>
        Boolean(entry) &&
        typeof entry === "object" &&
        typeof (entry as TtsWordBoundary).text === "string" &&
        Boolean((entry as TtsWordBoundary).text.trim()),
    )
    .map((entry) => ({
      text: entry.text,
      offsetMs: Number(entry.offsetMs),
      durationMs: Number(entry.durationMs),
    }))
    .sort((a, b) => a.offsetMs - b.offsetMs);

  if (!boundaries.length) {
    throw new Error("The speech service returned no usable word timings.");
  }
  for (const boundary of boundaries) {
    if (
      !Number.isFinite(boundary.offsetMs) ||
      boundary.offsetMs < 0 ||
      !Number.isFinite(boundary.durationMs) ||
      boundary.durationMs < 0
    ) {
      throw new Error("The speech service returned invalid word timings.");
    }
  }
  return boundaries;
}
