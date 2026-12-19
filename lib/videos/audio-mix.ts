export const MAX_NARRATED_SECONDS = 600;
const AUDIO_START_TIMEOUT_MS = 3000;
// Gains are clamped to [0, 1]; anything this close to silence is a mute. An
// exact === 0 check would ramp a denormal back to full volume.
const MUTED_VOLUME_EPSILON = 1e-6;

export type AudioMix = {
  destination: MediaStreamAudioDestinationNode;
  duration: number;
  /** Decoded narration samples — overlays (e.g. the waveform) derive peaks from it. */
  narrationBuffer: AudioBuffer | null;
  startNarration: () => void;
  startAvatar: () => void;
  restoreOriginalAudio: () => void;
  /** Ramp the footage gain to an absolute 0..1 (per-segment mute automation). */
  setOriginalGain: (value: number) => void;
  /** Ramp the avatar gain to an absolute 0..1 (per-clip avatar mute). */
  setAvatarGain: (value: number) => void;
  stop: () => void;
};

export async function resumeAudioContext(context: AudioContext): Promise<void> {
  if (context.state !== "suspended") return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      context.resume(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("The browser blocked audio for the media bake.")),
          AUDIO_START_TIMEOUT_MS,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export async function createAudioMix(
  context: AudioContext,
  options: {
    video?: HTMLVideoElement;
    avatar?: HTMLVideoElement;
    /** B-roll elements audible in the mix at unity gain while they play. */
    bRoll?: HTMLVideoElement[];
    narration?: Blob;
    originalVolume?: number;
  },
): Promise<AudioMix> {
  if (options.narration && options.avatar) {
    throw new Error("Choose either a voice-over or an avatar video for the bake.");
  }
  const destination = context.createMediaStreamDestination();
  const requestedVolume = options.originalVolume ?? 1;
  const originalVolume = Number.isFinite(requestedVolume)
    ? Math.max(0, Math.min(1, requestedVolume))
    : 1;
  const mutesOriginalAudio = originalVolume <= MUTED_VOLUME_EPSILON;
  const monitors: GainNode[] = [];
  let videoSource: MediaElementAudioSourceNode | undefined;
  let originalGain: GainNode | undefined;
  let avatarSource: MediaElementAudioSourceNode | undefined;
  let avatarGain: GainNode | undefined;
  let narrationSource: AudioBufferSourceNode | undefined;
  let narrationBuffer: AudioBuffer | undefined;
  let narrationStarted = false;
  let avatarStarted = false;

  function connectMedia(element: HTMLVideoElement, volume: number) {
    const source = context.createMediaElementSource(element);
    const gain = context.createGain();
    gain.gain.value = volume;
    source.connect(gain);
    gain.connect(destination);
    const monitor = context.createGain();
    monitor.gain.value = 0;
    source.connect(monitor);
    monitor.connect(context.destination);
    monitors.push(monitor);
    return { source, gain };
  }

  if (options.video) {
    const connected = connectMedia(options.video, originalVolume);
    videoSource = connected.source;
    originalGain = connected.gain;
  }
  if (options.avatar) {
    const connected = connectMedia(options.avatar, 1);
    avatarSource = connected.source;
    avatarGain = connected.gain;
  }
  const bRollSources: MediaElementAudioSourceNode[] = [];
  for (const element of options.bRoll ?? []) {
    bRollSources.push(connectMedia(element, 1).source);
  }

  await resumeAudioContext(context);

  if (options.narration) {
    try {
      narrationBuffer = await context.decodeAudioData(
        await options.narration.arrayBuffer(),
      );
    } catch {
      throw new Error("The generated voice-over could not be decoded.");
    }
    if (!Number.isFinite(narrationBuffer.duration) || narrationBuffer.duration <= 0) {
      throw new Error("The generated voice-over has no playable audio.");
    }
    narrationSource = context.createBufferSource();
    narrationSource.buffer = narrationBuffer;
    narrationSource.connect(destination);
  }

  const avatarDuration =
    options.avatar &&
    Number.isFinite(options.avatar.duration) &&
    options.avatar.duration > 0
      ? options.avatar.duration
      : 0;

  return {
    destination,
    duration: narrationBuffer?.duration ?? avatarDuration,
    narrationBuffer: narrationBuffer ?? null,
    startNarration: () => {
      if (narrationStarted) return;
      narrationSource?.start();
      narrationStarted = true;
    },
    startAvatar: () => {
      if (avatarStarted) return;
      if (!originalGain || !avatarDuration) return;
      // A muted track needs no duck-and-restore bookkeeping: it stays silent
      // for the whole bake, including after the avatar stops speaking.
      if (mutesOriginalAudio) return;
      avatarStarted = true;
      // (Re-)ducking is re-armed by restoreOriginalAudio, so an avatar that
      // speaks in several separated timeline clips ducks each window.
      // Duck now that the avatar is actually playing. The restore is driven
      // by the avatar's ended event, not by a duration-based deadline, so a
      // late or stalled start cannot move the speech outside the ducked
      // window.
      const now = context.currentTime;
      originalGain.gain.cancelScheduledValues(now);
      originalGain.gain.setValueAtTime(originalVolume, now);
    },
    restoreOriginalAudio: () => {
      if (!originalGain || !avatarStarted) return;
      // A later avatar clip window may duck again (see startAvatar).
      avatarStarted = false;
      const now = context.currentTime;
      originalGain.gain.cancelScheduledValues(now);
      originalGain.gain.setValueAtTime(originalVolume, now);
      // An explicit mute applies to the entire footage, not just the avatar's
      // speaking window. Other volumes keep the original duck-and-restore.
      originalGain.gain.linearRampToValueAtTime(
        mutesOriginalAudio ? 0 : 1,
        now + 0.2,
      );
    },
    setOriginalGain: (value: number) => {
      if (!originalGain) return;
      const now = context.currentTime;
      const target = Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
      originalGain.gain.cancelScheduledValues(now);
      originalGain.gain.setValueAtTime(originalGain.gain.value, now);
      originalGain.gain.linearRampToValueAtTime(target, now + 0.05);
    },
    setAvatarGain: (value: number) => {
      if (!avatarGain) return;
      const now = context.currentTime;
      const target = Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
      avatarGain.gain.cancelScheduledValues(now);
      avatarGain.gain.setValueAtTime(avatarGain.gain.value, now);
      avatarGain.gain.linearRampToValueAtTime(target, now + 0.05);
    },
    stop: () => {
      if (narrationStarted) narrationSource?.stop();
      narrationSource?.disconnect();
      videoSource?.disconnect();
      originalGain?.disconnect();
      avatarSource?.disconnect();
      avatarGain?.disconnect();
      for (const source of bRollSources) source.disconnect();
      for (const monitor of monitors) monitor.disconnect();
    },
  };
}
