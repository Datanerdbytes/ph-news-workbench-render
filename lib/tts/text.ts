import { stripMarkdown } from "@/lib/format";

export const MAX_TTS_CHARACTERS = 5000;

export function normalizeSpeechText(input: string): string {
  const withoutLinks = input
    .replace(/\[([^\]]+)\]\(https?:\/\/[^)]+\)/g, "$1")
    .replace(/https?:\/\/[^\s]+/g, "");
  return (
    stripMarkdown(withoutLinks)
      // Keep paragraph breaks: the news SSML turns them into broadcast pauses.
      .replace(/\s*\n\s*\n\s*/g, "\n\n")
      .replace(/[^\S\n]+/g, " ")
      .replace(/ ?\n ?/g, "\n")
      .trim()
  );
}

/**
 * Rough spoken duration for a normalized script, used to warn before a
 * generation request spends the daily allowance on narration that will
 * overshoot the footage. ~2.5 words per second at 1x speed.
 */
export function estimateSpeechSeconds(text: string, speed = 1): number {
  const words = text.split(/\s+/).filter(Boolean).length;
  if (!words) return 0;
  const effectiveSpeed = speed > 0 ? speed : 1;
  return Math.ceil(words / (2.5 * effectiveSpeed));
}
