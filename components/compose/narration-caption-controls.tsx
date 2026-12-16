'use client';

import {
  CAPTION_FONT_SCALE_MAX,
  CAPTION_FONT_SCALE_MIN,
  DEFAULT_CAPTION_FONT_SCALE,
  NARRATION_CAPTION_STYLES,
  type NarrationCaptionStyleId,
} from '@/lib/narration-captions';

/** Shared subtitle-size slider used in Compose/Videos panels and VideoEditor. */
export function SubtitleSizeSlider({
  fontScale,
  onFontScaleChange,
  disabled = false,
  className = 'h-2 w-full cursor-pointer accent-[var(--brand)] disabled:opacity-60',
}: {
  fontScale: number;
  onFontScaleChange: (scale: number) => void;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <label className="block space-y-1.5 text-xs font-medium">
      <span className="flex items-center justify-between gap-2">
        <span>Subtitle size</span>
        <span className="font-normal tabular-nums text-muted-foreground">
          {Math.round(fontScale * 100)}%
        </span>
      </span>
      <input
        type="range"
        min={CAPTION_FONT_SCALE_MIN}
        max={CAPTION_FONT_SCALE_MAX}
        step={0.05}
        value={fontScale}
        onChange={(event) => onFontScaleChange(Number(event.target.value))}
        disabled={disabled}
        aria-label="Subtitle size"
        className={className}
      />
    </label>
  );
}

/** Shared Reels/Videos controls for timed, animated voice-over subtitles. */
export function NarrationCaptionControls({
  enabled,
  onEnabledChange,
  styleId,
  onStyleChange,
  fontScale = DEFAULT_CAPTION_FONT_SCALE,
  onFontScaleChange,
  mediaLabel,
  disabled = false,
}: {
  enabled: boolean;
  onEnabledChange: (enabled: boolean) => void;
  styleId: NarrationCaptionStyleId;
  onStyleChange: (styleId: NarrationCaptionStyleId) => void;
  fontScale?: number;
  onFontScaleChange?: (scale: number) => void;
  mediaLabel: string;
  disabled?: boolean;
}) {
  return (
    <>
      <label className="flex min-h-11 cursor-pointer items-center justify-between gap-3 rounded-md border border-border/70 px-3 text-xs font-medium">
        <span>
          Animated subtitles
          <span className="mt-0.5 block text-[11px] font-normal text-muted-foreground">
            Highlight each word in the preview and final {mediaLabel}.
          </span>
        </span>
        <input
          type="checkbox"
          role="switch"
          aria-checked={enabled}
          checked={enabled}
          onChange={(event) => onEnabledChange(event.target.checked)}
          disabled={disabled}
          className="size-4 accent-[var(--brand)]"
        />
      </label>
      {enabled ? (
        <>
          <label className="block space-y-1.5 text-xs font-medium">
            Subtitle animation
            <select
              value={styleId}
              onChange={(event) =>
                onStyleChange(event.target.value as NarrationCaptionStyleId)
              }
              disabled={disabled}
              className="h-11 w-full rounded-md border border-input bg-background px-3 text-sm shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
            >
              {NARRATION_CAPTION_STYLES.map((style) => (
                <option key={style.id} value={style.id}>
                  {style.label} — {style.description}
                </option>
              ))}
            </select>
          </label>
          {onFontScaleChange ? (
            <SubtitleSizeSlider
              fontScale={fontScale}
              onFontScaleChange={onFontScaleChange}
              disabled={disabled}
            />
          ) : null}
        </>
      ) : null}
    </>
  );
}
