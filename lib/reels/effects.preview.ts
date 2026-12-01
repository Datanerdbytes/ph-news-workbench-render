import { gsap } from "gsap";
import { Physics2DPlugin } from "gsap/Physics2DPlugin";
import { MIDNIGHT_INK_PARTICLES, midnightInkParticlePosition } from "./effects";

gsap.registerPlugin(Physics2DPlugin);

const PREVIEW_PARTICLES = 40;
const SCALE = 0.25;

export type ReelEffectPreviewHandle = {
  kill: () => void;
};

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

function div(parent: HTMLElement, css: string): HTMLDivElement {
  const element = document.createElement("div");
  element.style.cssText = css;
  parent.appendChild(element);
  return element;
}

function addGrain(stage: HTMLElement): void {
  const svg = encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128"><filter id="n"><feTurbulence type="fractalNoise" baseFrequency=".82" numOctaves="3" stitchTiles="stitch"/></filter><rect width="100%" height="100%" filter="url(#n)" opacity=".42"/></svg>',
  );
  div(
    stage,
    `position:absolute;inset:0;pointer-events:none;opacity:.3;mix-blend-mode:soft-light;background-image:url("data:image/svg+xml,${svg}");background-size:128px 128px;`,
  );
}

function particleCss(radius: number, alpha: number, shape: string): string {
  const size = Math.max(1.5, radius * 2 * SCALE);
  const borderRadius =
    shape === "dot"
      ? "50%"
      : shape === "fleck"
        ? "62% 38% 55% 45% / 42% 61% 39% 58%"
        : "999px";
  return `position:absolute;left:0;top:0;width:${shape === "wisp" ? size * 1.8 : size}px;height:${shape === "wisp" ? Math.max(1.2, size * 0.28) : size}px;background:#02040a;border-radius:${borderRadius};opacity:${alpha};will-change:transform;`;
}

export function mountReelEffect(
  stage: HTMLElement,
  effectId: string,
): ReelEffectPreviewHandle | null {
  if (effectId !== "midnight-ink") return null;

  stage.style.position = "relative";
  stage.style.overflow = "hidden";
  div(
    stage,
    "position:absolute;inset:0;background:radial-gradient(120% 90% at 22% 10%, #56677e 0%, #27344c 48%, #111a2c 100%);",
  );
  div(stage, "position:absolute;inset:0;background:rgba(7,22,64,.32);");
  addGrain(stage);

  const particles = MIDNIGHT_INK_PARTICLES.slice(0, PREVIEW_PARTICLES).map(
    (particle, index) => {
      const element = div(
        stage,
        particleCss(particle.radius, particle.alpha, particle.shape),
      );
      element.dataset.particle = "midnight-ink";
      const state = midnightInkParticlePosition(particle, index * 0.7);
      if (prefersReducedMotion()) {
        element.style.opacity = String(state.alpha);
        element.style.transform = `translate(${state.x * SCALE}px, ${state.y * SCALE}px) rotate(${state.rotation}rad)`;
      }
      return { element, particle };
    },
  );

  if (prefersReducedMotion()) return null;

  const timelines: gsap.core.Timeline[] = [];
  particles.forEach(({ element, particle }, index) => {
    const velocityX = particle.vx * SCALE * 3.2;
    const velocityY = particle.vy * SCALE * 3.2;
    const speed = Math.max(1, Math.hypot(velocityX, velocityY));
    const angle = Math.atan2(velocityY, velocityX) * (180 / Math.PI);
    const startX = particle.x * SCALE;
    const startY = particle.y * SCALE;
    const endX = startX + velocityX * particle.lifetime;
    const endY = startY + velocityY * particle.lifetime;
    gsap.set(element, {
      x: startX,
      y: startY,
      opacity: 0,
      rotation: particle.rotation,
    });
    const timeline = gsap.timeline({
      repeat: -1,
      delay: (index % 7) * 0.35,
      repeatDelay: 0.8 + (index % 5) * 0.5,
    });
    timeline
      .to(element, {
        opacity: particle.alpha,
        duration: 0.55,
        ease: "power1.out",
      })
      .to(
        element,
        {
          x: endX,
          y: endY,
          rotation: particle.rotation + particle.spin * particle.lifetime,
          duration: particle.lifetime,
          ease: "none",
          physics2D: {
            velocity: speed,
            angle,
            gravity: 0,
            acceleration: 0,
          },
        },
        "<",
      )
      .to(
        element,
        { opacity: 0, duration: 0.7, ease: "power1.in" },
        "-=0.7",
      );
    timelines.push(timeline);
  });

  return {
    kill: () => {
      for (const timeline of timelines) timeline.kill();
    },
  };
}
