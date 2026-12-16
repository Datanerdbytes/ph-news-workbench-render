/**
 * Keep the compose page's several narration/avatar players mutually
 * exclusive: starting one preview pauses every other media element
 * (audio narration players and hidden avatar <video> previews alike).
 */
export function pauseOtherAudio(current: HTMLMediaElement) {
  for (const media of document.querySelectorAll<HTMLMediaElement>("audio, video")) {
    if (media !== current) media.pause();
  }
}
