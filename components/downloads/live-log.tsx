"use client";

import { useEffect, useRef } from "react";
import { Terminal } from "lucide-react";
import { cn } from "cn";

type Props = {
  logs: string[];
  live?: boolean;
  className?: string;
};

export function LiveLog({ logs, live = false, className }: Props) {
  const preRef = useRef<HTMLPreElement>(null);
  // Track whether the viewer is pinned to the bottom so user-initiated upward
  // scrolls aren't yanked back down on the next poll tick. Initialize pinned
  // so the first lines auto-scroll into view.
  const pinnedRef = useRef(true);

  // Keep the newest yt-dlp output visible, matching the reference downloader's
  // logEl.scrollTop = logEl.scrollHeight behavior on every append — but only
  // while the viewer is still at the bottom.
  useEffect(() => {
    const pre = preRef.current;
    if (pre && pinnedRef.current) {
      pre.scrollTop = pre.scrollHeight;
    }
  }, [logs]);

  function handleScroll() {
    const pre = preRef.current;
    if (!pre) return;
    const distanceFromBottom = pre.scrollHeight - pre.scrollTop - pre.clientHeight;
    pinnedRef.current = distanceFromBottom < 8;
  }

  return (
    <div
      className={cn(
        "flex flex-col rounded-lg border border-white/10 bg-black/15 p-3 font-mono text-[10px] leading-[1.55] text-white/75",
        className
      )}
    >
      <div className="mb-2 flex items-center justify-between gap-3">
        <div className="flex items-center gap-1.5 text-[9px] font-semibold uppercase tracking-[0.16em] text-white/60">
          <Terminal className="size-3" aria-hidden="true" />
          Live log
        </div>
        <span
          className={cn(
            "size-1.5 shrink-0 rounded-full",
            live ? "animate-pulse bg-success-bright" : "bg-white/30"
          )}
          aria-hidden="true"
        />
      </div>
      <pre
        ref={preRef}
        role="log"
        aria-live="polite"
        aria-label="Download log"
        onScroll={handleScroll}
        className="min-h-0 flex-1 overflow-y-auto whitespace-pre-wrap break-all"
      >
        {logs.length === 0 ? (
          <span className="text-white/35">Waiting for yt-dlp output…</span>
        ) : (
          logs.join("\n")
        )}
      </pre>
    </div>
  );
}
