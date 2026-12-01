// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MIDNIGHT_INK_PARTICLES,
  REEL_EFFECTS,
  createMidnightInkParticleField,
  drawReelEffect,
  getReelEffect,
  midnightInkParticlePosition,
  wrapCoordinate,
} from "./effects";

function fakeContext() {
  return {
    save: vi.fn(),
    restore: vi.fn(),
    fillRect: vi.fn(),
    clearRect: vi.fn(),
    drawImage: vi.fn(),
    translate: vi.fn(),
    rotate: vi.fn(),
    beginPath: vi.fn(),
    ellipse: vi.fn(),
    moveTo: vi.fn(),
    bezierCurveTo: vi.fn(),
    stroke: vi.fn(),
    fill: vi.fn(),
    createRadialGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
    createPattern: vi.fn(() => ({})),
    createImageData: vi.fn((width: number, height: number) => ({
      data: new Uint8ClampedArray(width * height * 4),
    })),
    putImageData: vi.fn(),
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    lineCap: "butt",
    globalAlpha: 1,
    globalCompositeOperation: "source-over",
  };
}

let context: ReturnType<typeof fakeContext>;
let createElement: ReturnType<typeof vi.fn>;

beforeEach(() => {
  context = fakeContext();
  createElement = vi.fn(() => ({
    width: 0,
    height: 0,
    getContext: () => context,
  }));
  vi.stubGlobal("document", { createElement });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Midnight Ink effect", () => {
  it("registers one addressable ambient effect", () => {
    expect(REEL_EFFECTS).toHaveLength(1);
    expect(getReelEffect("midnight-ink")?.name).toBe("Midnight Ink");
    expect(getReelEffect("unknown")).toBeNull();
    expect(getReelEffect(null)).toBeNull();
  });

  it("creates a stable seeded particle field", () => {
    expect(MIDNIGHT_INK_PARTICLES).toHaveLength(120);
    expect(createMidnightInkParticleField()).toEqual(MIDNIGHT_INK_PARTICLES);
    expect(MIDNIGHT_INK_PARTICLES.every((particle) => particle.radius > 0)).toBe(
      true,
    );
  });

  it("fades particles in and out at new seeded positions across cycles", () => {
    const particle = MIDNIGHT_INK_PARTICLES[0];
    const states = Array.from({ length: 240 }, (_, index) =>
      midnightInkParticlePosition(particle, index * 0.25),
    );
    const visible = states.filter((state) => state.alpha > 0.001);
    expect(visible.length).toBeGreaterThan(0);
    expect(states.some((state) => state.alpha === 0)).toBe(true);
    const positions = new Set(
      visible.map((state) => `${state.x.toFixed(2)}:${state.y.toFixed(2)}`),
    );
    expect(positions.size).toBeGreaterThan(1);
  });

  it("wraps negative and large coordinates over padded bounds", () => {
    expect(wrapCoordinate(-40, -32, 32)).toBe(24);
    expect(wrapCoordinate(73, -32, 32)).toBe(9);
    const particle = MIDNIGHT_INK_PARTICLES[0];
    const negative = midnightInkParticlePosition(particle, -1000);
    const large = midnightInkParticlePosition(particle, 1000);
    for (const position of [negative, large]) {
      expect(position.x).toBeGreaterThanOrEqual(-32);
      expect(position.x).toBeLessThan(1112);
      expect(position.y).toBeGreaterThanOrEqual(-32);
      expect(position.y).toBeLessThan(1952);
    }
  });

  it("draws identical operations for the same time after out-of-order draws", () => {
    const random = vi.spyOn(Math, "random");
    drawReelEffect(
      context as unknown as CanvasRenderingContext2D,
      "midnight-ink",
      2,
    );
    const firstTranslations = context.translate.mock.calls.map((call) => [...call]);
    const firstImages = context.drawImage.mock.calls.map((call) => [...call]);
    context.translate.mockClear();
    context.drawImage.mockClear();

    drawReelEffect(
      context as unknown as CanvasRenderingContext2D,
      "midnight-ink",
      5,
    );
    context.translate.mockClear();
    context.drawImage.mockClear();
    drawReelEffect(
      context as unknown as CanvasRenderingContext2D,
      "midnight-ink",
      2,
    );

    expect(context.translate.mock.calls.map((call) => [...call])).toEqual(
      firstTranslations,
    );
    expect(context.drawImage.mock.calls.map((call) => [...call])).toEqual(
      firstImages,
    );
    expect(random).not.toHaveBeenCalled();
  });

  it("reuses sprite and grain canvases across frames", () => {
    for (let time = 0; time < 12 && !context.drawImage.mock.calls.length; time += 0.5) {
      drawReelEffect(
        context as unknown as CanvasRenderingContext2D,
        "midnight-ink",
        time,
      );
    }
    const created = createElement.mock.calls.length;
    drawReelEffect(
      context as unknown as CanvasRenderingContext2D,
      "midnight-ink",
      12,
    );
    expect(createElement).toHaveBeenCalledTimes(created);
  });

  it("restores canvas state after compositing", () => {
    drawReelEffect(
      context as unknown as CanvasRenderingContext2D,
      "midnight-ink",
      3,
    );
    expect(context.save).toHaveBeenCalled();
    expect(context.restore).toHaveBeenCalled();
    expect(context.save.mock.calls.length).toBe(context.restore.mock.calls.length);
  });
});
