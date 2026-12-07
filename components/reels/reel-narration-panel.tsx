"use client";

import { Button } from "@/components/ui/button";
import { VoiceOverPanel } from "@/components/compose/voice-over-panel";
import type { TtsNarrationController } from "@/components/tts/use-tts-narration";
import type { NarrationCaptionStyleId } from "@/lib/narration-captions";
import { NarrationCaptionControls } from "@/components/compose/narration-caption-controls";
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
  standalone = false,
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
  /** Use the same script, voice, generation, and preview UI for audio export. */
  standalone?: boolean;
  disabled: boolean;
}) {
  const length = narration.normalizedText.length;

  return (
    <VoiceOverPanel
      enabled={standalone || narration.enabled}
      onEnabledChange={narration.setEnabled}
      showToggle={!standalone}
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
      hasMedia={standalone || narration.hasMedia}
      hasPhotos={!standalone && mediaKind === "photos"}
      showWaveform={showWaveform}
      onShowWaveformChange={onShowWaveformChange}
      hasText={
        Boolean(narration.normalizedText) &&
        !narration.textTooLong &&
        narration.browserSupported
      }
      estimatedSpeechSeconds={
        standalone
          ? 0
          : estimateSpeechSeconds(
              narration.normalizedText,
              narration.effectiveSpeed,
            )
      }
      footageSeconds={standalone ? 0 : footageDuration}
      disabled={disabled}
      onGenerate={() => void narration.generate()}
      onRemove={narration.remove}
      onCancel={narration.cancel}
      onDurationChange={narration.setDuration}
      description={
        standalone
          ? "Turn your script into speech using your saved provider and voice."
          : mediaKind === "photos"
            ? "Narrate this photo slideshow and bake the voice-over into the final Reel."
            : "Narrate this reel and bake the voice-over into the final video."
      }
      missingMediaMessage={
        mediaKind === "photos"
          ? "Add at least one photo to attach the voice-over to a Reel."
          : "Choose a video to attach the voice-over to a reel."
      }
      unsupportedLanguageMessage={
        standalone
          ? "AssemblyAI supports English voice-over only. Switch to English or choose Azure Speech or ElevenLabs in Settings for Filipino or Tagalog."
          : "AssemblyAI supports English voice-over only. Switch the reel to English or choose Azure Speech in Settings for Filipino or Tagalog."
      }
      staleMessage={
        standalone
          ? "The script, provider, or voice settings changed. Regenerate to update the downloadable MP3."
          : "The script, provider, or voice settings changed. Regenerate the voice-over before publishing."
      }
      idleMessage={
        standalone
          ? "Generate a voice-over, preview it, and download the MP3."
          : "Generate a voice-over from the narration script."
      }
    >
      <div className="space-y-3">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <label
            htmlFor={standalone ? "voiceover-script" : "reel-narration-script"}
            className="text-xs font-medium"
          >
            {standalone ? "Voiceover script" : "Narration script"}
          </label>
          {!standalone ? (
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
          ) : null}
        </div>
        <textarea
          id={standalone ? "voiceover-script" : "reel-narration-script"}
          value={narration.text}
          onChange={(event) => narration.setText(event.target.value)}
          disabled={disabled}
          rows={4}
          placeholder={
            standalone
              ? "Write the words you want to turn into speech…"
              : "Write the words that should be spoken in the reel…"
          }
          className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
        />
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
          <span>
            {standalone
              ? "Links and Markdown formatting are removed before speech generation."
              : "Review hashtags and handles before generating."}
          </span>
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
        {!standalone && providerSupportsWordBoundaries(narration.provider) ? (
          <>
            <NarrationCaptionControls
              enabled={subtitlesEnabled}
              onEnabledChange={onSubtitlesEnabledChange}
              styleId={captionStyleId}
              onStyleChange={onCaptionStyleIdChange}
              mediaLabel="Reel"
              disabled={disabled || narration.generating}
            />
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
