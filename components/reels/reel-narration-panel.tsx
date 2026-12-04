"use client";

import { Button } from "@/components/ui/button";
import { VoiceOverPanel } from "@/components/compose/voice-over-panel";
import type { TtsNarrationController } from "@/components/tts/use-tts-narration";
import {
  NARRATION_CAPTION_STYLES,
  type NarrationCaptionStyleId,
} from "@/lib/narration-captions";
import { estimateSpeechSeconds, MAX_TTS_CHARACTERS } from "@/lib/tts/text";
import { providerSupportsWordBoundaries } from "@/lib/tts/providers";
import { cn } from "@/lib/utils";

export function ReelNarrationPanel({
  caption,
  narration,
  mediaKind = "video",
  footageDuration = 0,
  originalAudioMuted = false,
  subtitlesEnabled = true,
  onSubtitlesEnabledChange = () => {},
  captionStyleId = "bounce",
  onCaptionStyleIdChange = () => {},
  showWaveform = true,
  onShowWaveformChange = () => {},
  disabled,
}: {
  caption: string;
  narration: TtsNarrationController;
  mediaKind?: "video" | "photos";
  /** Known footage length; 0 (unknown) disables the over-run warning. */
  footageDuration?: number;
  originalAudioMuted?: boolean;
  subtitlesEnabled?: boolean;
  onSubtitlesEnabledChange?: (enabled: boolean) => void;
  captionStyleId?: NarrationCaptionStyleId;
  onCaptionStyleIdChange?: (styleId: NarrationCaptionStyleId) => void;
  showWaveform?: boolean;
  onShowWaveformChange?: (show: boolean) => void;
  disabled: boolean;
}) {
  const length = narration.normalizedText.length;

  return (
    <VoiceOverPanel
      enabled={narration.enabled}
      onEnabledChange={narration.setEnabled}
      provider={narration.provider}
      providerConfigured={narration.providerConfigured}
      providerLoading={narration.providerLoading}
      providerRefreshing={narration.providerRefreshing}
      providerLoadError={narration.settingsError}
      clonedVoiceIds={narration.clonedVoiceIds}
      elevenLabsVoiceIds={narration.elevenLabsVoiceIds}
      language={narration.language}
      voiceId={narration.voiceId}
      onVoiceChange={narration.setVoiceId}
      speed={narration.effectiveSpeed}
      onSpeedChange={narration.setSpeed}
      originalVolume={narration.originalVolume}
      onOriginalVolumeChange={narration.setOriginalVolume}
      showOriginalVolume={mediaKind === "video" && !originalAudioMuted}
      audio={narration.audio}
      generating={narration.generating}
      error={narration.error || narration.validationError}
      stale={narration.stale}
      hasMedia={narration.hasMedia}
      hasPhotos={mediaKind === "photos"}
      showWaveform={showWaveform}
      onShowWaveformChange={onShowWaveformChange}
      hasText={
        Boolean(narration.normalizedText) &&
        !narration.textTooLong &&
        narration.browserSupported
      }
      estimatedSpeechSeconds={estimateSpeechSeconds(
        narration.normalizedText,
        narration.effectiveSpeed,
      )}
      footageSeconds={footageDuration}
      disabled={disabled}
      onGenerate={() => void narration.generate()}
      onRemove={narration.remove}
      onCancel={narration.cancel}
      onDurationChange={narration.setDuration}
      description={
        mediaKind === "photos"
          ? "Narrate this photo slideshow and bake the voice-over into the final Reel."
          : "Narrate this reel and bake the voice-over into the final video."
      }
      missingMediaMessage={
        mediaKind === "photos"
          ? "Add at least one photo to attach the voice-over to a Reel."
          : "Choose a video to attach the voice-over to a reel."
      }
      unsupportedLanguageMessage="AssemblyAI supports English voice-over only. Switch the reel to English or choose Azure Speech in Settings for Filipino or Tagalog."
      staleMessage="The script, provider, or voice settings changed. Regenerate the voice-over before publishing."
      idleMessage="Generate a voice-over from the narration script."
    >
      <div className="space-y-3">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <label
            htmlFor="reel-narration-script"
            className="text-xs font-medium"
          >
            Narration script
          </label>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => narration.setText(caption)}
            disabled={disabled || !caption.trim()}
            className="min-h-11"
          >
            Use caption
          </Button>
        </div>
        <textarea
          id="reel-narration-script"
          value={narration.text}
          onChange={(event) => narration.setText(event.target.value)}
          disabled={disabled}
          rows={4}
          placeholder="Write the words that should be spoken in the reel…"
          className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
        />
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
          <span>Review hashtags and handles before generating.</span>
          <span
            className={cn(
              "tabular-nums",
              narration.textTooLong && "font-semibold text-destructive",
            )}
          >
            {length.toLocaleString()} / {MAX_TTS_CHARACTERS.toLocaleString()}
          </span>
        </div>
        <label className="block space-y-1.5 text-xs font-medium">
          Language
          <select
            value={narration.language}
            onChange={(event) =>
              narration.setLanguage(event.target.value as "en" | "tl")
            }
            disabled={disabled || narration.generating}
            className="h-11 w-full rounded-md border border-input bg-background px-3 text-sm shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
          >
            <option value="en">English</option>
            <option value="tl">Filipino / Tagalog</option>
          </select>
        </label>
        {providerSupportsWordBoundaries(narration.provider) ? (
          <>
            <label className="flex min-h-11 cursor-pointer items-center justify-between gap-3 rounded-md border border-border/70 px-3 text-xs font-medium">
              <span>
                Animated subtitles
                <span className="mt-0.5 block text-[11px] font-normal text-muted-foreground">
                  Highlight each word in the preview and final Reel.
                </span>
              </span>
              <input
                type="checkbox"
                role="switch"
                aria-checked={subtitlesEnabled}
                checked={subtitlesEnabled}
                onChange={(event) => onSubtitlesEnabledChange(event.target.checked)}
                disabled={disabled || narration.generating}
                className="size-4 accent-[var(--brand)]"
              />
            </label>
            {subtitlesEnabled ? (
              <label className="block space-y-1.5 text-xs font-medium">
                Subtitle animation
                <select
                  value={captionStyleId}
                  onChange={(event) =>
                    onCaptionStyleIdChange(
                      event.target.value as NarrationCaptionStyleId,
                    )
                  }
                  disabled={disabled || narration.generating}
                  className="h-11 w-full rounded-md border border-input bg-background px-3 text-sm shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
                >
                  {NARRATION_CAPTION_STYLES.map((style) => (
                    <option key={style.id} value={style.id}>
                      {style.label} — {style.description}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
          </>
        ) : null}
        <p className="text-[11px] leading-4 text-muted-foreground">
          Generation and regeneration use your workspace&apos;s daily voice-over
          allowance.
        </p>
      </div>
    </VoiceOverPanel>
  );
}
