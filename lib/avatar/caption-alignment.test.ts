import { describe, expect, it } from "vitest";
import {
  alignWordBoundariesToSilences,
  detectSilences,
  type SilenceInterval,
} from "./caption-alignment";

function toneWithGaps(
  sampleRate: number,
  totalSec: number,
  gaps: Array<[number, number]>,
): Float32Array {
  const samples = new Float32Array(Math.round(totalSec * sampleRate));
  for (let i = 0; i < samples.length; i += 1) {
    const t = i / sampleRate;
    const inGap = gaps.some(([start, end]) => t >= start && t < end);
    samples[i] = inGap ? 0 : 0.5 * Math.sin(2 * Math.PI * 220 * t);
  }
  return samples;
}

describe("detectSilences", () => {
  it("finds silent runs at or above the minimum duration", () => {
    const rate = 8000;
    const samples = toneWithGaps(rate, 4, [
      [1, 1.5],
      [2.5, 2.65], // too short: below the 0.25s minimum
    ]);
    const silences = detectSilences(samples, rate);
    expect(silences).toHaveLength(1);
    expect(silences[0].startSec).toBeCloseTo(1, 1);
    expect(silences[0].endSec).toBeCloseTo(1.5, 1);
  });
});

describe("alignWordBoundariesToSilences", () => {
  const azureSilences: SilenceInterval[] = [
    { startSec: 10, endSec: 11 },
    { startSec: 20, endSec: 21 },
    { startSec: 40, endSec: 41.5 },
    { startSec: 80, endSec: 81 },
  ];
  // Avatar clock: +0.2s intro, then 2% faster (scale 0.98).
  const warp = (t: number) => 0.2 + 0.98 * t;
  const avatarSilences: SilenceInterval[] = azureSilences.map((s) => ({
    startSec: warp(s.startSec),
    endSec: warp(s.endSec),
  }));

  it("warps word timings from the reference clock onto the avatar clock", () => {
    const boundaries = [
      { text: "early", offsetMs: 5000, durationMs: 400 },
      { text: "late", offsetMs: 100_000, durationMs: 500 },
    ];
    const aligned = alignWordBoundariesToSilences(
      boundaries,
      azureSilences,
      avatarSilences,
      120,
      warp(120),
    );
    // early: 0.2 + 0.98*5 = 5.1s; duration scales by 0.98
    expect(aligned[0].offsetMs).toBeCloseTo(5100, -1);
    expect(aligned[0].durationMs).toBeCloseTo(392, -1);
    // late word is past the last anchor: extrapolated by the final segment
    expect(Math.abs(aligned[1].offsetMs - 98_200)).toBeLessThan(600);
  });

  it("falls back to raw timings with too few landmarks", () => {
    const boundaries = [{ text: "word", offsetMs: 1234, durationMs: 200 }];
    const aligned = alignWordBoundariesToSilences(
      boundaries,
      azureSilences.slice(0, 1),
      avatarSilences.slice(0, 1),
      120,
      118,
    );
    expect(aligned).toEqual(boundaries);
  });

  it("keeps timings unchanged when both clocks already agree", () => {
    const boundaries = [{ text: "word", offsetMs: 30_000, durationMs: 300 }];
    const aligned = alignWordBoundariesToSilences(
      boundaries,
      azureSilences,
      azureSilences,
      120,
      120,
    );
    expect(aligned[0].offsetMs).toBeCloseTo(30_000, -1);
  });
});
