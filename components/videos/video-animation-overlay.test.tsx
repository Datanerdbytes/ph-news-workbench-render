// @vitest-environment jsdom
import { render } from '@testing-library/react';
import { createRef } from 'react';
import { describe, expect, it, vi } from 'vitest';
import {
  contentBox,
  frameKey,
  VideoAnimationOverlay,
} from './video-animation-overlay';

const { drawNarrationCaptionsMock } = vi.hoisted(() => ({
  drawNarrationCaptionsMock: vi.fn(),
}));
vi.mock('@/lib/narration-captions', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/narration-captions')>()),
  drawNarrationCaptions: drawNarrationCaptionsMock,
}));
vi.mock('@/lib/videos/presets', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/videos/presets')>();
  return {
    ...actual,
    planVideoEffects: () => [],
    plannedVideoFrames: () => [],
    videoEffectRenderer: () => null,
  };
});

const emptySlots = { start: null, middle: null, end: null };
const noLoops = { start: false, middle: false, end: false };

describe('contentBox', () => {
  it('letterboxes a 16:9 video inside a taller box', () => {
    const box = contentBox(1600, 900, 800, 800);
    expect(box.w).toBe(800);
    expect(box.h).toBe(450);
    expect(box.x).toBe(0);
    expect(box.y).toBe(175);
  });

  it('pillarboxes a vertical video inside a wide box', () => {
    const box = contentBox(1080, 1920, 800, 400);
    expect(box.h).toBe(400);
    expect(box.w).toBeCloseTo(225);
    expect(box.y).toBe(0);
    expect(box.x).toBeCloseTo(287.5);
  });
});

describe('frameKey', () => {
  const frame = {
    currentTime: 3.2,
    clientWidth: 320,
    clientHeight: 180,
    videoWidth: 640,
    videoHeight: 360,
    duration: 12,
    paused: true,
  };

  it('keeps the key stable for a paused frame with unchanged metadata', () => {
    expect(frameKey({ ...frame })).toBe(frameKey({ ...frame }));
  });

  it('repaints when metadata arrives after a paused attach', () => {
    const beforeMetadata = frameKey({
      ...frame,
      duration: Number.NaN,
      videoWidth: 0,
      videoHeight: 0,
    });
    const afterMetadata = frameKey({ ...frame });
    expect(afterMetadata).not.toBe(beforeMetadata);
    expect(
      frameKey({ ...frame, videoWidth: 1080, videoHeight: 1920 })
    ).not.toBe(afterMetadata);
  });

  it('repaints when the playhead moves or playback resumes', () => {
    const base = frameKey({ ...frame });
    expect(frameKey({ ...frame, currentTime: 3.3 })).not.toBe(base);
    expect(frameKey({ ...frame, paused: false })).not.toBe(base);
  });
});

describe('VideoAnimationOverlay', () => {
  it('renders nothing until an animation is attached', () => {
    const videoRef = createRef<HTMLVideoElement>();
    const { container } = render(
      <div>
        <video ref={videoRef} />
        <VideoAnimationOverlay
          videoRef={videoRef}
          slots={emptySlots}
          loops={noLoops}
          values={{}}
        />
      </div>
    );
    expect(container.querySelector('canvas')).toBeNull();
  });

  it('draws an overlay canvas once a preset is attached', () => {
    const videoRef = createRef<HTMLVideoElement>();
    const { container } = render(
      <div>
        <video ref={videoRef} />
        <VideoAnimationOverlay
          videoRef={videoRef}
          slots={{ ...emptySlots, start: 'cinema-title' }}
          loops={noLoops}
          values={{}}
        />
      </div>
    );
    const canvas = container.querySelector('canvas');
    expect(canvas).not.toBeNull();
    expect(canvas?.getAttribute('aria-hidden')).toBe('true');
    expect(canvas?.className).toContain('pointer-events-none');
  });

  it('renders captions without a slot animation using the narration clock', () => {
    const videoRef = createRef<HTMLVideoElement>();
    const audioRef = createRef<HTMLAudioElement>();
    const captionCues = [
      {
        words: [{ text: 'Hello', offsetMs: 0, durationMs: 500 }],
        startMs: 0,
        endMs: 500,
      },
    ];
    const frames: FrameRequestCallback[] = [];
    const raf = vi
      .spyOn(window, 'requestAnimationFrame')
      .mockImplementation((callback) => frames.push(callback));
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => ({
      save: vi.fn(),
      restore: vi.fn(),
      setTransform: vi.fn(),
      clearRect: vi.fn(),
    }) as unknown as CanvasRenderingContext2D);
    const { container } = render(
      <div>
        <video ref={videoRef} />
        <audio ref={audioRef} />
        <VideoAnimationOverlay
          videoRef={videoRef}
          audioRef={audioRef}
          captionCues={captionCues}
          captionStyleId="typewriter"
          slots={emptySlots}
          loops={noLoops}
          values={{}}
        />
      </div>
    );
    const video = videoRef.current!;
    Object.defineProperties(video, {
      clientWidth: { value: 320 },
      clientHeight: { value: 180 },
      videoWidth: { value: 1920 },
      videoHeight: { value: 1080 },
    });
    Object.defineProperty(audioRef.current!, 'currentTime', { value: 0.25 });
    // The ref is populated by the same render; flush the first scheduled tick.
    frames.shift()?.(16);
    expect(container.querySelector('canvas')).not.toBeNull();
    expect(drawNarrationCaptionsMock).toHaveBeenCalledWith(
      expect.anything(),
      captionCues,
      250,
      { width: 320, height: 180, fontSize: 11, styleId: 'typewriter' },
    );
    raf.mockRestore();
    vi.restoreAllMocks();
  });

  it('scales caption font size when captionFontScale is provided', () => {
    const raf = vi
      .spyOn(window, 'requestAnimationFrame')
      .mockImplementation(() => 1);
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});
    const ctx = {
      setTransform: vi.fn(),
      clearRect: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
    } as unknown as CanvasRenderingContext2D;
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx);
    const videoRef = createRef<HTMLVideoElement>();
    const audioRef = createRef<HTMLAudioElement>();
    const captionCues = [
      {
        words: [{ text: 'Hello', offsetMs: 0, durationMs: 500 }],
        startMs: 0,
        endMs: 500,
      },
    ];
    render(
      <div>
        <video ref={videoRef} />
        <audio ref={audioRef} />
        <VideoAnimationOverlay
          videoRef={videoRef}
          audioRef={audioRef}
          captionCues={captionCues}
          captionStyleId="wave"
          captionFontScale={2}
          slots={emptySlots}
          loops={noLoops}
          values={{}}
        />
      </div>,
    );
    const video = videoRef.current!;
    Object.defineProperties(video, {
      clientWidth: { value: 320 },
      clientHeight: { value: 180 },
      videoWidth: { value: 1920 },
      videoHeight: { value: 1080 },
    });
    Object.defineProperty(audioRef.current!, 'currentTime', { value: 0.25 });
    const tick = raf.mock.calls.at(-1)?.[0];
    drawNarrationCaptionsMock.mockClear();
    tick?.(16);
    expect(drawNarrationCaptionsMock).toHaveBeenCalledWith(
      expect.anything(),
      captionCues,
      250,
      {
        width: 320,
        height: 180,
        fontSize: Math.round(320 * 0.035 * 2),
        styleId: 'wave',
      },
    );
    raf.mockRestore();
    vi.restoreAllMocks();
  });
});
