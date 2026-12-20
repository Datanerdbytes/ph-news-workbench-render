/**
 * Aligns TTS word timings to the avatar video's own audio.
 *
 * Caption cues come from a fresh reference TTS synthesis, but the avatar
 * provider's take is not sample-identical: it may add a short intro and
 * speak ~2% faster overall (measured: 155.9s avatar vs 159.3s reference
 * for the same script), so raw timings drift seconds out of sync by the
 * end. Both audios are mostly clean studio speech, so their pause
 * patterns are reliable landmarks: detect silences in each, match them
 * with an iterative affine fit, then warp every word time through the
 * piecewise-linear map between matched anchors. Falls back to the raw
 * timings when there aren't enough landmarks to trust.
 */

export type SilenceInterval = { startSec: number; endSec: number };

export type WordTiming = {
  text: string;
  offsetMs: number;
  durationMs: number;
};

export type SilenceAnchor = {
  azureSec: number;
  avatarSec: number;
};

/**
 * Find silent runs in mono PCM (Float32, -1..1) using 10ms peak windows.
 * A window counts as silent when its peak stays below `threshold`.
 */
export function detectSilences(
  samples: Float32Array,
  sampleRate: number,
  options: { minDurationSec?: number; threshold?: number } = {},
): SilenceInterval[] {
  const minDurationSec = options.minDurationSec ?? 0.25;
  const threshold = options.threshold ?? 0.02;
  const hop = Math.max(1, Math.round(sampleRate * 0.01));
  const frames = Math.floor(samples.length / hop);
  if (frames === 0 || sampleRate <= 0) return [];

  const silences: SilenceInterval[] = [];
  let runStart = -1;
  const flush = (endFrame: number) => {
    if (runStart < 0) return;
    const startSec = (runStart * hop) / sampleRate;
    const endSec = (endFrame * hop) / sampleRate;
    if (endSec - startSec >= minDurationSec) {
      silences.push({ startSec, endSec });
    }
    runStart = -1;
  };
  for (let frame = 0; frame < frames; frame += 1) {
    let peak = 0;
    const base = frame * hop;
    for (let i = 0; i < hop; i += 1) {
      const value = Math.abs(samples[base + i] ?? 0);
      if (value > peak) peak = value;
    }
    if (peak < threshold) {
      if (runStart < 0) runStart = frame;
    } else {
      flush(frame);
    }
  }
  flush(frames);
  return silences;
}

function fitAffine(
  pairs: readonly { azureSec: number; avatarSec: number }[],
): { offset: number; scale: number } | null {
  if (pairs.length < 2) return null;
  const n = pairs.length;
  const meanAzure = pairs.reduce((sum, p) => sum + p.azureSec, 0) / n;
  const meanAvatar = pairs.reduce((sum, p) => sum + p.avatarSec, 0) / n;
  let covariance = 0;
  let variance = 0;
  for (const pair of pairs) {
    covariance += (pair.azureSec - meanAzure) * (pair.avatarSec - meanAvatar);
    variance += (pair.azureSec - meanAzure) ** 2;
  }
  if (variance <= 0) return null;
  const scale = covariance / variance;
  if (!(scale > 0.5 && scale < 2)) return null;
  return { offset: meanAvatar - scale * meanAzure, scale };
}

/**
 * Match silence-start landmarks between the reference (azure) and avatar
 * audios. Starts from the duration ratio + first-landmark offset, then
 * alternates greedy monotonic matching and least-squares refits at
 * shrinking tolerances. Returns start anchors (possibly empty).
 */
export function matchSilenceAnchors(
  azureSilences: readonly SilenceInterval[],
  avatarSilences: readonly SilenceInterval[],
  azureDurationSec: number,
  avatarDurationSec: number,
): SilenceAnchor[] {
  if (azureSilences.length < 2 || avatarSilences.length < 2) return [];
  const initialScale =
    azureDurationSec > 0 && avatarDurationSec > 0
      ? Math.min(1.25, Math.max(0.8, avatarDurationSec / azureDurationSec))
      : 1;
  let offset = avatarSilences[0].startSec - initialScale * azureSilences[0].startSec;
  let scale = initialScale;
  let matches: SilenceAnchor[] = [];
  for (const tolerance of [2.5, 1.2, 0.6]) {
    const candidate: SilenceAnchor[] = [];
    let searchFrom = 0;
    for (const azure of azureSilences) {
      const predicted = offset + scale * azure.startSec;
      let bestIndex = -1;
      let bestDistance = Number.POSITIVE_INFINITY;
      for (let k = searchFrom; k < avatarSilences.length; k += 1) {
        const distance = Math.abs(avatarSilences[k].startSec - predicted);
        if (distance < bestDistance) {
          bestDistance = distance;
          bestIndex = k;
        }
        if (avatarSilences[k].startSec > predicted + tolerance) break;
      }
      if (bestIndex >= 0 && bestDistance <= tolerance) {
        candidate.push({
          azureSec: azure.startSec,
          avatarSec: avatarSilences[bestIndex].startSec,
        });
        searchFrom = bestIndex + 1;
      }
    }
    if (candidate.length < 3) break;
    matches = candidate;
    const fit = fitAffine(matches);
    if (!fit) break;
    offset = fit.offset;
    scale = fit.scale;
  }
  return matches;
}

