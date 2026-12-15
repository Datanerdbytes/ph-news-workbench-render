export const COMPOSITION_WIDTH = 1920;
export const COMPOSITION_HEIGHT = 1080;
export const MIN_AVATAR_WIDTH = 0.12;
export const DEFAULT_ORIGINAL_AUDIO_VOLUME = 0.25;

export type AvatarPlacement = {
  x: number;
  y: number;
  width: number;
};

/** Center-anchored rectangle, normalized to the actual output frame. */
export type VideoPlacement = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export const DEFAULT_VIDEO_PLACEMENT: VideoPlacement = {
  x: 0.5,
  y: 0.5,
  width: 1,
  height: 1,
};

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function clampVideoPlacement(
  placement: Partial<VideoPlacement> | undefined,
): VideoPlacement {
  const invalid =
    (placement?.width !== undefined && (!(placement.width > 0) || !Number.isFinite(placement.width))) ||
    (placement?.height !== undefined && (!(placement.height > 0) || !Number.isFinite(placement.height)));
  const width = invalid ? 1 : clamp(finiteOr(placement?.width ?? 1, 1), 0.05, 16);
  const height = invalid ? 1 : clamp(finiteOr(placement?.height ?? 1, 1), 0.05, 16);
  return {
    width,
    height,
    // Video rectangles may extend beyond the frame (cover and freeform crop).
    x: clamp(finiteOr(placement?.x ?? 0.5, 0.5), 0, 1),
    y: clamp(finiteOr(placement?.y ?? 0.5, 0.5), 0, 1),
  };
}

export function videoPlacementLeft(placement: VideoPlacement): number {
  return placement.x - placement.width / 2;
}

export function videoPlacementTop(placement: VideoPlacement): number {
  return placement.y - placement.height / 2;
}

export function moveVideoPlacement(
  placement: VideoPlacement,
  deltaX: number,
  deltaY: number,
  bounded = false,
): VideoPlacement {
  if (bounded) {
    return clampVideoPlacement({
      ...placement,
      x: clamp(placement.x + finiteOr(deltaX, 0), placement.width / 2, 1 - placement.width / 2),
      y: clamp(placement.y + finiteOr(deltaY, 0), placement.height / 2, 1 - placement.height / 2),
    });
  }
  return clampVideoPlacement({
    ...placement,
    x: placement.x + finiteOr(deltaX, 0),
    y: placement.y + finiteOr(deltaY, 0),
  });
}

/** Resize from the south-east handle while keeping the selected aspect. */
export function resizeVideoPlacement(
  placement: VideoPlacement,
  deltaWidth: number,
  deltaHeight: number,
  sourceAspect: number,
  canvasWidth: number,
  canvasHeight: number,
): VideoPlacement {
  const aspect = Math.max(0.01, finiteOr(sourceAspect, 16 / 9));
  const widthPerHeight = (canvasWidth * placement.width) /
    Math.max(0.0001, canvasHeight * placement.height);
  const widthDelta = (finiteOr(deltaWidth, 0) + finiteOr(deltaHeight, 0) * widthPerHeight) / 2;
  const maxWidth = Math.min(
    1,
    (aspect * canvasHeight) / canvasWidth,
    2 * videoPlacementLeft(placement) + placement.width,
    (2 * videoPlacementTop(placement) + placement.height) * aspect * canvasHeight / canvasWidth,
  );
  const width = clamp(placement.width + widthDelta, Math.min(0.05, maxWidth), maxWidth);
  const height = (width * canvasWidth) / aspect / canvasHeight;
  return clampVideoPlacement({
    ...placement,
    x: videoPlacementLeft(placement) + width / 2,
    y: videoPlacementTop(placement) + height / 2,
    width,
    height,
  });
}

/** Fit/cover a source in a region of the output frame without distortion. */
export function fitVideoRect(
  sourceAspect: number,
  canvasWidth: number,
  canvasHeight: number,
  regionWidth = 1,
  regionHeight = 1,
  fit: "contain" | "cover" = "contain",
  centerX = 0.5,
  centerY = 0.5,
): VideoPlacement {
  const aspect = Math.max(0.01, finiteOr(sourceAspect, 16 / 9));
  const regionAspect = (regionWidth * canvasWidth) / Math.max(1, regionHeight * canvasHeight);
  const contained = aspect >= regionAspect;
  const width = fit === "cover"
    ? contained ? regionHeight * canvasHeight * aspect / canvasWidth : regionWidth
    : contained ? regionWidth : regionHeight * canvasHeight * aspect / canvasWidth;
  const height = fit === "cover"
    ? contained ? regionHeight : regionWidth * canvasWidth / aspect / canvasHeight
    : contained ? regionWidth * canvasWidth / aspect / canvasHeight : regionHeight;
  return { x: centerX, y: centerY, width, height };
}

export function avatarPlacementToRect(
  placement: AvatarPlacement,
  avatarAspect: number,
  canvasWidth = COMPOSITION_WIDTH,
  canvasHeight = COMPOSITION_HEIGHT,
): VideoPlacement {
  const safe = clampAvatarPlacement(placement, avatarAspect, canvasWidth, canvasHeight);
  const height = avatarPlacementHeight(safe, avatarAspect, canvasWidth, canvasHeight);
  return { x: safe.x + safe.width / 2, y: safe.y + height / 2, width: safe.width, height };
}

