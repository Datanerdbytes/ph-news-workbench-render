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
  styleId?: NarrationCaptionStyleId;
};

export type NarrationCaptionStyleId =
  | "bounce"
  | "fade"
  | "wave"
  | "typewriter";

export const CAPTION_FONT_SCALE_MIN = 0.6;
export const CAPTION_FONT_SCALE_MAX = 2;
export const DEFAULT_CAPTION_FONT_SCALE = 1;

/**
 * Clamps a requested subtitle-size scale to the slider range, defaulting
 * missing/non-finite values to 100%. Shared by the browser previews and the
 * server-side caption render so both store and draw the same scale.
 */
export function normalizeCaptionFontScale(
  scale?: number | null,
): number {
  if (typeof scale !== "number" || !Number.isFinite(scale)) {
    return DEFAULT_CAPTION_FONT_SCALE;
  }
  return Math.min(
    CAPTION_FONT_SCALE_MAX,
    Math.max(CAPTION_FONT_SCALE_MIN, scale),
  );
}

/**
 * Shared caption font sizing: 3.5% of the frame width, scaled by the user's
 * subtitle-size preference and clamped to a sane range. Every preview and
 * bake path sizes captions through here so the editor preview matches the
 * published output at any scale.
 */
export function captionFontSize(
  width: number,
  scale: number = DEFAULT_CAPTION_FONT_SCALE,
): number {
  return Math.max(1, Math.round(width * 0.035 * normalizeCaptionFontScale(scale)));
}

export type NarrationCaptionStyle = {
  id: NarrationCaptionStyleId;
  label: string;
  description: string;
};

/** Subtitle animations offered in the composer; the first entry is the default. */
export const NARRATION_CAPTION_STYLES: NarrationCaptionStyle[] = [
  {
    id: "bounce",
    label: "Bounce",
    description: "Each word pops in with a springy bounce.",
  },
  {
    id: "fade",
    label: "Karaoke fade",
    description: "Words light up as they are spoken.",
  },
  {
    id: "wave",
    label: "Wave",
    description: "The active word lifts off the line.",
  },
  {
    id: "typewriter",
    label: "Typewriter",
    description: "Words appear one by one.",
  },
];

const DEFAULT_CAPTION_STYLE: NarrationCaptionStyleId = "bounce";

export function getNarrationCaptionStyle(
  styleId: string | null | undefined,
): NarrationCaptionStyle {
  const id = NARRATION_CAPTION_STYLES.some((style) => style.id === styleId)
    ? (styleId as NarrationCaptionStyleId)
    : DEFAULT_CAPTION_STYLE;
  return (
    NARRATION_CAPTION_STYLES.find((style) => style.id === id) ??
    NARRATION_CAPTION_STYLES[0]
  );
}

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

/** 0→1 over the first 120ms a word is active, eased out. */
function wordEntryProgress(word: TtsWordBoundary, timeMs: number): number {
  const progress = Math.min(1, Math.max(0, (timeMs - word.offsetMs) / 120));
  return 1 - (1 - progress) ** 3;
}

function bounceScale(word: TtsWordBoundary, timeMs: number): number {
  return 1 + 0.18 * wordEntryProgress(word, timeMs);
}

type CaptionWordRender = {
  scale: number;
  /** Vertical offset in em relative to the font size; negative lifts up. */
  offsetYEm: number;
  alpha: number;
  fill: string;
};

const ACTIVE_FILL = "#ffe447";
const INACTIVE_FILL = "#ffffff";
const UNSPOKEN_ALPHA = 0.4;

function renderWord(
  styleId: NarrationCaptionStyleId,
  word: TtsWordBoundary,
  timeMs: number,
  isActive: boolean,
  isSpoken: boolean,
  maxScale: number,
): CaptionWordRender {
  if (styleId === "fade") {
    return {
      scale: 1,
      offsetYEm: 0,
      alpha: isActive || isSpoken ? 1 : UNSPOKEN_ALPHA,
      fill: isActive ? ACTIVE_FILL : INACTIVE_FILL,
    };
  }
  if (styleId === "wave") {
    const lift = isActive ? wordEntryProgress(word, timeMs) : 0;
    return {
      scale: 1,
      offsetYEm: -0.3 * lift,
      alpha: isActive || isSpoken ? 1 : UNSPOKEN_ALPHA,
      fill: isActive ? ACTIVE_FILL : INACTIVE_FILL,
    };
  }
  if (styleId === "typewriter") {
    const entry = isActive ? wordEntryProgress(word, timeMs) : 1;
    return {
      scale: 1,
      offsetYEm: 0,
      alpha: isActive ? entry : 1,
      fill: isActive ? ACTIVE_FILL : INACTIVE_FILL,
    };
  }
  // bounce (default)
  return {
    scale: isActive ? Math.min(bounceScale(word, timeMs), maxScale) : 1,
    offsetYEm: 0,
    alpha: 1,
    fill: isActive ? ACTIVE_FILL : INACTIVE_FILL,
  };
}