/**
 * Piecewise-linear azure-time → avatar-time map through matched silence
 * anchors (starts and ends), extrapolated at both ends by the global
 * affine fit. Monotonic by construction.
 */
export function buildTimeWarp(
  matches: readonly SilenceAnchor[],
  azureDurationSec: number,
  avatarDurationSec: number,
): ((azureSec: number) => number) | null {
  if (matches.length < 3) return null;
  const fit = fitAffine(matches);
  if (!fit) return null;

  // Start anchor: extrapolate the first segment back to t=0 with its own
  // slope, not the global fit's intercept — least squares over a faster
  // clock inflates the intercept when anchors only begin seconds in.
  const firstSlope =
    (matches[1].avatarSec - matches[0].avatarSec) /
    Math.max(0.001, matches[1].azureSec - matches[0].azureSec);
  const startOffset = Math.min(
    Math.max(matches[0].avatarSec - firstSlope * matches[0].azureSec, -1),
    avatarDurationSec,
  );
  const points: SilenceAnchor[] = [
    { azureSec: 0, avatarSec: startOffset },
    ...matches,
  ];
  if (azureDurationSec > 0 && avatarDurationSec > 0) {
    points.push({ azureSec: azureDurationSec, avatarSec: avatarDurationSec });
  }

  points.sort((a, b) => a.azureSec - b.azureSec);
  const monotonic: SilenceAnchor[] = [];
  for (const point of points) {
    const prev = monotonic[monotonic.length - 1];
    if (prev && (point.azureSec <= prev.azureSec || point.avatarSec <= prev.avatarSec)) {
      continue;
    }
    monotonic.push(point);
  }
  if (monotonic.length < 2) return null;

  return (azureSec: number) => {
    const t = Math.max(0, azureSec);
    const first = monotonic[0];
    const last = monotonic[monotonic.length - 1];
    if (t <= first.azureSec) return Math.max(0, first.avatarSec);
    if (t >= last.azureSec) return last.avatarSec;
    for (let i = 1; i < monotonic.length; i += 1) {
      const right = monotonic[i];
      if (t <= right.azureSec) {
        const left = monotonic[i - 1];
        const span = right.azureSec - left.azureSec;
        if (span <= 0) return right.avatarSec;
        const ratio = (t - left.azureSec) / span;
        return left.avatarSec + ratio * (right.avatarSec - left.avatarSec);
      }
    }
    return last.avatarSec;
  };
}

/**
 * Warp reference-TTS word timings onto the avatar audio clock. Returns
 * the input unchanged when alignment isn't trustworthy (<3 anchors).
 */
export function alignWordBoundariesToSilences(
  boundaries: readonly WordTiming[],
  azureSilences: readonly SilenceInterval[],
  avatarSilences: readonly SilenceInterval[],
  azureDurationSec: number,
  avatarDurationSec: number,
): WordTiming[] {
  const matches = matchSilenceAnchors(
    azureSilences,
    avatarSilences,
    azureDurationSec,
    avatarDurationSec,
  );
  const warp = buildTimeWarp(matches, azureDurationSec, avatarDurationSec);
  if (!warp) return boundaries.map((b) => ({ ...b }));
  return boundaries.map((boundary) => {
    const startSec = boundary.offsetMs / 1000;
    const endSec = startSec + boundary.durationMs / 1000;
    const mappedStart = warp(startSec);
    const mappedEnd = warp(endSec);
    return {
      ...boundary,
      offsetMs: Math.max(0, Math.round(mappedStart * 1000)),
      durationMs: Math.max(1, Math.round((mappedEnd - mappedStart) * 1000)),
    };
  });
}
