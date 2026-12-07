"use client";

import { AudioLines, Check, Download, FileAudio } from "lucide-react";
import { ReelNarrationPanel } from "@/components/reels/reel-narration-panel";
import { useTtsNarration } from "@/components/tts/use-tts-narration";
import { ttsProviderLabel } from "@/lib/tts/providers";

export function DownloadVoiceoverPanel() {
  const narration = useTtsNarration({
    hasMedia: false,
    initiallyEnabled: true,
    requiresMedia: false,
    requiresRecordingSupport: false,
    includeWordBoundaries: false,
  });

  return (
    <div className="grid items-stretch gap-4 xl:grid-cols-[minmax(0,1.42fr)_minmax(330px,0.78fr)]">
      <div className="panel overflow-hidden">
        <div className="border-b border-border bg-[linear-gradient(115deg,#fafbfc_0%,#fff_55%,#f6f7fb_100%)] px-5 py-5 sm:px-7 sm:py-6">
          <div className="flex items-start justify-between gap-4">
            <div>
              <span className="inline-flex items-center gap-1.5 rounded-full bg-brand-soft px-2.5 py-1 text-[9px] font-semibold uppercase tracking-[0.12em] text-brand">
                <AudioLines className="size-3" aria-hidden="true" />
                Text to speech
              </span>
              <h2 className="mt-3 text-[17px] font-bold tracking-[-0.02em]">
                Turn your script into a voiceover
              </h2>
              <p className="mt-1 max-w-lg text-[11px] leading-relaxed text-muted-foreground">
                Choose a voice, generate speech, listen to the preview, and save
                the audio as an MP3.
              </p>
            </div>
            <span className="hidden size-[76px] rotate-[-8deg] place-items-center rounded-[22px] border border-white bg-white/75 text-brand shadow-[0_12px_30px_-18px_rgba(27,30,39,.32)] sm:grid">
              <AudioLines className="size-8 stroke-[1.5]" aria-hidden="true" />
            </span>
          </div>
        </div>
        <div className="p-5 sm:p-7">
          <ReelNarrationPanel
            caption=""
            narration={narration}
            standalone
            disabled={false}
          />
        </div>
      </div>

      <aside className="relative isolate flex min-h-[420px] flex-col overflow-hidden rounded-xl bg-ink p-5 text-white shadow-[0_12px_34px_-22px_rgba(16,24,40,.5)] sm:p-6">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -right-24 -top-28 -z-10 size-[310px] rounded-full bg-[radial-gradient(circle,rgba(154,161,171,.25),transparent_68%)]"
        />
        <span className="inline-flex w-fit items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.06] px-2.5 py-1.5 text-[9px] font-semibold uppercase tracking-[0.13em] text-white/65">
          <FileAudio className="size-3" aria-hidden="true" />
          MP3 export
        </span>

        {narration.audio ? (
          <div className="flex flex-1 flex-col justify-center py-8">
            <span className="grid size-14 place-items-center rounded-2xl border border-success-bright/20 bg-success-bright/10 text-success-bright">
              <Check className="size-6" aria-hidden="true" />
            </span>
            <h2 className="mt-5 text-[18px] font-bold tracking-[-0.02em] text-white/95">
              Your voiceover is ready
            </h2>
            <p className="mt-2 text-[11px] leading-relaxed text-white/60">
              {ttsProviderLabel(narration.audio.provider)} · {narration.audio.voiceId}
              {narration.audio.duration > 0
                ? ` · ${narration.audio.duration.toFixed(1)} seconds`
                : ""}
            </p>
            <a
              href={narration.audio.url}
              download="voiceover.mp3"
              type="audio/mpeg"
              className="mt-6 inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-white px-4 text-[12px] font-semibold text-ink transition-colors hover:bg-white/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60 focus-visible:ring-offset-2 focus-visible:ring-offset-ink"
            >
              <Download className="size-4" aria-hidden="true" />
              Download MP3
            </a>
            <p className="mt-3 text-center text-[10px] leading-relaxed text-white/50">
              Saves the generated audio as voiceover.mp3. No video or media file
              is required.
            </p>
          </div>
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 px-5 text-center">
            <span className="grid size-14 place-items-center rounded-2xl border border-white/10 bg-white/[0.05] text-white/60">
              <FileAudio className="size-6" aria-hidden="true" />
            </span>
            <h2 className="text-[12px] font-semibold text-white/85">
              Your MP3 download will appear here
            </h2>
            <p className="max-w-xs text-[10.5px] leading-relaxed text-white/55">
              Write a script and generate a voiceover to preview and export it.
              Your saved text-to-speech settings are used automatically.
            </p>
          </div>
        )}
      </aside>
    </div>
  );
}
