import { describe, expect, it } from 'vitest';
import { parseYouTubeVideoFormat, youtubeShortEligibilityError } from './youtube-shorts';
import { displayVideoDimensions } from './video-probe';

const portrait = { durationSeconds: 30, width: 1080, height: 1920 };

describe('YouTube Short intent validation', () => {
  it.each([1, 59, 60, 179, 180])('accepts a portrait video at %is', (durationSeconds) => {
    expect(youtubeShortEligibilityError({ ...portrait, durationSeconds })).toBeNull();
  });

  it('accepts square videos up to three minutes', () => {
    expect(youtubeShortEligibilityError({ durationSeconds: 180, width: 1080, height: 1080 })).toBeNull();
  });

  it('rejects landscape videos in Short mode with a long-form fallback', () => {
    expect(youtubeShortEligibilityError({ durationSeconds: 30, width: 1920, height: 1080 })).toMatch(/Long-form/);
  });

  it('rejects a video longer than three minutes', () => {
    expect(youtubeShortEligibilityError({ ...portrait, durationSeconds: 180.1 })).toMatch(/3 minutes/);
  });

  it.each([0, -1, Infinity, NaN])('fails closed for invalid duration %s', (durationSeconds) => {
    expect(youtubeShortEligibilityError({ ...portrait, durationSeconds })).toMatch(/could not read/);
  });

  it('uses display rather than encoded dimensions for rotated footage', () => {
    expect(displayVideoDimensions({ width: 1920, height: 1080, side_data_list: [{ rotation: -90 }] })).toEqual({ width: 1080, height: 1920 });
  });

  it('applies the sample aspect ratio before rotation', () => {
    expect(displayVideoDimensions({ width: 720, height: 1280, sample_aspect_ratio: '2:1', tags: { rotate: '90' } })).toEqual({ width: 1280, height: 1440 });
  });

  it('defaults omitted format to long-form but rejects unknown formats', () => {
    expect(parseYouTubeVideoFormat(undefined)).toBe('longform');
    expect(parseYouTubeVideoFormat('short')).toBe('short');
    expect(parseYouTubeVideoFormat(null)).toBeNull();
    expect(parseYouTubeVideoFormat('shorts')).toBeNull();
  });
});
