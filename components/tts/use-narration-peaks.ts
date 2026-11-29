"use client";

import { useEffect, useState } from "react";
import {
  computeNarrationPeaks,
  WAVEFORM_BAR_COUNT,
} from "@/lib/videos/waveform";

export function useNarrationPeaks(blob: Blob | null): number[] | null {
  const [decoded, setDecoded] = useState<{
    blob: Blob;
    peaks: number[];
  } | null>(null);

  useEffect(() => {
    if (!blob) return;
    let cancelled = false;
    let context: AudioContext | undefined;
    const decode = async () => {
      try {
        context = new AudioContext();
        const buffer = await context.decodeAudioData(await blob.arrayBuffer());
        if (!cancelled) {
          setDecoded({
            blob,
            peaks: computeNarrationPeaks(buffer, WAVEFORM_BAR_COUNT),
          });
        }
      } catch {
        // Undecodable narration keeps the placeholder bars.
      } finally {
        await context?.close?.().catch(() => {});
      }
    };
    void decode();
    return () => {
      cancelled = true;
    };
  }, [blob]);

  return decoded && decoded.blob === blob ? decoded.peaks : null;
}
