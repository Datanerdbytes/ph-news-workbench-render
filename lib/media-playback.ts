/** Keep the compose page's several narration players mutually exclusive. */
export function pauseOtherAudio(current: HTMLAudioElement) {
  for (const audio of document.querySelectorAll<HTMLAudioElement>("audio")) {
    if (audio !== current) audio.pause();
  }
}
