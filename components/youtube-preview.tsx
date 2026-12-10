'use client';

import { Bookmark, Film, ThumbsDown, ThumbsUp } from 'lucide-react';
import { cn } from 'cn';
import type { YouTubeVideoFormat } from '@/lib/youtube-shorts';

/** A composer preview, not a claim of YouTube classification or distribution. */
export function YouTubePreview({
  videoUrl,
  title,
  channelName = 'Your channel',
  privacy,
  format = 'longform',
}: {
  videoUrl: string | null;
  title: string;
  channelName?: string;
  privacy: 'public' | 'unlisted' | 'private';
  format?: YouTubeVideoFormat;
}) {
  const isShort = format === 'short';
  return (
    <div className="overflow-hidden rounded-xl border border-border bg-card">
      <div
        className={cn(
          'relative border-b border-border bg-surface-2',
          isShort ? 'mx-auto aspect-[9/16] max-h-[480px] w-full max-w-[270px]' : 'aspect-video'
        )}
      >
        {videoUrl ? (
          <video
            src={videoUrl}
            controls
            preload="metadata"
            className="h-full w-full bg-black object-contain"
          />
        ) : (
          <div className="grid h-full place-items-center text-muted-foreground">
            <Film className="size-8" aria-hidden />
            <span className="sr-only">No video selected yet</span>
          </div>
        )}
        <span className="absolute left-2 top-2 rounded bg-black/75 px-1.5 py-0.5 font-mono text-[8px] font-bold uppercase tracking-wider text-white/85">
          {privacy === 'private' ? 'Private' : privacy === 'unlisted' ? 'Unlisted' : 'Public'}
        </span>
      </div>

      <div className="px-3 pb-3 pt-2">
        <p className="line-clamp-2 text-[12.5px] font-semibold leading-snug">
          {title.trim() || <span className="text-muted-foreground">Your title appears here…</span>}
        </p>
        <div className="mt-1.5 flex items-center gap-2">
          <span className="grid size-6 place-items-center rounded-full bg-youtube text-[9px] font-bold text-white" aria-hidden>Y</span>
          <span className="text-[10.5px] font-semibold">{channelName}</span>
          <span className="text-[10px] text-muted-foreground">· just now</span>
        </div>
        <div className="mt-2 flex items-center gap-3 text-muted-foreground" aria-hidden>
          <ThumbsUp className="size-3.5" /><ThumbsDown className="size-3.5" /><Bookmark className="ml-auto size-3.5" />
        </div>
        {isShort && (
          <p className="mt-2 border-t border-border pt-2 text-[10px] leading-relaxed text-muted-foreground">
            Short preview. YouTube decides Short classification after processing.
          </p>
        )}
      </div>
    </div>
  );
}
