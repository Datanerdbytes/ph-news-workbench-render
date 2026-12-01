const DESIGN_W = 1080;
const DESIGN_H = 1920;
const PARTICLE_COUNT = 120;
const GRAIN_FPS = 12;
const GRAIN_ALPHA = 0.09;
const TINT_ALPHA = 0.32;
const VIGNETTE_ALPHA = 0.1;
const WRAP_PAD = 32;

type ParticleShape = "dot" | "fleck" | "wisp";

export type MidnightInkParticle = {
  id: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  alpha: number;
  phase: number;
  rotation: number;
  spin: number;
  cycleDuration: number;
  lifetime: number;
  cycleOffset: number;
  shape: ParticleShape;
};

export type ReelEffectDefinition = {
  id: string;
  name: string;
  description: string;
  draw: (context: CanvasRenderingContext2D, time: number) => void;
};

function hashSeed(value: string): number {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state += 0x6d2b79f5;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

export function wrapCoordinate(
  value: number,
  min: number,
  max: number,
): number {
  const span = max - min;
  return ((((value - min) % span) + span) % span) + min;
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function cycleRandom(id: number, cycle: number, salt: number): number {
  let value =
    Math.imul(id + 1, 374761393) ^
    Math.imul(cycle + 1, 668265263) ^
    Math.imul(salt + 1, 2246822519);
  value = Math.imul(value ^ (value >>> 13), 1274126177);
  return ((value ^ (value >>> 16)) >>> 0) / 4294967296;
}

export function midnightInkParticlePosition(
  particle: MidnightInkParticle,
  time: number,
): { x: number; y: number; alpha: number; rotation: number } {
  const cycleTime = time + particle.cycleOffset;
  const cycle = Math.floor(cycleTime / particle.cycleDuration);
  const local = cycleTime - cycle * particle.cycleDuration;
  const active = local < particle.lifetime;
  const spawnX = cycleRandom(particle.id, cycle, 1) * DESIGN_W;
  const spawnY = cycleRandom(particle.id, cycle, 2) * DESIGN_H;
  const fadeIn = clamp01(local / 0.55);
  const fadeOut = clamp01((particle.lifetime - local) / 0.75);
  return {
    x: wrapCoordinate(
      spawnX +
        particle.vx * local +
        Math.sin(local * 0.24 + particle.phase) * 6,
      -WRAP_PAD,
      DESIGN_W + WRAP_PAD,
    ),
    y: wrapCoordinate(
      spawnY +
        particle.vy * local +
        Math.cos(local * 0.19 + particle.phase) * 4,
      -WRAP_PAD,
      DESIGN_H + WRAP_PAD,
    ),
    alpha: active ? particle.alpha * Math.min(fadeIn, fadeOut) : 0,
    rotation: particle.rotation + particle.spin * local,
  };
}

export function createMidnightInkParticleField(): readonly MidnightInkParticle[] {
  const random = mulberry32(hashSeed("midnight-ink:v1"));
  const shapes: ParticleShape[] = ["dot", "dot", "fleck", "fleck", "wisp"];
  return Array.from({ length: PARTICLE_COUNT }, (_, id) => {
    const cycleDuration = 6 + random() * 8;
    return {
      id,
      x: random() * DESIGN_W,
      y: random() * DESIGN_H,
      vx: (random() - 0.5) * 36,
      vy: -8 - random() * 18,
      radius: 3 + random() * 24,
      alpha: 0.22 + random() * 0.42,
      phase: random() * Math.PI * 2,
      rotation: random() * Math.PI * 2,
      spin: (random() - 0.5) * 0.25,
      cycleDuration,
      lifetime: 1.5 + random() * 3.5,
      cycleOffset: random() * cycleDuration,
      shape: shapes[Math.floor(random() * shapes.length)],
    };
  });
}

export const MIDNIGHT_INK_PARTICLES = createMidnightInkParticleField();

let spriteCache: Partial<Record<ParticleShape, HTMLCanvasElement>> | null = null;
let grainTile: HTMLCanvasElement | null = null;
const grainPatterns = new WeakMap<CanvasRenderingContext2D, CanvasPattern>();

function spriteCanvas(): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = 64;
  canvas.height = 64;
  return canvas;
}

function drawSprite(
  context: CanvasRenderingContext2D,
  shape: ParticleShape,
): void {
  context.clearRect(0, 0, 64, 64);
  context.fillStyle = "#02040a";
  context.strokeStyle = "#02040a";
  if (shape === "dot") {
    context.beginPath();
    context.ellipse(32, 32, 18, 15, 0.3, 0, Math.PI * 2);
    context.fill();
    return;
  }
  if (shape === "fleck") {
    context.beginPath();
    context.moveTo(12, 39);
    context.bezierCurveTo(18, 15, 38, 10, 51, 20);
    context.bezierCurveTo(43, 23, 47, 35, 34, 38);
    context.bezierCurveTo(29, 47, 18, 51, 12, 39);
    context.fill();
    return;
  }
  context.lineCap = "round";
  context.lineWidth = 5;
  context.beginPath();
  context.moveTo(10, 44);
  context.bezierCurveTo(22, 18, 39, 51, 54, 19);
  context.stroke();
  context.globalAlpha = 0.55;
  context.lineWidth = 2;
  context.beginPath();
  context.moveTo(17, 50);
  context.bezierCurveTo(29, 31, 38, 48, 49, 34);
  context.stroke();
  context.globalAlpha = 1;
}

function getSprite(shape: ParticleShape): HTMLCanvasElement {
  if (!spriteCache) spriteCache = {};
  const cached = spriteCache[shape];
  if (cached) return cached;
  const canvas = spriteCanvas();
  const context = canvas.getContext("2d");
  if (context) drawSprite(context, shape);
  spriteCache[shape] = canvas;
  return canvas;
}

function getGrainTile(): HTMLCanvasElement {
  if (grainTile) return grainTile;
  const canvas = spriteCanvas();
  canvas.width = 128;
  canvas.height = 128;
  const context = canvas.getContext("2d");
  if (!context) return canvas;
  const image = context.createImageData(128, 128);
  const random = mulberry32(hashSeed("midnight-ink:grain:v1"));
  for (let index = 0; index < image.data.length; index += 4) {
    const value = Math.floor(random() * 256);
    image.data[index] = value;
    image.data[index + 1] = value;
    image.data[index + 2] = value;
    image.data[index + 3] = 255;
  }
  context.putImageData(image, 0, 0);
  grainTile = canvas;
  return canvas;
}

function getGrainPattern(context: CanvasRenderingContext2D): CanvasPattern | null {
  const cached = grainPatterns.get(context);
  if (cached) return cached;
  const pattern = context.createPattern(getGrainTile(), "repeat");
  if (pattern) grainPatterns.set(context, pattern);
  return pattern;
}

function drawMidnightInk(
  context: CanvasRenderingContext2D,
  time: number,
): void {
  context.save();
  context.fillStyle = `rgba(7, 22, 64, ${TINT_ALPHA})`;
  context.fillRect(0, 0, DESIGN_W, DESIGN_H);

  const vignette = context.createRadialGradient(
    DESIGN_W / 2,
    DESIGN_H * 0.44,
    DESIGN_H * 0.12,
    DESIGN_W / 2,
    DESIGN_H / 2,
    DESIGN_H * 0.72,
  );
  vignette.addColorStop(0, "rgba(0, 0, 0, 0)");
  vignette.addColorStop(1, `rgba(0, 0, 0, ${VIGNETTE_ALPHA})`);
  context.fillStyle = vignette;
  context.fillRect(0, 0, DESIGN_W, DESIGN_H);

  for (const particle of MIDNIGHT_INK_PARTICLES) {
    const position = midnightInkParticlePosition(particle, time);
    if (position.alpha <= 0.001) continue;
    const sprite = getSprite(particle.shape);
    context.save();
    context.translate(position.x, position.y);
    context.rotate(position.rotation);
    context.globalAlpha = position.alpha;
    context.drawImage(
      sprite,
      -particle.radius,
      -particle.radius,
      particle.radius * 2,
      particle.radius * 2,
    );
    context.restore();
  }

  const grainFrame = Math.floor(time * GRAIN_FPS);
  const offsetX = ((grainFrame * 37) % 128 + 128) % 128;
  const offsetY = ((grainFrame * 53) % 128 + 128) % 128;
  const pattern = getGrainPattern(context);
  if (pattern) {
    context.save();
    context.globalCompositeOperation = "soft-light";
    context.globalAlpha = GRAIN_ALPHA;
    context.translate(-offsetX, -offsetY);
    context.fillStyle = pattern;
    context.fillRect(offsetX, offsetY, DESIGN_W, DESIGN_H);
    context.restore();
  }
  context.restore();
}

export const REEL_EFFECTS: readonly ReelEffectDefinition[] = [
  {
    id: "midnight-ink",
    name: "Midnight Ink",
    description: "Midnight-blue tint, black ink particles, and subtle grain.",
    draw: drawMidnightInk,
  },
];

export function getReelEffect(
  effectId: string | null | undefined,
): ReelEffectDefinition | null {
  if (!effectId) return null;
  return REEL_EFFECTS.find((effect) => effect.id === effectId) ?? null;
}

export function drawReelEffect(
  context: CanvasRenderingContext2D,
  effectId: string | null | undefined,
  time: number,
): void {
  const effect = getReelEffect(effectId);
  if (!effect) return;
  effect.draw(context, Number.isFinite(time) ? Math.max(0, time) : 0);
}