export function drawNarrationCaptions(
  ctx: CanvasRenderingContext2D,
  cues: NarrationCaptionCue[],
  timeMs: number,
  options: NarrationCaptionDrawOptions,
): void {
  const active = getActiveNarrationCaption(cues, timeMs);
  if (!active) return;

  const margin = options.width * 0.05;
  const maxWidth = options.width - margin * 2;
  // The active word pops up to 1.18× (bounceScale's peak) and its outline
  // stroke extends past measureText's advance width, so a long word sized by
  // the default factor clips past both edges. Shrink the font until the
  // cue's widest word fits the safe area even at peak bounce.
  const bouncePeak = 1.18;
  const strokeFactor = 0.13;
  let fontSize = options.fontSize ?? Math.round(options.width * 0.07);
  ctx.font = `700 ${fontSize}px Arial, sans-serif`;
  const widestWord = active.cue.words.length
    ? Math.max(
        ...active.cue.words.map((word) => ctx.measureText(word.text).width)
      )
    : 0;
  if (widestWord > 0) {
    const needed = widestWord * bouncePeak + fontSize * strokeFactor;
    if (needed > maxWidth) {
      fontSize = Math.max(12, Math.floor((fontSize * maxWidth) / needed));
      ctx.font = `700 ${fontSize}px Arial, sans-serif`;
    }
  }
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
  const styleId = getNarrationCaptionStyle(options.styleId).id;
  // Typewriter reserves space only for the words spoken so far, so the
  // visible run stays centered as it grows; every other style shows and
  // lays out the whole line.
  const isVisible =
    styleId === "typewriter"
      ? active.cue.words.map((_word, index) => index <= active.activeIndex)
      : active.cue.words.map(() => true);
  const visibleWidths = widths.filter((_width, index) => isVisible[index]);
  const totalWidth =
    visibleWidths.reduce((total, width) => total + width, 0) +
    wordGap * Math.max(0, visibleWidths.length - 1);
  const fitScale = totalWidth > maxWidth ? maxWidth / totalWidth : 1;
  // The bounce multiplies on top of fitScale, so a cue line that already
  // fills the safe area would widen past it. Cap the active word's pop to
  // what the margins can absorb — it still bounces, just never off-canvas.
  const hardLimit = options.width * 0.98;
  const activeScaledWidth = (widths[active.activeIndex] ?? 0) * fitScale;
  const maxBounce =
    activeScaledWidth > 0
      ? Math.max(1, 1 + (hardLimit - totalWidth * fitScale) / activeScaledWidth)
      : 1;
  let x = (options.width - totalWidth * fitScale) / 2;

  for (let index = 0; index < active.cue.words.length; index += 1) {
    if (!isVisible[index]) continue;
    const word = active.cue.words[index];
    const width = widths[index];
    const centerX = x + (width * fitScale) / 2;
    const isActive = index === active.activeIndex;
    const render = renderWord(
      styleId,
      word,
      timeMs,
      isActive,
      index < active.activeIndex,
      maxBounce,
    );
    const scale = fitScale * render.scale;

    ctx.save();
    ctx.globalAlpha = render.alpha;
    ctx.translate(centerX, y + render.offsetYEm * fontSize);
    ctx.scale(scale, scale);
    ctx.lineJoin = "round";
    ctx.lineWidth = fontSize * 0.13;
    ctx.strokeStyle = "rgba(0, 0, 0, 0.82)";
    ctx.fillStyle = render.fill;
    ctx.strokeText(word.text, -width / 2, 0);
    ctx.fillText(word.text, -width / 2, 0);
    ctx.restore();

    x += width * fitScale + wordGap * fitScale;
  }
  ctx.restore();
}
