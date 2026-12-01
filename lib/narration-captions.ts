import {
  normalizeTtsWordBoundaries,
  type TtsWordBoundary,
} from "@/lib/tts/boundaries";

export type NarrationCaptionCue = {
  words: TtsWordBoundary[];
  startMs: number;
  endMs: number;
};

export type ActiveNarrationCaption = {
  cue: NarrationCaptionCue;
  activeIndex: number;
};

export type NarrationCaptionOptions = {
  maxWordsPerLine?: number;
  maxCharsPerLine?: number;
};

export type NarrationCaptionDrawOptions = {
  width: number;
  height: number;
  position?: "center" | "lower" | "bottom";
  fontSize?: number;
};

export function buildNarrationCaptionCues(
  boundaries: TtsWordBoundary[],
  options: NarrationCaptionOptions = {},
): NarrationCaptionCue[] {
  const words = normalizeTtsWordBoundaries(boundaries);
  const maxWordsPerLine = options.maxWordsPerLine ?? 3;
  const maxCharsPerLine = options.maxCharsPerLine ?? 24;
  const chunks: TtsWordBoundary[][] = [];
  let chunk: TtsWordBoundary[] = [];
  let chunkLength = 0;

  for (const word of words) {
    const separatorLength = chunk.length ? 1 : 0;
    if (
      chunk.length &&
      (chunk.length >= maxWordsPerLine ||
        chunkLength + separatorLength + word.text.length > maxCharsPerLine)
    ) {
      chunks.push(chunk);
      chunk = [];
      chunkLength = 0;
    }
    chunk.push(word);
    chunkLength += (chunk.length > 1 ? 1 : 0) + word.text.length;
  }
  if (chunk.length) chunks.push(chunk);

  return chunks.map((chunkWords, index) => {
    const startMs = chunkWords[0].offsetMs;
    const lastWord = chunkWords[chunkWords.length - 1];
    const nextStart = chunks[index + 1]?.[0].offsetMs;
    const endMs = Math.max(
      nextStart ?? lastWord.offsetMs + lastWord.durationMs,
      startMs + 80,
    );
    return { words: chunkWords, startMs, endMs };
  });
}

export function getActiveNarrationCaption(
  cues: NarrationCaptionCue[],
  timeMs: number,
): ActiveNarrationCaption | null {
  if (!Number.isFinite(timeMs) || timeMs < 0) return null;
  for (const cue of cues) {
    if (timeMs < cue.startMs) return null;
    if (timeMs >= cue.endMs) continue;
    const activeIndex = cue.words.findIndex(
      (word) =>
        timeMs >= word.offsetMs &&
        timeMs < word.offsetMs + Math.max(word.durationMs, 1),
    );
    return {
      cue,
      activeIndex: activeIndex >= 0 ? activeIndex : cue.words.length - 1,
    };
  }
  return null;
}

function bounceScale(word: TtsWordBoundary, timeMs: number): number {
  const progress = Math.min(1, Math.max(0, (timeMs - word.offsetMs) / 120));
  return 1 + 0.18 * (1 - (1 - progress) ** 3);
}

export function drawNarrationCaptions(
  ctx: CanvasRenderingContext2D,
  cues: NarrationCaptionCue[],
  timeMs: number,
  options: NarrationCaptionDrawOptions,
): void {
  const active = getActiveNarrationCaption(cues, timeMs);
  if (!active) return;

  const fontSize = options.fontSize ?? Math.round(options.width * 0.07);
  const margin = options.width * 0.05;
  const maxWidth = options.width - margin * 2;
  const wordGap = fontSize * 0.3;
  const y =
    options.position === "bottom"
      ? options.height - Math.round(options.height * 0.12)
      : options.position === "center"
        ? options.height / 2
        : Math.round(options.height * 0.68);

  ctx.save();
  ctx.font = `700 ${fontSize}px Arial, sans-serif`;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  const widths = active.cue.words.map((word) => ctx.measureText(word.text).width);
  const totalWidth =
    widths.reduce((total, width) => total + width, 0) +
    wordGap * Math.max(0, active.cue.words.length - 1);
  const fitScale = totalWidth > maxWidth ? maxWidth / totalWidth : 1;
  let x = (options.width - totalWidth * fitScale) / 2;

  for (let index = 0; index < active.cue.words.length; index += 1) {
    const word = active.cue.words[index];
    const width = widths[index];
    const centerX = x + (width * fitScale) / 2;
    const isActive = index === active.activeIndex;
    const scale = fitScale * (isActive ? bounceScale(word, timeMs) : 1);

    ctx.save();
    ctx.translate(centerX, y);
    ctx.scale(scale, scale);
    ctx.lineJoin = "round";
    ctx.lineWidth = fontSize * 0.13;
    ctx.strokeStyle = "rgba(0, 0, 0, 0.82)";
    ctx.fillStyle = isActive ? "#ffe447" : "#ffffff";
    ctx.strokeText(word.text, -width / 2, 0);
    ctx.fillText(word.text, -width / 2, 0);
    ctx.restore();

    x += width * fitScale + wordGap * fitScale;
  }
  ctx.restore();
}
