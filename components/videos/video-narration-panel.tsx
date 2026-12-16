"use client";

import { Button } from "@/components/ui/button";
import { VoiceOverPanel } from "@/components/compose/voice-over-panel";
import { NarrationCaptionControls } from "@/components/compose/narration-caption-controls";
import {
  DEFAULT_CAPTION_FONT_SCALE,
  type NarrationCaptionStyleId,
} from "@/lib/narration-captions";
import { providerSupportsWordBoundaries } from "@/lib/tts/providers";
import type { TtsNarrationController } from "@/components/tts/use-tts-narration";
import {
  MAX_TTS_CHARACTERS,
  estimateSpeechSeconds,
  normalizeSpeechText,
} from "@/lib/tts/text";
import { cn } from "@/lib/utils";

/**
 * Narration script editor shared by the voice-over and talking-avatar modes
 * on the Videos page. The video's description doubles as a starting script.
 */
export function VideoNarrationScript({
  id,
  value,
  onChange,
  sourceText,
  disabled,
  generating = false,
}: {
  id: string;
  value: string;
  onChange: (text: string) => void;
  /** Text the "Use description" shortcut copies into the script. */
  sourceText: string;
  disabled: boolean;
  generating?: boolean;
}) {
  const length = normalizeSpeechText(value).length;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <label htmlFor={id} className="text-xs font-medium">
          Narration script
        </label>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => onChange(sourceText)}
          disabled={disabled || !sourceText.trim()}
          className="min-h-11"
        >
          Use description
        </Button>
      </div>
      <textarea
        id={id}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        disabled={disabled || generating}
        rows={4}
        placeholder="Write the words that should be spoken in the video…"
        className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
      />
      <div className="flex justify-end text-[11px] text-muted-foreground">
        <span
          className={cn(
            "tabular-nums",
            length > MAX_TTS_CHARACTERS && "font-semibold text-destructive",
          )}
        >
          {length.toLocaleString()} / {MAX_TTS_CHARACTERS.toLocaleString()}
        </span>
      </div>
    </div>
  );
}

/**
 * Voice-over mode for the Videos page: generate speech from the narration
 * script and bake it into the uploaded footage at publish time.
 */
export function VideoNarrationPanel({
  narration,
  footageDuration = 0,
  showWaveform = true,
  onShowWaveformChange = () => {},
  subtitlesEnabled = true,
  onSubtitlesEnabledChange = () => {},
  captionStyleId = 'bounce',
  onCaptionStyleIdChange = () => {},
  captionFontScale = DEFAULT_CAPTION_FONT_SCALE,
  onCaptionFontScaleChange,
  originalAudioMuted = false,
  disabled,
}: {
  narration: TtsNarrationController;
  /** Known footage length; 0 (unknown) disables the over-run warning. */
  footageDuration?: number;
  showWaveform?: boolean;
  onShowWaveformChange?: (show: boolean) => void;
  subtitlesEnabled?: boolean;
  onSubtitlesEnabledChange?: (enabled: boolean) => void;
  captionStyleId?: NarrationCaptionStyleId;
  onCaptionStyleIdChange?: (styleId: NarrationCaptionStyleId) => void;
  captionFontScale?: number;
  onCaptionFontScaleChange?: (scale: number) => void;
  originalAudioMuted?: boolean;
  disabled: boolean;
}) {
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
      showOriginalVolume={!originalAudioMuted}
      audio={narration.audio}
      generating={narration.generating}
      error={narration.error || narration.validationError}
      stale={narration.stale}
      hasMedia={narration.hasMedia}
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
      description="Narrate this video and bake the voice-over into the final video."
      missingMediaMessage="Choose a video to attach the voice-over to."
      unsupportedLanguageMessage="AssemblyAI supports English voice-over only. Choose Azure Speech in Settings for Filipino or Tagalog."
      staleMessage="The script, provider, or voice settings changed. Regenerate the voice-over before publishing."
      idleMessage="Generate a voice-over from the narration script."
    >
      {providerSupportsWordBoundaries(narration.provider) ? (
        <NarrationCaptionControls
          enabled={subtitlesEnabled}
          onEnabledChange={onSubtitlesEnabledChange}
          styleId={captionStyleId}
          onStyleChange={onCaptionStyleIdChange}
          fontScale={captionFontScale}
          onFontScaleChange={onCaptionFontScaleChange}
          mediaLabel="video"
          disabled={disabled || narration.generating}
        />
      ) : null}
    </VoiceOverPanel>
  );
}
