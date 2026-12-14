"use client";

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import {
  ArrowDown,
  ArrowDownToLine,
  ArrowRight,
  AudioLines,
  Check,
  ChevronDown,
  CircleX,
  Clapperboard,
  Clipboard,
  Clock3,
  Copy,
  Download,
  FileText,
  FolderOpen,
  HardDriveDownload,
  Languages,
  Link2,
  Loader2,
  LockKeyhole,
  Play,
  RefreshCw,
  ShieldCheck,
  Square,
  Terminal,
  Trash2,
  TriangleAlert,
  Video,
  WandSparkles,
} from "lucide-react";
import { toast } from "sonner";
import { AppFrame } from "@/components/app-frame";
import { DownloadVoiceoverPanel } from "@/components/downloads/voiceover-panel";
import { LiveLog } from "@/components/downloads/live-log";
import { Button } from "@/components/ui/button";
import { ConfirmIconButton } from "@/components/ui/confirm-button";
import { ErrorState } from "@/components/ui/error-state";
import { cn } from "cn";
import { parseYouTubeVideoUrl } from "@/lib/transcripts/youtube-url";

const SOURCE_TABS = [
  ["video", "Video downloads", Video],
  ["transcript", "YouTube Transcript", FileText],
  ["voiceover", "Voiceover", AudioLines],
] as const;

type SourceTab = (typeof SOURCE_TABS)[number][0];
type PlatformId = "youtube" | "facebook" | "instagram" | "x" | "reddit" | "tiktok";

type Platform = {
  id: PlatformId;
  name: string;
  domains: string[];
  mark: string;
  markClass: string;
};

type DownloadRecord = {
  id: string;
  kind: "video";
  platform: string;
  quality: string;
  status:
    | "queued"
    | "fetching"
    | "downloading"
    | "finalizing"
    | "done"
    | "failed"
    | "cancelled";
  progress: number | null;
  statusMessage: string;
  logs: string[];
  fileName: string | null;
  saveLocation: string | null;
  source?: "cloud" | "disk";
  error: string | null;
  createdAt: number;
};

type TranscriptSummary = {
  id: string;
  kind: "transcript";
  videoId: string;
  title: string | null;
  language: string | null;
  status: "fetching" | "done" | "failed";
  durationSeconds: number | null;
  segmentCount: number | null;
  errorCode: string | null;
  error: string | null;
  mayHaveChargedCredit: boolean;
  createdAt: number;
};

type VoiceoverSummary = {
  id: string;
  kind: "voiceover";
  title: string | null;
  provider: string | null;
  voiceId: string | null;
  language: string | null;
  durationSeconds: number | null;
  status: "uploading" | "done" | "failed";
  fileName: string | null;
  error: string | null;
  createdAt: number;
};

type HistoryRecord = DownloadRecord | TranscriptSummary | VoiceoverSummary;

type TranscriptSegment = {
  text: string;
  start: number;
  duration: number;
};

type TranscriptDetail = TranscriptSummary & {
  sourceUrl: string;
  lengthText: string | null;
  segments: TranscriptSegment[];
  plainText: string;
  providerCacheStatus: string | null;
};

const PLATFORMS: Platform[] = [
  {
    id: "youtube",
    name: "YouTube",
    domains: ["youtube.com", "youtu.be", "youtube-nocookie.com"],
    mark: "▶",
    markClass: "bg-[#fce9e7] text-[#c82720]",
  },
  {
    id: "facebook",
    name: "Facebook",
    domains: ["facebook.com", "fb.watch", "m.facebook.com"],
    mark: "f",
    markClass: "bg-[#eaf1fc] text-[#1877f2]",
  },
  {
    id: "instagram",
    name: "Instagram",
    domains: ["instagram.com", "instagr.am"],
    mark: "◎",
    markClass: "bg-[linear-gradient(135deg,#fff1ce,#fce0eb_55%,#e9e3ff)] text-[#b83280]",
  },
  {
    id: "x",
    name: "X",
    domains: ["x.com", "twitter.com", "t.co"],
    mark: "𝕏",
    markClass: "bg-[#edf0f2] text-[#171a1d]",
  },
  {
    id: "reddit",
    name: "Reddit",
    domains: ["reddit.com", "redd.it", "v.redd.it"],
    mark: "●",
    markClass: "bg-[#fff0e9] text-[#f04b19]",
  },
  {
    id: "tiktok",
    name: "TikTok",
    domains: ["tiktok.com", "vm.tiktok.com", "vt.tiktok.com"],
    mark: "♪",
    markClass: "bg-[#e9f8f8] text-[#171a1d]",
  },
];

function platformFromUrl(value: string): Platform | null {
  try {
    const url = new URL(value.trim());
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    const hostname = url.hostname.toLowerCase().replace(/^www\./, "");
    return (
      PLATFORMS.find((platform) =>
        platform.domains.some(
          (domain) => hostname === domain || hostname.endsWith(`.${domain}`)
        )
      ) ?? null
    );
  } catch {
    return null;
  }
}

