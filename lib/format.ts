export function formatDomain(link: string): string {
  try {
    return new URL(link).hostname.replace(/^www\./, "");
  } catch {
    return "source";
  }
}

export function timeAgo(input: string | Date): string {
  const date = typeof input === "string" ? new Date(input) : input;
  const seconds = Math.floor((Date.now() - date.getTime()) / 1000);
  if (!Number.isFinite(seconds)) return "";
  if (seconds < 60) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  return date.toLocaleDateString("en-PH", { month: "short", day: "numeric" });
}

export function formatLongDate(input: string | Date = new Date()): string {
  const date = typeof input === "string" ? new Date(input) : input;
  return date.toLocaleDateString("en-PH", {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
  });
}

export function formatDateTime(input: string | Date): string {
  const date = typeof input === "string" ? new Date(input) : input;
  return date.toLocaleString("en-PH", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export function imageSrc(url: string): string {
  if (url.startsWith("http") || url.startsWith("data:")) return url;
  // Local-driver staged files are not dereferenceable by the browser; route
  // them through the authenticated storage-files endpoint instead.
  if (url.startsWith("local-staged://")) {
    const key = url.slice("local-staged://".length);
    return `/api/storage-files/${key
      .split("/")
      .map(encodeURIComponent)
      .join("/")}`;
  }
  return `data:image/png;base64,${url}`;
}

export function formatCost(value: number): string {
  return `$${value.toFixed(5)}`;
}

/** Compact follower-style counts: 82K, 892K, 1.3M. */
export function formatCompact(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0";
  if (value >= 1_000_000) {
    const millions = value / 1_000_000;
    return `${millions >= 10 ? Math.round(millions) : Math.round(millions * 10) / 10}M`;
  }
  if (value >= 1_000) {
    const thousands = value / 1_000;
    const rounded = thousands >= 10 ? Math.round(thousands) : Math.round(thousands * 10) / 10;
    // 999_999 would round to 1000K — promote to the millions scale instead.
    if (rounded >= 1_000) return `${Math.round(rounded / 1_000)}M`;
    return `${rounded}K`;
  }
  return String(Math.round(value));
}

export function wordCount(text: string): number {
  const trimmed = text.trim();
  return trimmed ? trimmed.split(/\s+/).length : 0;
}

// Filipino function words that essentially never appear in English news
// prose. Tagalog leans on them constantly, so a small share of tokens is a
// reliable signal. The drafts table doesn't record which language a draft
// was generated in, so the compose editor infers it from the text with this
// to keep Regenerate on the draft's language.
const TAGALOG_MARKERS = new Set([
  "ang",
  "ng",
  "mga",
  "sa",
  "na",
  "ay",
  "ko",
  "ako",
  "si",
  "ni",
  "niya",
  "hindi",
  "naman",
  "rin",
  "din",
  "daw",
  "po",
  "opo",
  "ba",
  "ito",
  "iyon",
  "kung",
  "para",
  "walang",
  "bago",
  "bagong",
  "isang",
  "pag",
  "kapag",
  "dahil",
  "upang",
  "namin",
  "ninyo",
  "tayo",
  "kayo",
  "sila",
]);

/** Infer whether a saved draft was written in Tagalog or English. */
export function detectDraftLanguage(text: string): "en" | "tl" {
  const tokens = text.toLowerCase().match(/[\w']+/g) ?? [];
  if (!tokens.length) return "en";
  const matches = tokens.filter((token) => TAGALOG_MARKERS.has(token)).length;
  return matches >= 3 && matches / tokens.length >= 0.05 ? "tl" : "en";
}

// Facebook posts are plain text: Markdown markers would show up literally.
export function stripMarkdown(input: string): string {
  let text = input.replace(/\r\n?/g, "\n");

  text = text.replace(/(```|~~~)[a-zA-Z0-9-]*\n?([\s\S]*?)\1/g, "$2");
  text = text.replace(/`([^`]+)`/g, "$1");
  text = text.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1");
  text = text.replace(
    /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
    (_match, label: string, url: string) =>
      label.trim() === url ? url : `${label} (${url})`
  );

  text = text.replace(/^#{1,6}\s+/gm, "");
  text = text.replace(/^>\s?/gm, "");
  text = text.replace(/^([-*_])\1{2,}\s*$/gm, "");
  text = text.replace(/^(\s*)[-*+]\s+/gm, "$1• ");

  text = text.replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g, "$2");
  text = text.replace(/~~(?=\S)([\s\S]*?\S)~~/g, "$1");
  text = text.replace(/(^|[^\w*])\*(?=\S)([^*\n]+?)\*(?![\w*])/g, "$1$2");
  text = text.replace(/(^|[^\w_])_(?=\S)([^_\n]+?)_(?![\w_])/g, "$1$2");
  text = text.replace(/\*\*/g, "");

  text = text.replace(/[ \t]+$/gm, "");
  text = text.replace(/\n{3,}/g, "\n\n");
  return text.trim();
}
