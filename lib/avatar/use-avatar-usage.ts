"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { AvatarUsageSnapshot } from "./usage";

/**
 * Loads today's avatar allowance for the panel's "X of N left" line.
 *
 * `refreshKey` is any value that changes when the allowance may have changed
 * (the job id and status); a null snapshot just means the panel omits the
 * line, so a failed request never blocks generation.
 */
export function useAvatarUsage(refreshKey: string) {
  const [usage, setUsage] = useState<AvatarUsageSnapshot | null>(null);
  const controllerRef = useRef<AbortController | null>(null);

  const refresh = useCallback(async () => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    try {
      const response = await fetch("/api/avatar/usage", {
        cache: "no-store",
        signal: controller.signal,
      });
      const data = await response.json().catch(() => null);
      if (!response.ok || typeof data?.dailyJobs !== "number") return;
      if (!controller.signal.aborted) setUsage(data as AvatarUsageSnapshot);
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") return;
      // Informational only: leave the previous snapshot in place.
    }
  }, []);

  useEffect(() => {
    void refresh();
    return () => controllerRef.current?.abort();
  }, [refresh, refreshKey]);

  return { usage, refresh };
}

/** Formats the UTC reset instant in the viewer's local time. */
export function formatAllowanceReset(resetsAt: string): string {
  const date = new Date(resetsAt);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });
}
