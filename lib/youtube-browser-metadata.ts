import {
  youtubeShortEligibilityError,
  type YouTubeVideoMetadata,
} from '@/lib/youtube-shorts';

/** Fast local feedback only; the publish route independently probes the file. */
export function readBrowserVideoMetadata(
  file: File,
  timeoutMs = 10_000
): Promise<YouTubeVideoMetadata> {
  return new Promise((resolve, reject) => {
    const video = document.createElement('video');
    const objectUrl = URL.createObjectURL(file);
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(objectUrl);
      if (error) reject(error);
      else resolve({
        durationSeconds: video.duration,
        width: video.videoWidth,
        height: video.videoHeight,
      });
    };
    const timer = setTimeout(
      () => finish(new Error('Reading the video timed out. Choose another MP4 or MOV file.')),
      timeoutMs
    );
    video.preload = 'metadata';
    video.muted = true;
    video.onloadedmetadata = () => finish();
    video.onerror = () => finish(new Error('We could not read this video. Choose a valid MP4 or MOV file.'));
    video.src = objectUrl;
  });
}

export function browserVideoError(
  format: 'longform' | 'short',
  metadata: YouTubeVideoMetadata
): string | null {
  return format === 'short' ? youtubeShortEligibilityError(metadata) : null;
}