export function rectToAvatarPlacement(rect: VideoPlacement): AvatarPlacement {
  const safe = clampVideoPlacement(rect);
  return { x: videoPlacementLeft(safe), y: videoPlacementTop(safe), width: safe.width };
}

export function verticalStackPlacements(
  avatarAspect: number,
  bRollAspect: number,
  canvasWidth: number,
  canvasHeight: number,
): { avatar: AvatarPlacement; bRoll: VideoPlacement } {
  const avatarRect = fitVideoRect(avatarAspect, canvasWidth, canvasHeight, 1, 0.5, "contain", 0.5, 0.25);
  return {
    avatar: rectToAvatarPlacement(avatarRect),
    bRoll: fitVideoRect(bRollAspect, canvasWidth, canvasHeight, 1, 0.5, "contain", 0.5, 0.75),
  };
}

export type AvatarPlacementPreset =
  | "lower-right"
  | "lower-left"
  | "center"
  | "full-width";

export const DEFAULT_AVATAR_PLACEMENT: AvatarPlacement = {
  x: 0.63,
  y: 0.63,
  width: 0.34,
};

function finiteOr(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

export function avatarPlacementHeight(
  placement: AvatarPlacement,
  avatarAspect: number,
  canvasWidth: number = COMPOSITION_WIDTH,
  canvasHeight: number = COMPOSITION_HEIGHT,
): number {
  const aspect = finiteOr(avatarAspect, 16 / 9);
  if (aspect <= 0) return placement.width;
  return (placement.width * canvasWidth) / aspect / canvasHeight;
}

export function clampAvatarPlacement(
  placement: AvatarPlacement,
  avatarAspect: number,
  canvasWidth: number = COMPOSITION_WIDTH,
  canvasHeight: number = COMPOSITION_HEIGHT,
): AvatarPlacement {
  const aspect = Math.max(0.01, finiteOr(avatarAspect, 16 / 9));
  const maxWidth = Math.min(1, (aspect * canvasHeight) / canvasWidth);
  const width = Math.max(
    Math.min(MIN_AVATAR_WIDTH, maxWidth),
    Math.min(maxWidth, finiteOr(placement.width, DEFAULT_AVATAR_PLACEMENT.width)),
  );
  const height = avatarPlacementHeight(
    { ...placement, width },
    aspect,
    canvasWidth,
    canvasHeight,
  );
  return {
    x: Math.max(0, Math.min(1 - width, finiteOr(placement.x, 0))),
    y: Math.max(0, Math.min(1 - height, finiteOr(placement.y, 0))),
    width,
  };
}

export function moveAvatarPlacement(
  placement: AvatarPlacement,
  deltaX: number,
  deltaY: number,
  avatarAspect: number,
): AvatarPlacement {
  return clampAvatarPlacement(
    {
      ...placement,
      x: placement.x + finiteOr(deltaX, 0),
      y: placement.y + finiteOr(deltaY, 0),
    },
    avatarAspect,
  );
}

export function resizeAvatarPlacement(
  placement: AvatarPlacement,
  width: number,
  avatarAspect: number,
): AvatarPlacement {
  return clampAvatarPlacement({ ...placement, width }, avatarAspect);
}

export function avatarPlacementPixels(
  placement: AvatarPlacement,
  avatarAspect: number,
  canvasWidth = COMPOSITION_WIDTH,
  canvasHeight = COMPOSITION_HEIGHT,
): { x: number; y: number; width: number; height: number } {
  // Geometry derives from the canvas actually being drawn — source-aspect
  // portrait bakes must not assume the fixed 1920x1080 composition.
  const safe = clampAvatarPlacement(
    placement,
    avatarAspect,
    canvasWidth,
    canvasHeight,
  );
  const height = avatarPlacementHeight(
    safe,
    avatarAspect,
    canvasWidth,
    canvasHeight,
  );
  const even = (value: number) => Math.max(2, Math.round(value / 2) * 2);
  return {
    x: even(safe.x * canvasWidth),
    y: even(safe.y * canvasHeight),
    width: Math.min(even(canvasWidth), even(safe.width * canvasWidth)),
    height: Math.min(even(canvasHeight), even(height * canvasHeight)),
  };
}

export function avatarPlacementPreset(
  preset: AvatarPlacementPreset,
  avatarAspect: number,
): AvatarPlacement {
  if (preset === "full-width") {
    return clampAvatarPlacement({ x: 0, y: 0, width: 1 }, avatarAspect);
  }
  if (preset === "center") {
    const width = 0.34;
    const height = avatarPlacementHeight({ x: 0, y: 0, width }, avatarAspect);
    return clampAvatarPlacement(
      { x: (1 - width) / 2, y: (1 - height) / 2, width },
      avatarAspect,
    );
  }
  const width = 0.34;
  const height = avatarPlacementHeight({ x: 0, y: 0, width }, avatarAspect);
  return clampAvatarPlacement(
    {
      x: preset === "lower-right" ? 1 - width - 0.03 : 0.03,
      y: 1 - height - 0.03,
      width,
    },
    avatarAspect,
  );
}

export function clampOriginalAudioVolume(value: number): number {
  return Math.max(0, Math.min(1, finiteOr(value, DEFAULT_ORIGINAL_AUDIO_VOLUME)));
}