function elapsedTime(createdAt: number) {
  const seconds = Math.max(0, Math.floor((Date.now() - createdAt) / 1000));
  if (seconds < 60) return `${seconds}s elapsed`;
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s elapsed`;
}

function timestamp(value: number) {
  const total = Math.max(0, Math.floor(value));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  return [hours, minutes, seconds]
    .map((part) => part.toString().padStart(2, "0"))
    .join(":");
}

function durationLabel(value: number | null) {
  if (value === null || !Number.isFinite(value)) return "Duration unknown";
  return `${timestamp(value)} duration`;
}

function transcriptTitle(record: Pick<TranscriptSummary, "title" | "videoId">) {
  return record.title || `YouTube transcript · ${record.videoId}`;
}

function voiceoverTitle(record: Pick<VoiceoverSummary, "title">) {
  return record.title || "Voiceover";
}

function transcriptSummary(detail: TranscriptDetail): TranscriptSummary {
  return {
    id: detail.id,
    kind: "transcript",
    videoId: detail.videoId,
    title: detail.title,
    language: detail.language,
    status: detail.status,
    durationSeconds: detail.durationSeconds,
    segmentCount: detail.segmentCount,
    errorCode: detail.errorCode,
    error: detail.error,
    mayHaveChargedCredit: detail.mayHaveChargedCredit,
    createdAt: detail.createdAt,
  };
}

function PlatformMark({ platform }: { platform: Platform }) {
  return (
    <span
      className={cn(
        "grid size-9 shrink-0 place-items-center rounded-xl text-lg font-bold",
        platform.markClass,
        platform.id === "youtube" && "text-[13px]"
      )}
      aria-hidden="true"
    >
      {platform.mark}
    </span>
  );
}

export default function DownloadsPage() {
  const [sourceTab, setSourceTab] = useState<SourceTab>("video");
  const [url, setUrl] = useState("");
  const [quality, setQuality] = useState("best");
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  // Remember the last active download so its log stays visible after the job
  // reaches a terminal state (done/failed/cancelled), when activeJobId is
  // cleared and polling stops. Updated via render-phase state adjustment
  // (the "derived state from props" pattern) — no effect, no ref-in-render.
  const [lastActiveJobId, setLastActiveJobId] = useState<string | null>(null);
  const [prevActiveJobId, setPrevActiveJobId] = useState<string | null>(null);
  if (activeJobId !== prevActiveJobId) {
    setPrevActiveJobId(activeJobId);
    if (activeJobId) setLastActiveJobId(activeJobId);
  }
  const [cancellingJobId, setCancellingJobId] = useState<string | null>(null);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [downloads, setDownloads] = useState<HistoryRecord[]>([]);
  const [loadError, setLoadError] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [previewErrorId, setPreviewErrorId] = useState<string | null>(null);
  const [transcriptUrl, setTranscriptUrl] = useState("");
  const [transcriptBusy, setTranscriptBusy] = useState(false);
  const [transcriptCopied, setTranscriptCopied] = useState(false);
  const [transcriptPasted, setTranscriptPasted] = useState(false);
  const [activeTranscriptId, setActiveTranscriptId] = useState<string | null>(null);
  const [transcriptDetail, setTranscriptDetail] = useState<TranscriptDetail | null>(null);
  const [transcriptPreviewError, setTranscriptPreviewError] = useState<string | null>(null);
  const [transcriptPreviewRetry, setTranscriptPreviewRetry] = useState(0);
  const [transcriptRequestError, setTranscriptRequestError] = useState<{
    message: string;
    mayHaveChargedCredit: boolean;
  } | null>(null);
  const [workspace, setWorkspace] = useState<{
    youtubeTranscriptsEnabled: boolean;
    transcriptApiKeyConfigured: boolean;
  } | null>(null);
  const urlInputRef = useRef<HTMLInputElement>(null);
  const transcriptUrlInputRef = useRef<HTMLInputElement>(null);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const detectedPlatform = useMemo(() => platformFromUrl(url), [url]);
  const detectedTranscript = useMemo(
    () => parseYouTubeVideoUrl(transcriptUrl),
    [transcriptUrl],
  );
  const selectedRecord = useMemo(
    () => downloads.find((record) => record.id === previewId) ?? null,
    [downloads, previewId],
  );
  const previewJob = useMemo(
    () =>
      selectedRecord?.kind === "video" &&
      selectedRecord.status === "done" &&
      selectedRecord.fileName
        ? selectedRecord
        : null,
    [selectedRecord],
  );
  const activeDownload = useMemo(
    () =>
      downloads.find(
        (record): record is DownloadRecord =>
          record.kind === "video" && record.id === activeJobId,
      ) ?? null,
    [downloads, activeJobId],
  );
  // The download whose log to show in the dark preview card: the currently
  // selected Recent-activity video (if it has logs), else the active or most
  // recently finished download. This keeps the log on screen after the job ends.
  const logDownload = useMemo(() => {
    const isVideoWithLogs = (r: DownloadRecord | null) =>
      r && r.kind === "video" && (r.logs?.length ?? 0) > 0;
    if (isVideoWithLogs(selectedRecord as DownloadRecord | null))
      return selectedRecord as DownloadRecord;
    const fallbackId = activeJobId ?? lastActiveJobId;
    if (!fallbackId) return null;
    return (
      downloads.find(
        (record): record is DownloadRecord =>
          record.kind === "video" && record.id === fallbackId,
      ) ?? null
    );
  }, [selectedRecord, downloads, activeJobId, lastActiveJobId]);
  const activeProgress =
    activeDownload?.status === "downloading" ? activeDownload.progress : null;
  const selectedTranscriptId =
    selectedRecord?.kind === "transcript" ? selectedRecord.id : null;
  const transcriptPreview =
    selectedRecord?.kind === "transcript" &&
    transcriptDetail?.id === selectedRecord.id
      ? transcriptDetail
      : null;
  const transcriptPreviewLoading = Boolean(
    selectedTranscriptId &&
      (!transcriptPreview || transcriptPreview.id !== selectedTranscriptId) &&
      !transcriptPreviewError,
  );

  function upsertHistory(record: HistoryRecord) {
    setDownloads((current) =>
      [record, ...current.filter((item) => item.id !== record.id)]
        .sort((a, b) => b.createdAt - a.createdAt)
        .slice(0, 20),
    );
  }

  function selectHistory(id: string | null) {
    setTranscriptPreviewError(null);
    // A failed preview belongs to the selection attempt, not the record:
    // re-selecting must retry the video, not pin "Preview unavailable".
    setPreviewErrorId(null);
    setPreviewId(id);
  }

  useEffect(() => {
    let active = true;
    fetch("/api/downloads", { cache: "no-store" })
      .then(async (response) => {
        const data = await response.json().catch(() => null);
        if (!response.ok) {
          throw new Error(data?.error ?? "Could not load recent downloads.");
        }
        if (active) {
          const jobs = (data.jobs ?? []) as HistoryRecord[];
          setDownloads(jobs);
          setLoadError(false);
          const running = jobs.find(
            (job) =>
              job.kind === "video" &&
              (job.status === "queued" ||
                job.status === "fetching" ||
                job.status === "downloading" ||
                job.status === "finalizing")
          );
          if (running) setActiveJobId(running.id);
          const runningTranscript = jobs.find(
            (job) => job.kind === "transcript" && job.status === "fetching"
          );
          if (runningTranscript) setActiveTranscriptId(runningTranscript.id);
          const latestDone = jobs.find(
            (job) =>
              job.kind !== "voiceover" &&
              job.status === "done" &&
              (job.kind === "video" ? Boolean(job.fileName) : true)
          );
          if (latestDone) selectHistory(latestDone.id);
        }
      })
      .catch((error) => {
        if (active) {
          setLoadError(true);
          toast.error("Could not load recent downloads", {
            description: error instanceof Error ? error.message : undefined,
          });
        }
      });
    return () => {
      active = false;
    };
  }, [reloadKey]);

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/workspace", { signal: controller.signal, cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) return null;
        return (await response.json().catch(() => null)) as {
          youtubeTranscriptsEnabled?: boolean;
          transcriptApiKeyConfigured?: boolean;
        } | null;
      })
      .then((data) => {
        if (data) {
          setWorkspace({
            youtubeTranscriptsEnabled: Boolean(data.youtubeTranscriptsEnabled),
            transcriptApiKeyConfigured: Boolean(data.transcriptApiKeyConfigured),
          });
        }
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!activeJobId) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let notified = false;
    let failures = 0;
    // A still-running job must survive blips: retry with backoff instead of
    // ending polling on the first transient error. A gone job is terminal.
    const POLL_MS = 2000;
    const GIVE_UP_AFTER = 4;

    async function poll() {
      try {
        const response = await fetch(`/api/downloads/${activeJobId}`, {
          cache: "no-store",
        });
        const data = await response.json().catch(() => null);
        if (!response.ok) {
          if (response.status === 404) {
            if (!cancelled) {
              toast.error("This download is no longer available.", {
                description: data?.error ?? undefined,
              });
              setActiveJobId(null);
            }
            return;
          }
          throw new Error(data?.error ?? "Could not check the download status.");
        }
        if (cancelled) return;

        const job = data.job as DownloadRecord;
        failures = 0;
        setDownloads((current) => [
          job,
          ...current.filter((item) => item.id !== job.id),
        ].sort((a, b) => b.createdAt - a.createdAt).slice(0, 20));
        if (job.status === "done") {
          if (!notified) {
            toast.success("Video ready in your cloud library", {
              description: job.fileName ?? undefined,
            });
            notified = true;
          }
          selectHistory(job.id);
          setActiveJobId(null);
          return;
        }
        if (job.status === "failed") {
          toast.error("Video download failed", {
            description: job.error ?? "yt-dlp could not download this video.",
          });
          setActiveJobId(null);
          return;
        }
        if (job.status === "cancelled") {
          setActiveJobId(null);
          return;
        }
        timer = setTimeout(poll, POLL_MS);
      } catch (error) {
        if (cancelled) return;
        failures += 1;
        if (failures < GIVE_UP_AFTER) {
          timer = setTimeout(
            poll,
            Math.min(POLL_MS * 2 ** (failures - 1), 16000)
          );
          return;
        }
        toast.error("Could not check download progress", {
          description: error instanceof Error ? error.message : undefined,
        });
        setActiveJobId(null);
      }
    }

    void poll();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [activeJobId]);

  useEffect(() => {
    if (!selectedTranscriptId) return;
    const controller = new AbortController();
    fetch(`/api/youtube-transcripts/${selectedTranscriptId}`, {
      signal: controller.signal,
      cache: "no-store",
    })
      .then(async (response) => {
        const data = await response.json().catch(() => null);
        if (!response.ok) {
          throw new Error(data?.error ?? "Could not load this transcript.");
        }
        return data.transcript as TranscriptDetail;
      })
      .then((detail) => {
        setTranscriptDetail(detail);
        upsertHistory(transcriptSummary(detail));
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        setTranscriptPreviewError(
          error instanceof Error ? error.message : "Could not load this transcript.",
        );
      });
    return () => controller.abort();
  }, [selectedTranscriptId, transcriptPreviewRetry]);

  useEffect(() => {
    if (!activeTranscriptId) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let failures = 0;
    const POLL_MS = 2000;
    const GIVE_UP_AFTER = 4;

    async function poll() {
      try {
        const response = await fetch(`/api/youtube-transcripts/${activeTranscriptId}`, {
          cache: "no-store",
        });
        const data = await response.json().catch(() => null);
        if (!response.ok) {
          if (response.status === 404) {
            if (!cancelled) {
              toast.error("This transcript is no longer available.", {
                description: data?.error ?? undefined,
              });
              setActiveTranscriptId(null);
            }
            return;
          }
          throw new Error(data?.error ?? "Could not check the transcript status.");
        }
        if (cancelled) return;
        const detail = data.transcript as TranscriptDetail;
        failures = 0;
        upsertHistory(transcriptSummary(detail));
        if (detail.status === "done") {
          setTranscriptDetail((current) =>
            current && current.id !== detail.id ? current : detail,
          );
          toast.success("Transcript ready", {
            description: detail.title ?? detail.videoId,
          });
          setActiveTranscriptId(null);
          return;
        }
        if (detail.status === "failed") {
          setTranscriptDetail((current) =>
            current && current.id !== detail.id ? current : detail,
          );
          toast.error("Transcript extraction failed", {
            description: detail.error ?? "The provider could not extract this transcript.",
          });
          setActiveTranscriptId(null);
          return;
        }
        timer = setTimeout(poll, POLL_MS);
      } catch (error) {
        if (cancelled) return;
        failures += 1;
        if (failures < GIVE_UP_AFTER) {
          timer = setTimeout(
            poll,
            Math.min(POLL_MS * 2 ** (failures - 1), 16000),
          );
          return;
        }
        toast.error("Could not check transcript progress", {
          description: error instanceof Error ? error.message : undefined,
        });
        setActiveTranscriptId(null);
      }
    }

    void poll();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [activeTranscriptId]);

  async function pasteLink(target: "video" | "transcript" = "video") {
    const input =
      target === "video" ? urlInputRef.current : transcriptUrlInputRef.current;
    input?.focus();
    try {
      if (!navigator.clipboard?.readText) {
        throw new Error("Clipboard reading is not available in this browser.");
      }
      const value = await navigator.clipboard.readText();
      if (!value) {
        toast.info("Your clipboard is empty.");
        return;
      }
      if (target === "video") {
        setUrl(value.trim());
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1600);
      } else {
        setTranscriptUrl(value.trim());
        setTranscriptPasted(true);
        window.setTimeout(() => setTranscriptPasted(false), 1600);
      }
    } catch {
      toast.info("Paste from your keyboard", {
        description: "The link field is focused. Press ⌘V on Mac or Ctrl+V on Windows.",
      });
    }
  }

  async function requestDownload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!url.trim()) {
      toast.error("Add a video link to continue.");
      return;
    }
    if (!detectedPlatform) {
      toast.error("That link doesn’t look like a supported video URL.", {
        description: "Try a YouTube, Facebook, Instagram, X, Reddit, or TikTok link.",
      });
      return;
    }
    setBusy(true);
    try {
      const response = await fetch("/api/downloads", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: url.trim(), quality }),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(data?.error ?? "Could not start the video download.");
      }
      const job = data.job as DownloadRecord;
      setDownloads((current) => [
        job,
        ...current.filter((item) => item.id !== job.id),
      ].slice(0, 20));
      setActiveJobId(job.id);
      toast.info(`${job.platform} download queued`, {
        description:
          "The local downloader picks it up, then syncs the video to your cloud library.",
      });
    } catch (error) {
      toast.error("Could not start the download", {
        description: error instanceof Error ? error.message : undefined,
      });
    } finally {
      setBusy(false);
    }
  }

  async function cancelActiveDownload() {
    if (!activeJobId || cancellingJobId) return;
    const id = activeJobId;
    setCancellingJobId(id);
    setCancelError(null);
    try {
      const response = await fetch(`/api/downloads/${id}/cancel`, { method: "POST" });
      const data = await response.json().catch(() => null);
      // A finish that raced the click still has a valid result to show.
      if (response.status === 409 && data?.job) {
        upsertHistory(data.job as DownloadRecord);
        if (data.job.status === "done") {
          selectHistory(id);
          toast.success("Video ready in your cloud library");
        }
        setActiveJobId(null);
        return;
      }
      if (!response.ok) {
        throw new Error(data?.error ?? "Could not stop the download.");
      }
      upsertHistory(data.job as DownloadRecord);
      setActiveJobId(null);
      toast.success("Download cancelled");
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not stop the download.";
      setCancelError(message);
      toast.error("Could not stop the download", { description: message });
    } finally {
      setCancellingJobId(null);
    }
  }

  async function requestTranscript(input = transcriptUrl) {    const video = parseYouTubeVideoUrl(input);
    if (!video) {
      toast.error("Enter a valid YouTube video URL.");
      transcriptUrlInputRef.current?.focus();
      return;
    }
    setSourceTab("transcript");
    setTranscriptUrl(input.trim());
    setTranscriptBusy(true);
    setTranscriptRequestError(null);
    try {
      const response = await fetch("/api/youtube-transcripts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: video.canonicalUrl }),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) {
        throw Object.assign(
          new Error(data?.error ?? "Could not extract this transcript."),
          { mayHaveChargedCredit: Boolean(data?.mayHaveChargedCredit) },
        );
      }
      if (data?.transcript) {
        const detail = data.transcript as TranscriptDetail;
        upsertHistory(transcriptSummary(detail));
        setTranscriptDetail(detail);
        selectHistory(detail.id);
        setActiveTranscriptId(null);
        toast.success(data.cached ? "Cached transcript ready" : "Transcript ready", {
          description: detail.title ?? detail.videoId,
        });
      } else if (typeof data?.id === "string") {
        const summary: TranscriptSummary = {
          id: data.id,
          kind: "transcript",
          videoId: video.videoId,
          title: null,
          language: null,
          status: "fetching",
          durationSeconds: null,
          segmentCount: null,
          errorCode: null,
          error: null,
          mayHaveChargedCredit: false,
          createdAt: Date.now(),
        };
        upsertHistory(summary);
        setTranscriptDetail(null);
        selectHistory(summary.id);
        setActiveTranscriptId(summary.id);
        toast.info("Transcript extraction already in progress", {
          description: "We’ll show the timestamped result here when it is ready.",
        });
      } else {
        throw new Error("The transcript service returned an unexpected response.");
      }
    } catch (error) {
      const mayHaveChargedCredit =
        typeof error === "object" &&
        error !== null &&
        "mayHaveChargedCredit" in error &&
        Boolean(error.mayHaveChargedCredit);
      const message =
        error instanceof Error ? error.message : "Could not extract this transcript.";
      setTranscriptRequestError({ message, mayHaveChargedCredit });
      toast.error("Could not get the transcript", { description: message });
      setReloadKey((key) => key + 1);
    } finally {
      setTranscriptBusy(false);
    }
  }

  async function copyTranscript() {
    if (!transcriptPreview?.plainText) return;
    try {
      await navigator.clipboard.writeText(transcriptPreview.plainText);
      setTranscriptCopied(true);
      toast.success("Transcript copied");
      window.setTimeout(() => setTranscriptCopied(false), 1600);
    } catch {
      toast.info("Copy from your keyboard", {
        description: "Select the transcript text and press ⌘C or Ctrl+C.",
      });
    }
  }

  async function removeDownload(id: string) {
    const record = downloads.find((item) => item.id === id);
    if (!record) return;
    try {
      const endpoint =
        record.kind === "video"
          ? `/api/downloads/${id}`
          : record.kind === "voiceover"
            ? `/api/voiceovers/${id}`
            : `/api/youtube-transcripts/${id}`;
      const response = await fetch(endpoint, { method: "DELETE" });
      const data = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(
          data?.error ??
            (record.kind === "video"
              ? "Could not remove this download record."
              : record.kind === "voiceover"
                ? "Could not delete this voiceover."
                : "Could not delete this transcript."),
        );
      }
      const remaining = downloads.filter((item) => item.id !== id);
      setDownloads(remaining);
      if (previewId === id) {
        const next = remaining.find(
          (item) =>
            item.kind !== "voiceover" &&
            item.status === "done" &&
            (item.kind === "video" ? Boolean(item.fileName) : true),
        );
        selectHistory(next?.id ?? null);
      }
      toast.success(
        record.kind === "video"
          ? "Removed from recent downloads"
          : record.kind === "voiceover"
            ? "Voiceover deleted"
            : "Transcript deleted",
      );
    } catch (error) {
      toast.error(
        record.kind === "video"
          ? "Could not remove download history"
          : record.kind === "voiceover"
            ? "Could not delete voiceover"
            : "Could not delete transcript",
        { description: error instanceof Error ? error.message : undefined },
      );
    }
  }

  function selectSourceTab(tab: SourceTab, focus = false) {
    setSourceTab(tab);
    if (focus) {
      const index = SOURCE_TABS.findIndex(([id]) => id === tab);
      tabRefs.current[index]?.focus();
    }
  }

  function handleTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let next = index;
    if (event.key === "ArrowRight") next = (index + 1) % SOURCE_TABS.length;
    else if (event.key === "ArrowLeft") next = (index + SOURCE_TABS.length - 1) % SOURCE_TABS.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = SOURCE_TABS.length - 1;
    else return;
    event.preventDefault();
    selectSourceTab(SOURCE_TABS[next][0], true);
  }

  return (
    <AppFrame>
      <main className="mx-auto w-full max-w-[1240px] px-4 pb-10 pt-6 sm:px-6 lg:pb-12 lg:pt-8">
        <header className="mb-6">
          <div className="mb-2 flex items-center gap-2 text-[10px] font-semibold uppercase tracking-[0.17em] text-brand">
            <span className="grid size-6 place-items-center rounded-lg bg-brand-soft">
              <WandSparkles className="size-3.5" aria-hidden="true" />
            </span>
            Creator tools
          </div>
          <h1 className="page-title text-[2rem] sm:text-[2.25rem]">
            Downloads
          </h1>
        </header>

        <div className="mb-5 flex w-full gap-1 overflow-x-auto rounded-xl border border-border bg-surface-2 p-1 sm:w-fit">
          {SOURCE_TABS.map(([tab, label, Icon], index) => (
            <button
              key={tab}
              ref={(node) => {
                tabRefs.current[index] = node;
              }}
              id={`source-tab-${tab}`}
              type="button"
              role="tab"
              aria-selected={sourceTab === tab}
              aria-controls={`source-panel-${tab}`}
              tabIndex={sourceTab === tab ? 0 : -1}
              onClick={() => selectSourceTab(tab)}
              onKeyDown={(event) => handleTabKeyDown(event, index)}
              className={cn(
                "inline-flex min-h-10 flex-1 items-center justify-center gap-2 rounded-lg px-4 text-[11px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 sm:flex-none",
                sourceTab === tab
                  ? "bg-card text-foreground shadow-sm"
                  : "text-muted-foreground hover:bg-surface-3 hover:text-foreground"
              )}
            >
              <Icon className="size-3.5" aria-hidden="true" />
              {label}
            </button>
          ))}
        </div>

        {sourceTab === "video" && (
        <section
          id="source-panel-video"
          role="tabpanel"
          aria-labelledby="source-tab-video"
          className="grid items-stretch gap-4 xl:grid-cols-[minmax(0,1.42fr)_minmax(330px,0.78fr)]"
        >
          <div className="panel overflow-hidden">
            <div className="relative isolate overflow-hidden border-b border-border bg-[linear-gradient(115deg,#fafbfc_0%,#fff_55%,#f6f7fb_100%)] px-5 py-5 sm:px-7 sm:py-6">
              <div
                aria-hidden="true"
                className="pointer-events-none absolute -right-10 -top-20 -z-10 size-64 rounded-full border border-brand/10"
              />
              <div
                aria-hidden="true"
                className="pointer-events-none absolute -right-1 top-[-54px] -z-10 size-44 rounded-full border border-brand/10"
              />
              <div className="ml-auto hidden size-[76px] rotate-[-8deg] place-items-center rounded-[22px] border border-white bg-white/75 text-brand shadow-[0_12px_30px_-18px_rgba(27,30,39,.32)] sm:grid">
                <ArrowDownToLine className="size-8 stroke-[1.5]" aria-hidden="true" />
              </div>
            </div>

            <form onSubmit={requestDownload} className="space-y-5 px-5 py-5 sm:px-7 sm:py-6">
              <div>
                <div className="mb-2 flex items-center justify-between gap-3">
                  <label
                    htmlFor="video-url"
                    className="text-[11px] font-bold uppercase tracking-[0.12em] text-secondary-foreground"
                  >
                    Video link
                  </label>
                  {detectedPlatform ? (
                    <span className="inline-flex items-center gap-1.5 rounded-full bg-success-soft px-2 py-1 text-[10px] font-semibold text-success">
                      <Check className="size-3" aria-hidden="true" />
                      {detectedPlatform.name} detected
                    </span>
                  ) : url.trim() ? (
                    <span className="text-[10px] font-medium text-warning">
                      Unsupported source
                    </span>
                  ) : null}
                </div>
                <div className="group flex min-h-[58px] items-center gap-2 rounded-xl border border-input bg-card p-1.5 transition-all focus-within:border-brand/60 focus-within:ring-4 focus-within:ring-brand/10">
                  <Link2
                    className="ml-2 size-4 shrink-0 text-faint/75 transition-colors group-focus-within:text-brand"
                    aria-hidden="true"
                  />
                  <input
                    id="video-url"
                    ref={urlInputRef}
                    type="url"
                    value={url}
                    onChange={(event) => setUrl(event.target.value)}
                    placeholder="https://youtu.be/…"
                    autoComplete="url"
                    className="h-10 min-w-0 flex-1 border-0 bg-transparent text-[13px] text-foreground outline-none placeholder:text-muted-foreground focus:ring-0"
                  />
                  <button
                    type="button"
                    onClick={() => void pasteLink()}
                    className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-border bg-surface-2 px-2.5 text-[10.5px] font-semibold text-secondary-foreground transition-colors hover:bg-surface-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                  >
                    {copied ? (
                      <Check className="size-3.5 text-success" aria-hidden="true" />
                    ) : (
                      <Clipboard className="size-3.5" aria-hidden="true" />
                    )}
                    <span className="hidden sm:inline">{copied ? "Pasted" : "Paste"}</span>
                  </button>
                </div>
                <p className="mt-2 flex items-center gap-1.5 text-[10px] text-muted-foreground">
                  <LockKeyhole className="size-3" aria-hidden="true" />
                  The downloader worker on your Mac saves the file, then syncs a
                  copy to this workspace’s cloud library.
                </p>
              </div>

              <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
                <div>
                  <label
                    htmlFor="video-quality"
                    className="mb-2 block text-[11px] font-bold uppercase tracking-[0.12em] text-secondary-foreground"
                  >
                    Video quality
                  </label>
                  <div className="relative">
                    <select
                      id="video-quality"
                      value={quality}
                      onChange={(event) => setQuality(event.target.value)}
                      className="h-11 w-full appearance-none rounded-lg border border-input bg-card px-3 pr-9 text-[12px] font-medium text-foreground outline-none transition focus:border-brand/60 focus:ring-4 focus:ring-brand/10"
                    >
                      <option value="best">Best available</option>
                      <option value="1080">Up to 1080p</option>
                      <option value="720">Up to 720p</option>
                      <option value="480">Up to 480p</option>
                    </select>
                    <ChevronDown
                      className="pointer-events-none absolute right-3 top-1/2 size-3.5 -translate-y-1/2 text-faint"
                      aria-hidden="true"
                    />
                  </div>
                </div>
                <div>
                  <span className="mb-2 block text-[11px] font-bold uppercase tracking-[0.12em] text-secondary-foreground">
                    File type
                  </span>
                  <div className="flex h-11 items-center gap-2 rounded-lg border border-border bg-surface-2 px-3">
                    <Video className="size-3.5 text-brand" aria-hidden="true" />
                    <span className="text-[12px] font-semibold text-foreground">Video</span>
                    <span className="ml-auto rounded bg-white px-1.5 py-0.5 font-mono text-[9px] font-bold text-muted-foreground shadow-sm">
                      MP4
                    </span>
                  </div>
                </div>
              </div>

              <Button
                type="submit"
                variant="brand"
                disabled={busy || Boolean(activeJobId)}
                aria-busy={busy}
                className="h-11 w-full rounded-lg text-[12px] font-semibold"
              >
                {busy ? (
                  <RefreshCw className="size-4 animate-spin" aria-hidden="true" />
                ) : (
                  <ArrowDownToLine className="size-4" aria-hidden="true" />
                )}
                {busy ? "Starting download…" : "Download video"}
                <ArrowRight className="ml-auto size-4 opacity-75" aria-hidden="true" />
              </Button>
            </form>

            {activeDownload && (
              <div
                className="mx-5 mb-5 rounded-xl border border-brand/15 bg-brand-soft/40 p-3.5 sm:mx-7 sm:mb-6"
                role="status"
                aria-live="polite"
              >
                <div className="flex items-center justify-between gap-3">
                  <p className="truncate text-[11px] font-semibold text-foreground">
                    {activeDownload.statusMessage ||
                      (activeDownload.status === "queued"
                        ? "Starting download…"
                        : `Downloading from ${activeDownload.platform}`)}
                  </p>
                  <span className="shrink-0 font-mono text-[10px] font-semibold text-brand">
                    {activeProgress === null
                      ? activeDownload.status === "finalizing"
                        ? "Finishing"
                        : "Working…"
                      : `${activeProgress}%`}
                  </span>
                </div>
                <div
                  className="mt-2 h-1.5 overflow-hidden rounded-full bg-white"
                  role="progressbar"
                  aria-label="Video download progress"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={activeProgress ?? undefined}
                  aria-valuetext={
                    activeProgress === null
                      ? activeDownload.statusMessage
                      : `${activeProgress}%`
                  }
                >
                  <div
                    className={cn(
                      "h-full rounded-full bg-brand transition-[width] duration-500",
                      activeProgress === null &&
                        "w-1/3 animate-[download-sweep_1.2s_ease-in-out_infinite]"
                    )}
                    style={
                      activeProgress === null
                        ? undefined
                        : { width: `${activeProgress}%` }
                    }
                  />
                </div>
                <p className="mt-2 truncate text-[9.5px] text-muted-foreground">
                  Saving to ~/Downloads/VideoDownloader/{activeDownload.platform}
                  {" · "}
                  {elapsedTime(activeDownload.createdAt)}
                </p>
                {activeDownload.status === "queued" && (
                  <p className="mt-1.5 text-[9.5px] leading-relaxed text-muted-foreground">
                    Still queued? The local worker on this Mac may not be
                    running yet — run its one-time setup from the project
                    folder to start it.
                  </p>
                )}
                {cancelError && (
                  <p
                    role="alert"
                    className="mt-1.5 rounded-lg border border-danger/20 bg-danger-soft px-2.5 py-1.5 text-[9.5px] leading-relaxed text-destructive"
                  >
                    {cancelError}
                  </p>
                )}
                <button
                  type="button"
                  onClick={() => void cancelActiveDownload()}
                  disabled={cancellingJobId !== null}
                  className="mt-2.5 inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-lg border border-border bg-card px-3 text-[11px] font-semibold text-secondary-foreground transition-colors hover:bg-surface-3 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {cancellingJobId ? (
                    <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Square className="size-3" aria-hidden="true" />
                  )}
                  {cancellingJobId ? "Stopping download…" : "Stop download"}
                </button>
                {logDownload && logDownload.status !== "done" && (logDownload.logs?.length ?? 0) > 0 && (
                  <div className="mt-3">
                    <div className="mb-2 flex items-center justify-between gap-3">
                      <span className="inline-flex items-center gap-1.5 rounded-full border border-neutral-700/30 bg-neutral-800 px-2.5 py-1.5 text-[9px] font-semibold uppercase tracking-[0.13em] text-neutral-200">
                        <Terminal className="size-3" aria-hidden="true" />
                        Live log
                      </span>
                      <span className="truncate font-mono text-[9px] uppercase text-neutral-500">
                        {logDownload.platform}
                        {logDownload.fileName ? ` · ${logDownload.fileName}` : ""}
                      </span>
                    </div>
                    <LiveLog
                      logs={logDownload.logs ?? []}
                      live={
                        logDownload.status !== "failed" &&
                        logDownload.status !== "cancelled"
                      }
                      className="h-40 rounded-lg border border-neutral-700/40 bg-neutral-900 p-3 font-mono text-[10px] leading-[1.55] text-neutral-100"
                    />
                  </div>
                )}
              </div>
            )}
          </div>

          <aside
            className="relative isolate flex h-[560px] flex-col overflow-hidden rounded-xl bg-ink p-5 text-white shadow-[0_12px_34px_-22px_rgba(16,24,40,.5)] sm:p-6"
          >
            <div
              aria-hidden="true"
              className="pointer-events-none absolute -right-24 -top-28 -z-10 size-[310px] rounded-full bg-[radial-gradient(circle,rgba(154,161,171,.25),transparent_68%)]"
            />
            {previewJob ? (
              <>
                <div className="flex items-center justify-between">
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.06] px-2.5 py-1.5 text-[9px] font-semibold uppercase tracking-[0.13em] text-white/65">
                    <span className="size-1.5 rounded-full bg-success-bright" />
                    Download complete
                  </span>
                  <span className="font-mono text-[9px] uppercase text-white/60">
                    {previewJob.platform} · {previewJob.quality}
                  </span>
                </div>

                <div className="relative mt-5 flex h-[200px] w-full shrink-0 items-center justify-center overflow-hidden rounded-lg border border-white/10 bg-black sm:h-[240px]">
                  {previewErrorId === previewJob.id ? (
                    <div className="flex flex-col items-center gap-1.5 px-6 text-center">
                      <TriangleAlert className="size-5 text-warning" aria-hidden="true" />
                      <p className="text-[11.5px] font-semibold text-white/80">
                        Preview unavailable
                      </p>
                      <p className="text-[10px] leading-relaxed text-white/60">
                        The file is no longer available. It may have been removed
                        from the cloud library or your Downloads folder.
                      </p>
                    </div>
                  ) : (
                    <video
                      key={previewJob.id}
                      src={`/api/downloads/${previewJob.id}/file`}
                      controls
                      playsInline
                      preload="metadata"
                      onError={() => setPreviewErrorId(previewJob.id)}
                      className="h-full w-full object-contain"
                    />
                  )}
                </div>

                <div className="mt-4 min-w-0">
                  <p className="truncate text-[13px] font-semibold text-white/90">
                    {previewJob.fileName}
                  </p>
                  <p className="mt-1 truncate font-mono text-[9.5px] text-white/60">
                    {previewJob.source === "disk"
                      ? `Saved to ${previewJob.saveLocation}`
                      : "Synced to your cloud library"}
                  </p>
                </div>

                <div className="mt-auto pt-4">
                  <div className="rounded-xl border border-white/10 bg-white/[0.045] p-3.5">
                    <div className="flex items-center gap-2.5">
                      <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-success/10 text-success-bright">
                        <Check className="size-3.5" aria-hidden="true" />
                      </span>
                      <div className="min-w-0">
                        <p className="text-[11px] font-semibold text-white/85">
                          Ready to watch
                        </p>
                        <p className="mt-0.5 truncate text-[9.5px] text-white/60">
                          {previewJob.source === "disk"
                            ? "Recovered from your Downloads folder"
                            : previewJob.quality === "best"
                              ? "Best available quality"
                              : `Up to ${previewJob.quality}p`}{" "}
                          · MP4 · {previewJob.source === "disk" ? "Local file" : "Cloud file"}
                        </p>
                      </div>
                      <a
                        href={`/reels?video=${previewJob.id}`}
                        aria-label={`Use ${previewJob.fileName} as a reel`}
                        title="Use as reel"
                        className="ml-auto grid size-8 shrink-0 place-items-center rounded-lg border border-white/10 bg-white/[0.06] text-white/70 transition-colors hover:bg-white/[0.12] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50"
                      >
                        <Clapperboard className="size-3.5" aria-hidden="true" />
                      </a>
                      <a
                        href={`/api/downloads/${previewJob.id}/file?download=1`}
                        aria-label={`Download ${previewJob.fileName}`}
                        title="Download the video file"
                        className="grid size-8 shrink-0 place-items-center rounded-lg border border-white/10 bg-white/[0.06] text-white/70 transition-colors hover:bg-white/[0.12] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50"
                      >
                        <Download className="size-3.5" aria-hidden="true" />
                      </a>
                    </div>
                  </div>
                </div>

                {logDownload &&
                  logDownload.status === "done" &&
                  (logDownload.logs?.length ?? 0) > 0 && (
                    <div className="mt-4">
                      <div className="mb-2 flex items-center justify-between gap-3">
                        <span className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.06] px-2.5 py-1.5 text-[9px] font-semibold uppercase tracking-[0.13em] text-white/65">
                          <Terminal className="size-3" aria-hidden="true" />
                          Download log
                        </span>
                        <span className="truncate font-mono text-[9px] uppercase text-white/60">
                          {logDownload.platform}
                          {logDownload.fileName ? ` · ${logDownload.fileName}` : ""}
                        </span>
                      </div>
                      <LiveLog
                        logs={logDownload.logs ?? []}
                        live={false}
                        className="h-32 min-h-0"
                      />
                    </div>
                  )}
              </>
            ) : logDownload &&
              logDownload.status === "done" &&
              (logDownload.logs?.length ?? 0) > 0 ? (
              <>
                <div className="flex items-center justify-between gap-3">
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.06] px-2.5 py-1.5 text-[9px] font-semibold uppercase tracking-[0.13em] text-white/65">
                    <Terminal className="size-3" aria-hidden="true" />
                    Live log
                  </span>
                  <span className="truncate font-mono text-[9px] uppercase text-white/60">
                    {logDownload.platform}
                    {logDownload.fileName ? ` · ${logDownload.fileName}` : ""}
                  </span>
                </div>
                <LiveLog
                  logs={logDownload.logs ?? []}
                  live={false}
                  className="mt-4 min-h-0 flex-1"
                />
              </>
            ) : (
              <>
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.06] px-2.5 py-1.5 text-[9px] font-semibold uppercase tracking-[0.13em] text-white/65">
                <span className="size-1.5 rounded-full bg-white/70" />
                Cloud library
              </span>
              <span className="font-mono text-[9px] text-white/60">01 / 03</span>
            </div>

            <div className="relative mx-auto my-6 flex h-[112px] w-full max-w-[310px] items-center justify-center">
              <div className="absolute left-[12%] top-4 h-[76px] w-[56px] -rotate-[13deg] rounded-lg border border-white/10 bg-white/[0.04]" />
              <div className="absolute right-[12%] top-4 h-[76px] w-[56px] rotate-[13deg] rounded-lg border border-white/10 bg-white/[0.04]" />
              <div className="relative grid h-[104px] w-[76px] -rotate-2 place-items-center overflow-hidden rounded-xl border border-white/15 bg-[linear-gradient(155deg,#343b46,#252c3d_58%,#2c3540)] shadow-[0_14px_35px_-16px_rgba(0,0,0,.7)]">
                <div
                  aria-hidden="true"
                  className="absolute -right-4 -top-3 size-14 rounded-full border border-white/15"
                />
                <div className="grid size-9 place-items-center rounded-full border border-white/25 bg-white/10 backdrop-blur-sm">
                  <Play className="ml-0.5 size-3.5 fill-white text-white" aria-hidden="true" />
                </div>
                <span className="absolute bottom-2.5 left-2.5 rounded bg-black/25 px-1.5 py-0.5 font-mono text-[7px] font-bold tracking-wider text-white/80">
                  VIDEO
                </span>
              </div>
              <span className="absolute right-[23%] top-1/2 grid size-8 -translate-y-1/2 place-items-center rounded-full border border-white/25 bg-white/10 text-white/85">
                <ArrowDown className="size-3.5" aria-hidden="true" />
              </span>
            </div>
              </>
            )}
          </aside>
        </section>
        )}

        {sourceTab === "transcript" && (
          <section
            id="source-panel-transcript"
            role="tabpanel"
            aria-labelledby="source-tab-transcript"
            className="grid items-stretch gap-4 xl:grid-cols-[minmax(0,1.42fr)_minmax(330px,0.78fr)]"
          >
            <div className="panel overflow-hidden">
              <div className="border-b border-border bg-[linear-gradient(115deg,#fafbfc_0%,#fff_55%,#f6f7fb_100%)] px-5 py-5 sm:px-7 sm:py-6">
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <span className="inline-flex items-center gap-1.5 rounded-full bg-brand-soft px-2.5 py-1 text-[9px] font-semibold uppercase tracking-[0.12em] text-brand">
                      <FileText className="size-3" aria-hidden="true" />
                      TranscriptAPI v2
                    </span>
                    <h2 className="mt-3 text-[17px] font-bold tracking-[-0.02em]">
                      Turn a YouTube video into text
                    </h2>
                    <p className="mt-1 max-w-lg text-[11px] leading-relaxed text-muted-foreground">
                      Extract timestamped captions, preview them here, and download
                      clean text or subtitle files.
                    </p>
                  </div>
                  <span className="hidden size-[76px] rotate-[-8deg] place-items-center rounded-[22px] border border-white bg-white/75 text-brand shadow-[0_12px_30px_-18px_rgba(27,30,39,.32)] sm:grid">
                    <FileText className="size-8 stroke-[1.5]" aria-hidden="true" />
                  </span>
                </div>
              </div>

              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  void requestTranscript();
                }}
                className="space-y-5 px-5 py-5 sm:px-7 sm:py-6"
              >
                <div>
                  <div className="mb-2 flex items-center justify-between gap-3">
                    <label
                      htmlFor="transcript-url"
                      className="text-[11px] font-bold uppercase tracking-[0.12em] text-secondary-foreground"
                    >
                      YouTube video link
                    </label>
                    {detectedTranscript ? (
                      <span className="inline-flex items-center gap-1.5 rounded-full bg-success-soft px-2 py-1 text-[10px] font-semibold text-success">
                        <Check className="size-3" aria-hidden="true" />
                        Valid YouTube URL
                      </span>
                    ) : transcriptUrl.trim() ? (
                      <span className="text-[10px] font-medium text-warning">
                        Enter a video URL, not a playlist or channel
                      </span>
                    ) : null}
                  </div>
                  <div className="group flex min-h-[58px] items-center gap-2 rounded-xl border border-input bg-card p-1.5 transition-all focus-within:border-brand/60 focus-within:ring-4 focus-within:ring-brand/10">
                    <Link2
                      className="ml-2 size-4 shrink-0 text-faint/75 transition-colors group-focus-within:text-brand"
                      aria-hidden="true"
                    />
                    <input
                      id="transcript-url"
                      ref={transcriptUrlInputRef}
                      type="url"
                      value={transcriptUrl}
                      onChange={(event) => {
                        setTranscriptUrl(event.target.value);
                        setTranscriptRequestError(null);
                      }}
                      placeholder="https://www.youtube.com/watch?v=…"
                      autoComplete="url"
                      className="h-10 min-w-0 flex-1 border-0 bg-transparent text-[13px] text-foreground outline-none placeholder:text-muted-foreground focus:ring-0"
                    />
                    <button
                      type="button"
                      onClick={() => void pasteLink("transcript")}
                      className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-border bg-surface-2 px-2.5 text-[10.5px] font-semibold text-secondary-foreground transition-colors hover:bg-surface-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                    >
                      {transcriptPasted ? (
                        <Check className="size-3.5 text-success" aria-hidden="true" />
                      ) : (
                        <Clipboard className="size-3.5" aria-hidden="true" />
                      )}
                      <span className="hidden sm:inline">
                        {transcriptPasted ? "Pasted" : "Paste"}
                      </span>
                    </button>
                  </div>
                </div>

                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="rounded-lg border border-border bg-surface-2 px-3 py-2.5">
                    <div className="flex items-center gap-2 text-[10px] font-semibold text-secondary-foreground">
                      <Languages className="size-3.5 text-brand" aria-hidden="true" />
                      Language
                    </div>
                    <p className="mt-1 text-[11px] font-medium text-foreground">
                      Auto-detected
                    </p>
                  </div>
                  <div className="rounded-lg border border-border bg-surface-2 px-3 py-2.5">
                    <div className="flex items-center gap-2 text-[10px] font-semibold text-secondary-foreground">
                      <Download className="size-3.5 text-brand" aria-hidden="true" />
                      Download formats
                    </div>
                    <p className="mt-1 font-mono text-[10px] font-semibold text-foreground">
                      TXT · SRT · WebVTT
                    </p>
                  </div>
                </div>

                {workspace?.youtubeTranscriptsEnabled === false && (
                  <div className="rounded-lg border border-warning/20 bg-warning-soft px-3 py-2.5 text-[10.5px] leading-relaxed text-warning">
                    YouTube transcript extraction is disabled for this deployment.
                  </div>
                )}
                {workspace?.youtubeTranscriptsEnabled &&
                  !workspace.transcriptApiKeyConfigured && (
                    <div className="rounded-lg border border-warning/20 bg-warning-soft px-3 py-2.5 text-[10.5px] leading-relaxed text-warning">
                      Add the workspace TranscriptAPI key in{" "}
                      <a href="/settings" className="font-semibold underline">
                        Settings
                      </a>{" "}
                      before extracting a transcript.
                    </div>
                  )}
                {transcriptRequestError && (
                  <div
                    role="alert"
                    className="rounded-lg border border-danger/20 bg-danger-soft px-3 py-2.5 text-[10.5px] leading-relaxed text-destructive"
                  >
                    <p className="font-semibold">{transcriptRequestError.message}</p>
                    {transcriptRequestError.mayHaveChargedCredit && (
                      <p className="mt-1">
                        The provider may have charged one credit before this failure.
                        The reservation is kept so the daily limit stays accurate.
                      </p>
                    )}
                  </div>
                )}

                <Button
                  type="submit"
                  variant="brand"
                  disabled={
                    transcriptBusy ||
                    Boolean(activeTranscriptId) ||
                    workspace?.youtubeTranscriptsEnabled === false ||
                    (workspace?.youtubeTranscriptsEnabled === true &&
                      !workspace.transcriptApiKeyConfigured)
                  }
                  aria-busy={transcriptBusy || Boolean(activeTranscriptId)}
                  className="h-11 w-full rounded-lg text-[12px] font-semibold"
                >
                  {transcriptBusy || activeTranscriptId ? (
                    <RefreshCw className="size-4 animate-spin" aria-hidden="true" />
                  ) : (
                    <FileText className="size-4" aria-hidden="true" />
                  )}
                  {transcriptBusy
                    ? "Extracting transcript…"
                    : activeTranscriptId
                      ? "Extracting transcript…"
                      : "Get transcript"}
                  <ArrowRight className="ml-auto size-4 opacity-75" aria-hidden="true" />
                </Button>
                <p className="flex items-start gap-1.5 text-[10px] leading-relaxed text-muted-foreground">
                  <LockKeyhole className="mt-0.5 size-3 shrink-0" aria-hidden="true" />
                  A new extraction uses 1 credit. Repeating the same video uses this
                  workspace’s saved transcript without another credit.
                </p>
              </form>
            </div>

            <aside className="relative isolate flex h-[560px] flex-col overflow-hidden rounded-xl bg-ink p-5 text-white shadow-[0_12px_34px_-22px_rgba(16,24,40,.5)] sm:p-6">
              <div
                aria-hidden="true"
                className="pointer-events-none absolute -right-24 -top-28 -z-10 size-[310px] rounded-full bg-[radial-gradient(circle,rgba(154,161,171,.25),transparent_68%)]"
              />
              <div className="flex items-center justify-between gap-3">
                <span className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.06] px-2.5 py-1.5 text-[9px] font-semibold uppercase tracking-[0.13em] text-white/65">
                  <FileText className="size-3" aria-hidden="true" />
                  Transcript preview
                </span>
                {transcriptPreview?.status === "done" && (
                  <button
                    type="button"
                    onClick={() => void copyTranscript()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.06] px-2.5 py-1.5 text-[9.5px] font-semibold text-white/75 transition-colors hover:bg-white/[0.12] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50"
                  >
                    {transcriptCopied ? (
                      <Check className="size-3 text-success-bright" aria-hidden="true" />
                    ) : (
                      <Copy className="size-3" aria-hidden="true" />
                    )}
                    {transcriptCopied ? "Copied" : "Copy text"}
                  </button>
                )}
              </div>

              {transcriptPreviewLoading && !transcriptPreview ? (
                <div className="flex flex-1 flex-col items-center justify-center gap-3 text-center">
                  <Loader2 className="size-6 animate-spin text-white/70" aria-hidden="true" />
                  <p className="text-[11px] text-white/65">Loading transcript…</p>
                </div>
              ) : transcriptPreviewError ? (
                <div className="flex flex-1 flex-col items-center justify-center gap-3 px-3 text-center">
                  <TriangleAlert className="size-6 text-warning" aria-hidden="true" />
                  <p className="text-[12px] font-semibold text-white/85">
                    Preview unavailable
                  </p>
                  <p className="text-[10.5px] leading-relaxed text-white/60">
                    {transcriptPreviewError}
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setTranscriptPreviewError(null);
                      setTranscriptDetail(null);
                      setTranscriptPreviewRetry((key) => key + 1);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 px-3 py-2 text-[10px] font-semibold text-white/80 hover:bg-white/[0.08]"
                  >
                    <RefreshCw className="size-3" aria-hidden="true" />
                    Try again
                  </button>
                </div>
              ) : transcriptPreview?.status === "fetching" ? (
                <div className="flex flex-1 flex-col items-center justify-center gap-3 text-center">
                  <Loader2 className="size-6 animate-spin text-white/70" aria-hidden="true" />
                  <p className="text-[12px] font-semibold text-white/85">
                    Extracting timestamped transcript…
                  </p>
                  <p className="max-w-xs text-[10.5px] leading-relaxed text-white/60">
                    This usually takes a few seconds. The preview updates
                    automatically when TranscriptAPI responds.
                  </p>
                </div>
              ) : transcriptPreview?.status === "failed" ? (
                <div className="flex flex-1 flex-col items-center justify-center gap-3 px-3 text-center">
                  <TriangleAlert className="size-6 text-warning" aria-hidden="true" />
                  <p className="text-[12px] font-semibold text-white/85">
                    Transcript extraction failed
                  </p>
                  <p className="text-[10.5px] leading-relaxed text-white/60">
                    {transcriptPreview.error ?? "The provider could not extract this transcript."}
                  </p>
                  {transcriptPreview.mayHaveChargedCredit && (
                    <p className="rounded-lg border border-warning/20 bg-warning/10 px-3 py-2 text-[9.5px] leading-relaxed text-warning">
                      This attempt may have used 1 provider credit. The reservation
                      remains counted toward today’s limit.
                    </p>
                  )}
                  <button
                    type="button"
                    onClick={() => void requestTranscript(transcriptPreview.sourceUrl)}
                    disabled={transcriptBusy || Boolean(activeTranscriptId)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 px-3 py-2 text-[10px] font-semibold text-white/80 hover:bg-white/[0.08] disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <RefreshCw className="size-3" aria-hidden="true" />
                    Retry extraction
                  </button>
                </div>
              ) : transcriptPreview?.status === "done" ? (
                <>
                  <div className="mt-5 min-w-0">
                    <h2 className="text-[14px] font-bold leading-snug text-white/90">
                      {transcriptTitle(transcriptPreview)}
                    </h2>
                    <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[9px] text-white/55">
                      <span>{transcriptPreview.language ?? "Unknown language"}</span>
                      <span>·</span>
                      <span>{durationLabel(transcriptPreview.durationSeconds)}</span>
                      <span>·</span>
                      <span>{transcriptPreview.segmentCount} segments</span>
                    </p>
                    <p className="mt-1 truncate font-mono text-[9px] text-white/45">
                      {transcriptPreview.videoId}
                    </p>
                  </div>
                  <div className="mt-4 min-h-0 flex-1 overflow-y-auto rounded-lg border border-white/10 bg-black/15 p-3">
                    {transcriptPreview.segments.length ? (
                      <ol className="space-y-3">
                        {transcriptPreview.segments.map((segment, index) => (
                          <li key={`${segment.start}-${index}`} className="grid grid-cols-[48px_minmax(0,1fr)] gap-2.5">
                            <span className="pt-0.5 font-mono text-[9px] text-white/40">
                              {timestamp(segment.start)}
                            </span>
                            <p className="whitespace-pre-wrap text-[10.5px] leading-relaxed text-white/80">
                              {segment.text}
                            </p>
                          </li>
                        ))}
                      </ol>
                    ) : (
                      <p className="py-8 text-center text-[10.5px] text-white/55">
                        No transcript segments were returned.
                      </p>
                    )}
                  </div>
                  <div className="mt-4 grid grid-cols-3 gap-2">
                    {(["txt", "srt", "vtt"] as const).map((format) => (
                      <a
                        key={format}
                        href={`/api/youtube-transcripts/${transcriptPreview.id}/file?format=${format}`}
                        className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.06] px-2 py-2.5 font-mono text-[9px] font-semibold uppercase text-white/75 transition-colors hover:bg-white/[0.12] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50"
                      >
                        <Download className="size-3" aria-hidden="true" />
                        {format.toUpperCase()}
                      </a>
                    ))}
                  </div>
                </>
              ) : (
                <div className="flex flex-1 flex-col items-center justify-center gap-3 px-5 text-center">
                  <span className="grid size-14 place-items-center rounded-2xl border border-white/10 bg-white/[0.05] text-white/60">
                    <FileText className="size-6" aria-hidden="true" />
                  </span>
                  <p className="text-[12px] font-semibold text-white/85">
                    Your transcript will appear here
                  </p>
                  <p className="max-w-xs text-[10.5px] leading-relaxed text-white/55">
                    Choose a saved transcript from recent activity or paste a
                    YouTube link to extract a new one.
                  </p>
                </div>
              )}
            </aside>
          </section>
        )}

        {sourceTab === "voiceover" && (
          <section
            id="source-panel-voiceover"
            role="tabpanel"
            aria-labelledby="source-tab-voiceover"
          >
            <DownloadVoiceoverPanel
              onSaved={() => setReloadKey((key) => key + 1)}
            />
          </section>
        )}

        {sourceTab === "video" && (
        <section className="mt-5 grid gap-4 lg:grid-cols-[minmax(0,1.35fr)_minmax(280px,0.65fr)]">
          <div className="panel p-4 sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-[13px] font-bold tracking-[-0.01em]">
                  One place for your favorite platforms
                </h2>
                <p className="mt-1 text-[10.5px] text-muted-foreground">
                  Paste a public video link from any of these sources.
                </p>
              </div>
              <span className="rounded-full border border-border bg-surface-2 px-2.5 py-1 text-[9px] font-semibold text-muted-foreground">
                6 platforms
              </span>
            </div>
            <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-6">
              {PLATFORMS.map((platform) => (
                <div
                  key={platform.id}
                  className={cn(
                    "flex items-center gap-2 rounded-lg border px-2.5 py-2 transition-colors",
                    detectedPlatform?.id === platform.id
                      ? "border-brand/25 bg-brand-soft/60"
                      : "border-border bg-card hover:bg-surface-2"
                  )}
                >
                  <PlatformMark platform={platform} />
                  <span className="text-[10.5px] font-semibold text-secondary-foreground">
                    {platform.name}
                  </span>
                  {detectedPlatform?.id === platform.id && (
                    <Check
                      className="ml-auto size-3 text-brand"
                      aria-hidden="true"
                    />
                  )}
                </div>
              ))}
            </div>
          </div>

          <div className="panel flex items-center gap-3.5 p-4 sm:p-5">
            <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-success-soft text-success">
              <ShieldCheck className="size-5" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <h2 className="text-[12px] font-bold">Your downloader, your library</h2>
              <p className="mt-1 text-[10.5px] leading-relaxed text-muted-foreground">
                The worker on your Mac saves the file, then syncs a copy to this
                workspace so it’s ready on any device.
              </p>
            </div>
            <FolderOpen className="ml-auto size-4 shrink-0 text-faint" aria-hidden="true" />
          </div>
        </section>
        )}

        <section className="panel mt-4 overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3.5 sm:px-5">
            <div className="flex items-center gap-2.5">
              <span className="grid size-8 place-items-center rounded-lg bg-surface-2 text-secondary-foreground">
                <Clock3 className="size-3.5" aria-hidden="true" />
              </span>
              <div>
                <h2 className="text-[12px] font-bold">Recent activity</h2>
                <p className="mt-0.5 text-[9.5px] text-muted-foreground">
                  Video downloads and saved transcripts across devices
                </p>
              </div>
            </div>
            <span className="inline-flex items-center gap-1.5 text-[9px] font-medium text-muted-foreground">
              <HardDriveDownload className="size-3.5" aria-hidden="true" />
            {downloads.length} {downloads.length === 1 ? "item" : "items"}
            </span>
          </div>
          {loadError ? (
            <ErrorState
              compact
              title="Couldn't load recent downloads"
              onRetry={() => setReloadKey((key) => key + 1)}
            />
          ) : downloads.length ? (
            <ul className="divide-y divide-border">
              {downloads.map((record) =>
                record.kind === "voiceover" ? (
                  <li
                    key={record.id}
                    aria-current={previewId === record.id ? "true" : undefined}
                    className={cn(
                      "flex flex-wrap items-center gap-3 px-4 py-3.5 sm:px-5",
                      previewId === record.id && "bg-brand-soft/40"
                    )}
                  >
                    <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-success-soft text-success">
                      <AudioLines className="size-4" aria-hidden="true" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[11px] font-semibold text-foreground">
                        {voiceoverTitle(record)}
                      </p>
                      <p className="mt-1 truncate text-[9.5px] text-muted-foreground">
                        {record.provider ?? "Voice provider"}
                        {" · "}
                        {record.voiceId ?? "Voice"}
                        {record.durationSeconds !== null &&
                        Number.isFinite(record.durationSeconds)
                          ? ` · ${record.durationSeconds.toFixed(1)}s`
                          : ""}
                        {" · "}
                        {new Date(record.createdAt).toLocaleString()}
                      </p>
                    </div>
                    <span
                      className={cn(
                        "inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-1 text-[9px] font-semibold",
                        record.status === "done" && "bg-success-soft text-success",
                        record.status === "failed" && "bg-danger-soft text-destructive",
                        record.status === "uploading" && "bg-info-soft text-info"
                      )}
                    >
                      {record.status === "done" ? (
                        <Check className="size-3" aria-hidden="true" />
                      ) : record.status === "failed" ? (
                        <TriangleAlert className="size-3" aria-hidden="true" />
                      ) : (
                        <RefreshCw className="size-3 animate-spin" aria-hidden="true" />
                      )}
                      {record.status === "done"
                        ? "Saved"
                        : record.status === "failed"
                          ? "Failed"
                          : "Saving"}
                    </span>
                    {record.status === "done" && (
                      <a
                        href={`/api/voiceovers/${record.id}/file`}
                        download={record.fileName ?? "voiceover.mp3"}
                        type="audio/mpeg"
                        aria-label={`Download MP3 ${voiceoverTitle(record)}`}
                        title="Download the MP3"
                        className="tap-target grid size-7 shrink-0 place-items-center rounded-md text-faint transition-colors hover:bg-surface-3 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                      >
                        <Download className="size-3.5" aria-hidden="true" />
                      </a>
                    )}
                    {(record.status === "done" || record.status === "failed") && (
                      <ConfirmIconButton
                        onConfirm={() => removeDownload(record.id)}
                        idleLabel={`Delete voiceover ${voiceoverTitle(record)}`}
                        armedLabel="Click again to delete this voiceover"
                        title="Delete saved voiceover"
                        busyIcon={
                          <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                        }
                        className="tap-target grid size-7 shrink-0 place-items-center rounded-md text-faint transition-colors hover:bg-surface-3 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-40"
                        icon={<Trash2 className="size-3.5" aria-hidden="true" />}
                      />
                    )}
                  </li>
                ) : record.kind === "transcript" ? (
                  <li
                    key={record.id}
                    aria-current={previewId === record.id ? "true" : undefined}
                    className={cn(
                      "flex flex-wrap items-center gap-3 px-4 py-3.5 sm:px-5",
                      previewId === record.id && "bg-brand-soft/40"
                    )}
                  >
                    <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-info-soft text-info">
                      <FileText className="size-4" aria-hidden="true" />
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setSourceTab("transcript");
                        selectHistory(record.id);
                      }}
                      aria-label={`Preview transcript ${transcriptTitle(record)}`}
                      className="min-w-0 flex-1 cursor-pointer rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                    >
                      <p className="truncate text-[11px] font-semibold text-foreground">
                        {transcriptTitle(record)}
                      </p>
                      <p className="mt-1 truncate text-[9.5px] text-muted-foreground">
                        {record.language ?? "Auto-detected language"}
                        {" · "}
                        {record.segmentCount === null
                          ? "Transcript"
                          : `${record.segmentCount} segments`}
                        {" · "}
                        {new Date(record.createdAt).toLocaleString()}
                      </p>
                    </button>
                    <span
                      className={cn(
                        "inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-1 text-[9px] font-semibold",
                        record.status === "done" && "bg-success-soft text-success",
                        record.status === "failed" && "bg-danger-soft text-destructive",
                        record.status === "fetching" && "bg-info-soft text-info"
                      )}
                    >
                      {record.status === "done" ? (
                        <Check className="size-3" aria-hidden="true" />
                      ) : record.status === "failed" ? (
                        <TriangleAlert className="size-3" aria-hidden="true" />
                      ) : (
                        <RefreshCw className="size-3 animate-spin" aria-hidden="true" />
                      )}
                      {record.status === "done"
                        ? "Ready"
                        : record.status === "failed"
                          ? "Failed"
                          : "Extracting"}
                    </span>
                    {record.status === "failed" && (
                      <button
                        type="button"
                        onClick={() => {
                          setSourceTab("transcript");
                          setTranscriptUrl(
                            `https://www.youtube.com/watch?v=${record.videoId}`
                          );
                          void requestTranscript(
                            `https://www.youtube.com/watch?v=${record.videoId}`
                          );
                        }}
                        className="tap-target grid size-7 shrink-0 place-items-center rounded-md text-faint transition-colors hover:bg-surface-3 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-40"
                        aria-label={`Retry transcript ${record.videoId}`}
                        title="Retry extraction"
                        disabled={transcriptBusy || Boolean(activeTranscriptId)}
                      >
                        <RefreshCw className="size-3.5" aria-hidden="true" />
                      </button>
                    )}
                    {(record.status === "done" || record.status === "failed") && (
                      <ConfirmIconButton
                        onConfirm={() => removeDownload(record.id)}
                        idleLabel={`Delete transcript ${record.videoId}`}
                        armedLabel="Click again to delete this transcript"
                        title="Delete saved transcript"
                        busyIcon={
                          <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                        }
                        className="tap-target grid size-7 shrink-0 place-items-center rounded-md text-faint transition-colors hover:bg-surface-3 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-40"
                        icon={<Trash2 className="size-3.5" aria-hidden="true" />}
                      />
                    )}
                  </li>
                ) : (
                  <li
                    key={record.id}
                    aria-current={previewId === record.id ? "true" : undefined}
                    className={cn(
                      "flex flex-wrap items-center gap-3 px-4 py-3.5 sm:px-5",
                      previewId === record.id && "bg-brand-soft/40"
                    )}
                  >
                    <PlatformMark
                      platform={
                        PLATFORMS.find((platform) => platform.name === record.platform) ??
                        PLATFORMS[0]
                      }
                    />
                    {record.status === "done" && record.fileName ? (
                      <button
                        type="button"
                        onClick={() => {
                          setSourceTab("video");
                          selectHistory(record.id);
                        }}
                        aria-label={`Preview ${record.fileName} in the side panel`}
                        className="min-w-0 flex-1 cursor-pointer rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                      >
                        <p className="truncate text-[11px] font-semibold text-foreground">
                          {record.fileName}
                        </p>
                        <p className="mt-1 truncate text-[9.5px] text-muted-foreground">
                          {record.saveLocation}
                        </p>
                      </button>
                    ) : (
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[11px] font-semibold text-foreground">
                          {record.fileName ?? `${record.platform} video`}
                        </p>
                        <p className="mt-1 truncate text-[9.5px] text-muted-foreground">
                          {record.status === "done"
                            ? record.saveLocation
                            : record.status === "failed"
                              ? record.error
                              : record.status === "cancelled"
                                ? "Download stopped before it finished."
                                : record.statusMessage || "Waiting for the local downloader…"}
                        </p>
                      </div>
                    )}
                    <span
                      className={cn(
                        "inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-1 text-[9px] font-semibold",
                        record.status === "done" && "bg-success-soft text-success",
                        record.status === "failed" && "bg-danger-soft text-destructive",
                        record.status === "cancelled" && "bg-surface-2 text-muted-foreground",
                        (record.status === "queued" ||
                          record.status === "fetching" ||
                          record.status === "downloading" ||
                          record.status === "finalizing") &&
                          "bg-info-soft text-info"
                      )}
                    >
                      {record.status === "done" ? (
                        <Check className="size-3" aria-hidden="true" />
                      ) : record.status === "failed" ? (
                        <TriangleAlert className="size-3" aria-hidden="true" />
                      ) : record.status === "cancelled" ? (
                        <CircleX className="size-3" aria-hidden="true" />
                      ) : (
                        <RefreshCw className="size-3 animate-spin" aria-hidden="true" />
                      )}
                      {record.status === "done"
                        ? "Saved"
                        : record.status === "failed"
                          ? "Failed"
                          : record.status === "cancelled"
                            ? "Cancelled"
                            : record.status === "finalizing"
                              ? "Finishing"
                              : record.status === "downloading" &&
                                  record.progress !== null
                                ? `${record.progress}%`
                                : "Working"}
                    </span>
                    {record.status === "done" && (
                      <span className="hidden items-center gap-1 text-[9px] font-medium text-muted-foreground sm:inline-flex">
                        <Download className="size-3" aria-hidden="true" />
                        {record.source === "disk" ? "Local file" : "Cloud file"}
                      </span>
                    )}
                    {record.status === "done" && (
                      <a
                        href={`/reels?video=${record.id}`}
                        aria-label={`Use ${record.fileName ?? record.platform} as a reel`}
                        title="Use as reel"
                        className="tap-target grid size-7 shrink-0 place-items-center rounded-md text-faint transition-colors hover:bg-surface-3 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                      >
                        <Clapperboard className="size-3.5" aria-hidden="true" />
                      </a>
                    )}
                    {(record.status === "done" ||
                      record.status === "failed" ||
                      record.status === "cancelled") &&
                      record.source !== "disk" && (
                        <ConfirmIconButton
                          onConfirm={() => removeDownload(record.id)}
                          idleLabel={`Remove ${record.fileName ?? record.platform} from recent downloads`}
                          armedLabel="Click again to remove this download"
                          title="Remove from recent downloads"
                          busyIcon={
                            <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                          }
                          className="tap-target grid size-7 shrink-0 place-items-center rounded-md text-faint transition-colors hover:bg-surface-3 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-40"
                          icon={<Trash2 className="size-3.5" aria-hidden="true" />}
                        />
                      )}
                  </li>
                )
              )}
            </ul>
          ) : (
            <div className="flex flex-col items-center px-5 py-7 text-center">
            <span className="grid size-11 place-items-center rounded-2xl border border-dashed border-line-strong bg-surface-2 text-faint">
              <ArrowDownToLine className="size-5" aria-hidden="true" />
            </span>
            <p className="mt-3 text-[11.5px] font-semibold text-secondary-foreground">
              Your downloads and transcripts will show up here
            </p>
            <p className="mt-1 max-w-sm text-[10px] leading-relaxed text-muted-foreground">
              Start a video download or extract a YouTube transcript to build your
              recent activity.
            </p>
            </div>
          )}
        </section>
      </main>
    </AppFrame>
  );
}
