// @vitest-environment jsdom
import { gsap } from "gsap";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mountReelEffect } from "./effects.preview";

const mounted: { stage: HTMLDivElement; handle: NonNullable<ReturnType<typeof mountReelEffect>> }[] = [];

function mount() {
  const stage = document.createElement("div");
  document.body.appendChild(stage);
  const handle = mountReelEffect(stage, "midnight-ink");
  if (handle) mounted.push({ stage, handle });
  return { stage, handle };
}

afterEach(() => {
  for (const { stage, handle } of mounted.splice(0)) {
    handle.kill();
    stage.remove();
  }
  document.body.replaceChildren();
});

describe("mountReelEffect", () => {
  it("mounts midnight-blue grain and Physics2D particle tweens", () => {
    const { stage, handle } = mount();
    const particles = stage.querySelectorAll<HTMLElement>("[data-particle]");
    expect(particles).toHaveLength(40);
    expect(handle).not.toBeNull();
    expect(gsap.getTweensOf(particles).length).toBeGreaterThan(0);
    expect(gsap.getTweensOf(particles)[0].totalDuration()).toBeGreaterThan(0);
  });

  it("kills every particle tween on cleanup", () => {
    const { stage, handle } = mount();
    const particles = stage.querySelectorAll<HTMLElement>("[data-particle]");
    handle!.kill();
    expect(gsap.getTweensOf(particles)).toHaveLength(0);
  });

  it("renders static artwork without tweens for reduced motion", () => {
    const original = window.matchMedia;
    window.matchMedia = vi.fn(() => ({ matches: true })) as unknown as typeof matchMedia;
    try {
      const { stage, handle } = mount();
      expect(handle).toBeNull();
      expect(stage.querySelectorAll("[data-particle]")).toHaveLength(40);
      expect(
        gsap.getTweensOf(stage.querySelectorAll("[data-particle]")),
      ).toHaveLength(0);
      expect(
        stage.querySelector<HTMLElement>("[data-particle]")?.style.transform,
      ).toContain("translate(");
    } finally {
      window.matchMedia = original;
    }
  });

  it("ignores unknown effects", () => {
    const stage = document.createElement("div");
    expect(mountReelEffect(stage, "ghost")).toBeNull();
    expect(stage.childElementCount).toBe(0);
  });
});
