"use client";

import { Fragment, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Check, ChevronRight, Trash2, UserPlus } from "lucide-react";
import { toast } from "sonner";
import { AppFrame } from "@/components/app-frame";
import { useFacebookConnection } from "@/components/facebook-connection";
import { Button } from "@/components/ui/button";
import {
  PageAvatar,
  useManagedPages,
} from "@/components/publishing/page-selection";
import { cn } from "cn";
import { authClient } from "@/lib/auth-client";
import { validateNewPassword } from "@/lib/password";
import { isTextModel, textModelLabel, TEXT_MODELS } from "@/lib/models";
import { isThemeId, THEMES, type ThemeId } from "@/lib/themes";
import {
  DEFAULT_TTS_PROVIDER,
  isTtsProviderId,
  MAX_ASSEMBLYAI_CLONED_VOICES,
  MAX_ASSEMBLYAI_VOICE_ID_LENGTH,
  MAX_ELEVENLABS_VOICES,
  MAX_ELEVENLABS_VOICE_ID_LENGTH,
  normalizeAssemblyAiVoiceIds,
  normalizeElevenLabsVoiceIds,
  TTS_PROVIDERS,
  type TtsProviderId,
} from "@/lib/tts/providers";
import {
  DestructiveConfirmDialog,
  type DestructiveAction,
  type DestructiveActionId,
} from "./destructive-confirm";
import {
  isSettingsTabId,
  OwnerOnlyBadge,
  SavingIndicator,
  SETTINGS_TAB_ANCHORS,
  SettingsBlock,
  SettingsCard,
  SettingsTabs,
  StatusRow,
  ToggleSwitch,
  type SettingsTabId,
} from "./settings-parts";

type WorkspaceInfo = {
  id: string;
  name: string;
  role: string;
  memberCount: number;
  aiModel: string | null;
  defaultModel: string;
  ttsProvider: TtsProviderId;
  ttsConfigured: boolean;
  assemblyAiKeyConfigured: boolean;
  assemblyAiVoiceIds: string[];
  elevenLabsKeyConfigured: boolean;
  elevenLabsVoiceIds: string[];
  transcriptApiKeyConfigured: boolean;
  youtubeTranscriptsEnabled: boolean;
};

type StorageInfo = {
  driver: "local" | "blob" | "s3" | "hf";
  totalBytes: number | null;
  areas: Array<{ name: string; bytes: number }>;
  trackedUploads: number;
  reclaimable: { count: number; bytes: number | null };
};

const STORAGE_DRIVER_LABELS: Record<StorageInfo["driver"], string> = {
  local: "This server's disk",
  blob: "Vercel Blob",
  s3: "S3-compatible storage",
  hf: "Hugging Face dataset",
};

function formatStorageBytes(bytes: number): string {
  if (bytes >= 1_000_000_000) return `${(bytes / 1_000_000_000).toFixed(1)} GB`;
  if (bytes >= 1_000_000) return `${Math.round(bytes / 1_000_000)} MB`;
  if (bytes >= 1_000) return `${Math.round(bytes / 1_000)} KB`;
  return `${bytes} B`;
}

/** One control height for every field on the page. */
const inputClass =
  "h-9 min-w-0 flex-1 rounded-lg border border-border bg-background px-3 text-[12.5px] outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-60";

const textareaClass =
  "min-h-24 w-full resize-y rounded-lg border border-border bg-background px-3 py-2 text-[12.5px] outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-60";

/** The destructive actions the page can confirm, and what each one does. */
const DESTRUCTIVE_ACTIONS: Record<DestructiveActionId, DestructiveAction> = {
  "assemblyai-key": {
    id: "assemblyai-key",
    title: "Remove AssemblyAI API key",
    body: "Removing the key switches an active AssemblyAI workspace back to Azure Speech, and Compose falls back to the built-in voices.",
    confirmLabel: "Remove key",
    busyLabel: "Removing…",
  },
  "elevenlabs-key": {
    id: "elevenlabs-key",
    title: "Remove ElevenLabs API key",
    body: "Removing the key switches an active ElevenLabs workspace back to Azure Speech, and Compose falls back to the built-in voices.",
    confirmLabel: "Remove key",
    busyLabel: "Removing…",
  },
  "transcript-key": {
    id: "transcript-key",
    title: "Remove TranscriptAPI key",
    body: "Removing the key prevents new extractions but keeps existing transcripts.",
    confirmLabel: "Remove key",
    busyLabel: "Removing…",
  },
  "facebook-page": {
    id: "facebook-page",
    title: "Disconnect Facebook Page",
    body: "The workspace will stop publishing and scheduling to this Page. You can reconnect it at any time.",
    confirmLabel: "Disconnect",
    busyLabel: "Disconnecting…",
  },
  "storage-cleanup": {
    id: "storage-cleanup",
    title: "Clean up unused uploads",
    body: "This permanently deletes staged uploads that no post or job references.",
    confirmLabel: "Clean up",
    busyLabel: "Cleaning…",
  },
};

/**
 * Picks which connected Page every composer starts on. Writes the workspace's
 * `is_primary` flag through the shared page-selection store, so the sidebar
 * and every composer reflect the change immediately.
 */
function DefaultPagePicker({ connected }: { connected: boolean }) {
  const { pages, setPrimaryPage } = useManagedPages();
  const [saving, setSaving] = useState(false);

  async function choose(pageId: string) {
    setSaving(true);
    try {
      await setPrimaryPage(pageId);
      toast.success("Default publishing page updated");
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Could not save the default."
      );
    } finally {
      setSaving(false);
    }
  }

  if (!connected || !pages.length) return null;

  return (
    <div className="mt-4 border-t border-border/60 pt-4">
      <p className="text-[11px] font-semibold">Default publishing page</p>
      <p className="mt-1 text-[10.5px] leading-relaxed text-muted-foreground">
        Every composer starts on this page. Switch pages per post right inside
        the composer.
      </p>
      <div
        role="radiogroup"
        aria-label="Default publishing page"
        className="mt-2 flex flex-wrap gap-1.5"
      >
        {pages.map((page) => (
          <button
            key={page.id}
            type="button"
            role="radio"
            aria-checked={page.primary}
            disabled={saving}
            onClick={() => void choose(page.id)}
            className={cn(
              "flex cursor-pointer items-center gap-1.5 rounded-full border py-1 pl-1.5 pr-2.5 text-xs font-semibold transition-colors disabled:opacity-60",
              page.primary
                ? "border-ink bg-ink text-paper"
                : "border-border bg-background text-muted-foreground hover:text-foreground"
            )}
          >
            <PageAvatar page={page} className="size-[18px] text-[8px]" />
            <span className="max-w-[150px] truncate">{page.name}</span>
            {page.primary && (
              <span className="rounded-full bg-white/15 px-1.5 py-0.5 text-[8.5px] font-bold uppercase tracking-wider">
                Default
              </span>
            )}
          </button>
        ))}
      </div>
    </div>
  );
}

export default function SettingsPage() {
  const [workspace, setWorkspace] = useState<WorkspaceInfo | null>(null);
  const [workspaceError, setWorkspaceError] = useState(false);
  const [prefsError, setPrefsError] = useState(false);
  const [name, setName] = useState("");
  const [model, setModel] = useState("");
  const [saving, setSaving] = useState(false);
  const [savingModel, setSavingModel] = useState(false);
  const [assemblyAiKey, setAssemblyAiKey] = useState("");
  const [assemblyAiVoiceIdsText, setAssemblyAiVoiceIdsText] = useState("");
  const [elevenLabsKey, setElevenLabsKey] = useState("");
  const [elevenLabsVoiceIdsText, setElevenLabsVoiceIdsText] = useState("");
  const [savingTts, setSavingTts] = useState(false);
  const [ttsError, setTtsError] = useState("");
  // An inactive provider's settings stay hidden. When a switch is refused
  // because the provider has no saved key, that provider's settings expand in
  // place (without switching) so the key field is right there. Cleared as soon
  // as any provider switch succeeds.
  const [setupProvider, setSetupProvider] = useState<TtsProviderId | null>(null);
  const [transcriptApiKey, setTranscriptApiKey] = useState("");
  const [savingTranscript, setSavingTranscript] = useState(false);
  const [transcriptError, setTranscriptError] = useState("");
  const [theme, setTheme] = useState<ThemeId>("ink-white");
  // The <html> data-theme attribute derives from the saved preference state —
  // one writer, covering initial load, optimistic switches, and reverts.
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);
  const [savingTheme, setSavingTheme] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [savingPassword, setSavingPassword] = useState(false);
  // Which section the page is showing. The URL is the source of truth: a
  // ?tab= parameter wins, otherwise a legacy #anchor picks the tab that owns
  // it, so /settings#text-to-speech still lands on the voice-over card.
  const [tab, setTab] = useState<SettingsTabId>("general");
  const [pendingAnchor, setPendingAnchor] = useState<string | null>(null);
  const [destructive, setDestructive] = useState<{
    action: DestructiveAction;
    busy: boolean;
    error: string | null;
  } | null>(null);
  const { data: session } = authClient.useSession();
  const connection = useFacebookConnection();

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/workspace", { signal: controller.signal, cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!data) {
          setWorkspaceError(true);
          return;
        }
        setWorkspace(data);
        setAssemblyAiVoiceIdsText(
          Array.isArray(data.assemblyAiVoiceIds)
            ? data.assemblyAiVoiceIds.join("\n")
            : "",
        );
        setElevenLabsVoiceIdsText(
          Array.isArray(data.elevenLabsVoiceIds)
            ? data.elevenLabsVoiceIds.join("\n")
            : "",
        );
        setTtsError("");
        setName(data.name ?? "");
        // A workspace saved under the old NIM catalog can still carry a model
        // id this build does not know. Show the model drafts actually use.
        const stored = typeof data.aiModel === "string" ? data.aiModel.trim() : "";
        setModel(
          stored && isTextModel(stored) ? stored : data.defaultModel ?? ""
        );
        setWorkspaceError(false);
      })
      .catch(() => {
        if (!controller.signal.aborted) setWorkspaceError(true);
      });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/preferences", { signal: controller.signal, cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data && isThemeId(data.theme)) {
          setTheme(data.theme);
          setPrefsError(false);
        } else if (!data) {
          setPrefsError(true);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setPrefsError(true);
      });
    return () => controller.abort();
  }, []);

  // The tab a URL points at, plus the anchor to scroll to once that tab has
  // mounted its panel.
  function tabFromLocation(): { tab: SettingsTabId; anchor: string | null } {
    const fromQuery = new URLSearchParams(window.location.search).get("tab");
    if (fromQuery && isSettingsTabId(fromQuery)) {
      return { tab: fromQuery, anchor: null };
    }
    const hash = window.location.hash.replace(/^#/, "");
    if (hash && SETTINGS_TAB_ANCHORS[hash]) {
      return { tab: SETTINGS_TAB_ANCHORS[hash], anchor: hash };
    }
    return { tab: "general", anchor: null };
  }

  useEffect(() => {
    const initial = tabFromLocation();
    setTab(initial.tab);
    setPendingAnchor(initial.anchor);
  }, []);

  // Back/forward across a tab change returns the page to that tab.
  useEffect(() => {
    function onPopState() {
      const next = tabFromLocation();
      setTab(next.tab);
      setPendingAnchor(next.anchor);
    }
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  // The anchored card only exists once its tab is mounted, so the scroll has
  // to wait for the panel to render.
  useEffect(() => {
    if (!pendingAnchor) return;
    const target = document.getElementById(pendingAnchor);
    if (!target) return;
    setPendingAnchor(null);
    if (typeof target.scrollIntoView === "function") {
      target.scrollIntoView({ block: "start" });
    }
  }, [tab, pendingAnchor]);

  function selectTab(next: SettingsTabId) {
    setTab(next);
    setPendingAnchor(null);
    // replaceState, not pushState: Back should leave the page rather than
    // walk back through every tab the user tried.
    window.history.replaceState(
      null,
      "",
      `${window.location.pathname}?tab=${next}`
    );
  }

  async function changeTheme(next: ThemeId) {
    if (next === theme || savingTheme) return;
    const previous = theme;
    setTheme(next);
    setSavingTheme(true);
    try {
      const res = await fetch("/api/preferences", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ theme: next }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Could not save the theme.");
      toast.success("Theme updated", {
        description: `Now using ${THEMES.find((option) => option.id === next)?.label}.`,
      });
    } catch (error) {
      setTheme(previous);
      toast.error("Could not save", {
        description: error instanceof Error ? error.message : "Please try again.",
      });
    } finally {
      setSavingTheme(false);
    }
  }

  async function saveWorkspace(event: React.FormEvent) {
    event.preventDefault();
    const trimmed = name.trim();
    if (!workspace || trimmed === workspace.name) return;
    setSaving(true);
    try {
      const res = await fetch("/api/workspace", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: trimmed }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Could not save the workspace.");
      setWorkspace((current) =>
        current ? { ...current, name: data.name } : current
      );
      toast.success("Workspace updated", {
        description: `Now called "${data.name}".`,
      });
    } catch (error) {
      toast.error("Could not save", {
        description: error instanceof Error ? error.message : "Please try again.",
      });
    } finally {
      setSaving(false);
    }
  }

  async function changeModel(next: string) {
    if (!workspace || next === model) return;
    const previous = model;
    setModel(next);
    setSavingModel(true);
    try {
      const res = await fetch("/api/workspace", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ aiModel: next }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Could not save the model.");
      setWorkspace((current) =>
        current ? { ...current, aiModel: data.aiModel } : current
      );
      toast.success("AI model updated", {
        description: `New drafts use ${textModelLabel(next)}.`,
      });
    } catch (error) {
      setModel(previous);
      toast.error("Could not save", {
        description:
          error instanceof Error ? error.message : "Please try again.",
      });
    } finally {
      setSavingModel(false);
    }
  }

  async function changeTtsProvider(next: TtsProviderId) {
    if (
      !workspace ||
      workspace.role !== "owner" ||
      savingTts ||
      next === workspace.ttsProvider
    ) {
      return;
    }
    if (next === "assemblyai" && !workspace.assemblyAiKeyConfigured) {
      setTtsError("Save an AssemblyAI API key below before switching providers.");
      setSetupProvider(next);
      return;
    }
    if (next === "elevenlabs" && !workspace.elevenLabsKeyConfigured) {
      setTtsError("Save an ElevenLabs API key below before switching providers.");
      setSetupProvider(next);
      return;
    }

    setSavingTts(true);
    setTtsError("");
    try {
      const res = await fetch("/api/workspace", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ttsProvider: next }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Could not change the provider.");
      setSetupProvider(null);
      setWorkspace((current) =>
        current
          ? {
              ...current,
              ttsProvider: next,
              ttsConfigured: Boolean(data.ttsConfigured),
              assemblyAiKeyConfigured: Boolean(data.assemblyAiKeyConfigured),
              elevenLabsKeyConfigured: Boolean(data.elevenLabsKeyConfigured),
            }
          : current,
      );
      toast.success("Voice-over provider updated", {
        description: `Compose will use ${TTS_PROVIDERS.find((provider) => provider.id === next)?.label}.`,
      });
    } catch (error) {
      setTtsError(
        error instanceof Error ? error.message : "Could not change the provider.",
      );
    } finally {
      setSavingTts(false);
    }
  }

  async function saveAssemblyAiKey(event: React.FormEvent) {
    event.preventDefault();
    const key = assemblyAiKey.trim();
    if (!workspace || workspace.role !== "owner" || !key || savingTts) return;

    setSavingTts(true);
    setTtsError("");
    try {
      const res = await fetch("/api/workspace", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ assemblyaiApiKey: key }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Could not save the API key.");
      setAssemblyAiKey("");
      setWorkspace((current) =>
        current
          ? {
              ...current,
              assemblyAiKeyConfigured: Boolean(data.assemblyAiKeyConfigured),
              ttsConfigured: Boolean(data.ttsConfigured),
            }
          : current,
      );
      toast.success("AssemblyAI API key saved", {
        description: "The key is encrypted and is never shown again.",
      });
    } catch (error) {
      setTtsError(
        error instanceof Error ? error.message : "Could not save the API key.",
      );
    } finally {
      setSavingTts(false);
    }
  }

  async function removeAssemblyAiKey() {
    if (!workspace || workspace.role !== "owner" || savingTts) return;
    setSavingTts(true);
    setTtsError("");
    try {
      const res = await fetch("/api/workspace", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          assemblyaiApiKey: null,
          ...(workspace.ttsProvider === "assemblyai"
            ? { ttsProvider: "azure" }
            : {}),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Could not remove the API key.");
      setAssemblyAiKey("");
      setWorkspace((current) =>
        current
          ? {
              ...current,
              ttsProvider: isTtsProviderId(data.ttsProvider)
                ? data.ttsProvider
                : current.ttsProvider,
              ttsConfigured: Boolean(data.ttsConfigured),
              assemblyAiKeyConfigured: false,
            }
          : current,
      );
      toast.success("AssemblyAI API key removed");
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Could not remove the API key.";
      setTtsError(message);
      // Rethrown so the confirmation dialog can keep the failure on screen.
      throw new Error(message);
    } finally {
      setSavingTts(false);
    }
  }

  async function saveTranscriptApiKey(event: React.FormEvent) {
    event.preventDefault();
    const key = transcriptApiKey.trim();
    if (!workspace || workspace.role !== "owner" || !key || savingTranscript) return;
    setSavingTranscript(true);
    setTranscriptError("");
    try {
      const res = await fetch("/api/workspace", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ transcriptApiKey: key }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Could not save the API key.");
      setTranscriptApiKey("");
      setWorkspace((current) =>
        current
          ? {
              ...current,
              transcriptApiKeyConfigured: Boolean(data.transcriptApiKeyConfigured),
              youtubeTranscriptsEnabled: Boolean(data.youtubeTranscriptsEnabled),
            }
          : current,
      );
      toast.success("TranscriptAPI key saved", {
        description: "The key is encrypted and is never shown again.",
      });
    } catch (error) {
      setTranscriptError(
        error instanceof Error ? error.message : "Could not save the API key.",
      );
    } finally {
      setSavingTranscript(false);
    }
  }

  async function removeTranscriptApiKey() {
    if (!workspace || workspace.role !== "owner" || savingTranscript) return;
    setSavingTranscript(true);
    setTranscriptError("");
    try {
      const res = await fetch("/api/workspace", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ transcriptApiKey: null }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Could not remove the API key.");
      setTranscriptApiKey("");
      setWorkspace((current) =>
        current
          ? {
              ...current,
              transcriptApiKeyConfigured: false,
              youtubeTranscriptsEnabled: Boolean(data.youtubeTranscriptsEnabled),
            }
          : current,
      );
      toast.success("TranscriptAPI key removed");
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Could not remove the API key.";
      setTranscriptError(message);
      // Rethrown so the confirmation dialog can keep the failure on screen.
      throw new Error(message);
    } finally {
      setSavingTranscript(false);
    }
  }

  async function saveAssemblyAiVoiceIds(event: React.FormEvent) {
    event.preventDefault();
    const voiceIds = normalizeAssemblyAiVoiceIds(
      assemblyAiVoiceIdsText
        .split(/\r?\n/)
        .map((voiceId) => voiceId.trim())
        .filter(Boolean),
    );
    if (!workspace || workspace.role !== "owner" || savingTts) return;
    if (!voiceIds) {
      setTtsError(
        `Enter up to ${MAX_ASSEMBLYAI_CLONED_VOICES} valid AssemblyAI voice IDs, each no longer than ${MAX_ASSEMBLYAI_VOICE_ID_LENGTH} characters.`,
      );
      return;
    }

    setSavingTts(true);
    setTtsError("");
    try {
      const res = await fetch("/api/workspace", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ assemblyaiVoiceIds: voiceIds }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Could not save the voice IDs.");
      const savedVoiceIds = Array.isArray(data.assemblyAiVoiceIds)
        ? data.assemblyAiVoiceIds
        : voiceIds;
      setAssemblyAiVoiceIdsText(savedVoiceIds.join("\n"));
      setWorkspace((current) =>
        current ? { ...current, assemblyAiVoiceIds: savedVoiceIds } : current,
      );
      toast.success(
        savedVoiceIds.length ? "AssemblyAI cloned voices saved" : "AssemblyAI cloned voices removed",
        {
          description: savedVoiceIds.length
            ? "These voices are now available in Compose."
            : "Compose will use the built-in AssemblyAI voices.",
        },
      );
    } catch (error) {
      setTtsError(
        error instanceof Error ? error.message : "Could not save the voice IDs.",
      );
    } finally {
      setSavingTts(false);
    }
  }

  async function saveElevenLabsKey(event: React.FormEvent) {
    event.preventDefault();
    const key = elevenLabsKey.trim();
    if (!workspace || workspace.role !== "owner" || !key || savingTts) return;

    setSavingTts(true);
    setTtsError("");
    try {
      const res = await fetch("/api/workspace", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ elevenlabsApiKey: key }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Could not save the API key.");
      setElevenLabsKey("");
      setWorkspace((current) =>
        current
          ? {
              ...current,
              elevenLabsKeyConfigured: Boolean(data.elevenLabsKeyConfigured),
              ttsConfigured: Boolean(data.ttsConfigured),
            }
          : current,
      );
      toast.success("ElevenLabs API key saved", {
        description: "The key is encrypted and is never shown again.",
      });
    } catch (error) {
      setTtsError(
        error instanceof Error ? error.message : "Could not save the API key.",
      );
    } finally {
      setSavingTts(false);
    }
  }

  async function removeElevenLabsKey() {
    if (!workspace || workspace.role !== "owner" || savingTts) return;
    setSavingTts(true);
    setTtsError("");
    try {
      const res = await fetch("/api/workspace", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          elevenlabsApiKey: null,
          ...(workspace.ttsProvider === "elevenlabs"
            ? { ttsProvider: "azure" }
            : {}),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Could not remove the API key.");
      setElevenLabsKey("");
      setWorkspace((current) =>
        current
          ? {
              ...current,
              ttsProvider: isTtsProviderId(data.ttsProvider)
                ? data.ttsProvider
                : current.ttsProvider,
              ttsConfigured: Boolean(data.ttsConfigured),
              elevenLabsKeyConfigured: false,
            }
          : current,
      );
      toast.success("ElevenLabs API key removed");
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Could not remove the API key.";
      setTtsError(message);
      // Rethrown so the confirmation dialog can keep the failure on screen.
      throw new Error(message);
    } finally {
      setSavingTts(false);
    }
  }

  async function saveElevenLabsVoiceIds(event: React.FormEvent) {
    event.preventDefault();
    const voiceIds = normalizeElevenLabsVoiceIds(
      elevenLabsVoiceIdsText
        .split(/\r?\n/)
        .map((voiceId) => voiceId.trim())
        .filter(Boolean),
    );
    if (!workspace || workspace.role !== "owner" || savingTts) return;
    if (!voiceIds) {
      setTtsError(
        `Enter up to ${MAX_ELEVENLABS_VOICES} valid ElevenLabs voice IDs, each no longer than ${MAX_ELEVENLABS_VOICE_ID_LENGTH} characters.`,
      );
      return;
    }

    setSavingTts(true);
    setTtsError("");
    try {
      const res = await fetch("/api/workspace", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ elevenlabsVoiceIds: voiceIds }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Could not save the voice IDs.");
      const savedVoiceIds = Array.isArray(data.elevenLabsVoiceIds)
        ? data.elevenLabsVoiceIds
        : voiceIds;
      setElevenLabsVoiceIdsText(savedVoiceIds.join("\n"));
      setWorkspace((current) =>
        current ? { ...current, elevenLabsVoiceIds: savedVoiceIds } : current,
      );
      toast.success(
        savedVoiceIds.length ? "ElevenLabs voices saved" : "ElevenLabs voices removed",
        {
          description: savedVoiceIds.length
            ? "These voices are now available in Compose."
            : "Compose will use the built-in ElevenLabs voices.",
        },
      );
    } catch (error) {
      setTtsError(
        error instanceof Error ? error.message : "Could not save the voice IDs.",
      );
    } finally {
      setSavingTts(false);
    }
  }

  async function changePassword(event: React.FormEvent) {
    event.preventDefault();
    const validation = validateNewPassword(newPassword, confirmPassword);
    if (validation) {
      toast.error("Check the new password", { description: validation });
      return;
    }

    setSavingPassword(true);
    try {
      const { error } = await authClient.changePassword({
        currentPassword,
        newPassword,
        revokeOtherSessions: true,
      });
      if (error) throw new Error(error.message ?? "Could not update the password.");
      toast.success("Password updated", {
        description: "Other signed-in devices were signed out.",
      });
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
    } catch (error) {
      toast.error("Could not update the password", {
        description:
          error instanceof Error ? error.message : "Please try again.",
      });
    } finally {
      setSavingPassword(false);
    }
  }

  function askDestructive(action: DestructiveAction) {
    setDestructive({ action, busy: false, error: null });
  }

  function closeDestructive() {
    setDestructive(null);
  }

  async function runDestructive(id: DestructiveActionId) {
    if (id === "assemblyai-key") return removeAssemblyAiKey();
    if (id === "elevenlabs-key") return removeElevenLabsKey();
    if (id === "transcript-key") return removeTranscriptApiKey();
    if (id === "storage-cleanup") return cleanupStorage();
    // The shared connection hook reports its own outcome through a toast, so
    // there is nothing to rethrow here.
    return connection.disconnect();
  }

  async function confirmDestructive() {
    if (!destructive || destructive.busy) return;
    const { action } = destructive;
    setDestructive((current) =>
      current ? { ...current, busy: true, error: null } : current
    );
    try {
      await runDestructive(action.id);
      setDestructive(null);
    } catch (error) {
      setDestructive((current) =>
        current
          ? {
              ...current,
              busy: false,
              error:
                error instanceof Error ? error.message : "Something went wrong.",
            }
          : current
      );
    }
  }

  // Local storage usage + manual cleanup. The report is owner-only
  // server-side; the card itself only renders for owners too.
  const [storageInfo, setStorageInfo] = useState<StorageInfo | null>(null);
  const [storageError, setStorageError] = useState(false);

  const loadStorage = useCallback(async () => {
    try {
      const res = await fetch("/api/settings/storage", { cache: "no-store" });
      if (!res.ok) throw new Error("load failed");
      setStorageInfo((await res.json()) as StorageInfo);
      setStorageError(false);
    } catch {
      setStorageError(true);
    }
  }, []);

  useEffect(() => {
    if (workspace?.role !== "owner") return;
    void loadStorage();
  }, [workspace?.role, loadStorage]);

  async function cleanupStorage() {
    const res = await fetch("/api/settings/storage", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ minAgeHours: 0 }),
    });
    const data = (await res.json().catch(() => null)) as {
      deleted?: unknown;
      error?: unknown;
    } | null;
    if (!res.ok) {
      throw new Error(
        typeof data?.error === "string" ? data.error : "Cleanup failed.",
      );
    }
    const deleted = typeof data?.deleted === "number" ? data.deleted : 0;
    toast.success(`Deleted ${deleted} unused upload${deleted === 1 ? "" : "s"}`);
    await loadStorage();
  }

  function askStorageCleanup() {
    if (!storageInfo) return;
    const { count, bytes } = storageInfo.reclaimable;
    askDestructive({
      ...DESTRUCTIVE_ACTIONS["storage-cleanup"],
      body: (
        <>
          This permanently deletes {count} staged upload
          {count === 1 ? "" : "s"} that no scheduled post, avatar job,
          caption job, download, or voice-over references
          {bytes !== null ? ` (~${formatStorageBytes(bytes)} on disk)` : ""}.
          Unused uploads are also deleted automatically after 2 hours. A
          video attached in a composer that has not been published or
          scheduled yet counts as unused — re-attach it afterwards if
          cleanup runs mid-edit. This cannot be undone.
        </>
      ),
    });
  }

  /**
   * One provider's settings, rendered directly below its row. The block is
   * revealed while the provider is active, or after a blocked switch expanded
   * it in place for setup.
   */
  function renderAssemblyAiSettings() {
    return (
    <SettingsBlock
      title="AssemblyAI"
      description="Cloned voices, English voice-over only."
    >
      <form onSubmit={saveAssemblyAiKey} className="space-y-2">
        <label
          htmlFor="assemblyai-api-key"
          className="block text-[11px] font-semibold"
        >
          AssemblyAI API key
        </label>
        <p
          id="assemblyai-key-help"
          className="text-[10.5px] leading-relaxed text-muted-foreground"
        >
          Save your key before selecting AssemblyAI. It is encrypted
          at rest and never returned to the browser.
        </p>
        <div className="flex flex-wrap gap-2">
          <input
            id="assemblyai-api-key"
            type="password"
            autoComplete="off"
            value={assemblyAiKey}
            onChange={(event) => setAssemblyAiKey(event.target.value)}
            disabled={!isOwner || savingTts}
            aria-describedby="assemblyai-key-help tts-settings-error"
            maxLength={4096}
            placeholder={
              workspace?.assemblyAiKeyConfigured
                ? "Enter a new key to replace the saved key"
                : "Paste your AssemblyAI API key"
            }
            className={inputClass}
          />
          <Button
            type="submit"
            size="lg"
            disabled={!isOwner || savingTts || !assemblyAiKey.trim()}
          >
            {savingTts ? "Saving…" : "Save key"}
          </Button>
        </div>
        <StatusRow
          action={
            workspace?.assemblyAiKeyConfigured ? (
              <Button
                variant="ghost"
                size="icon-sm"
                className="tap-target text-destructive hover:bg-destructive/10 hover:text-destructive"
                aria-label="Remove AssemblyAI API key"
                title="Remove AssemblyAI API key"
                onClick={() =>
                  askDestructive(DESTRUCTIVE_ACTIONS["assemblyai-key"])
                }
                disabled={!isOwner || savingTts}
              >
                <Trash2 className="size-3.5" aria-hidden />
              </Button>
            ) : null
          }
        >
          {workspace?.assemblyAiKeyConfigured
            ? "API key saved."
            : "No AssemblyAI API key saved."}
        </StatusRow>
      </form>

      <form onSubmit={saveAssemblyAiVoiceIds} className="space-y-2">
        <label
          htmlFor="assemblyai-voice-ids"
          className="block text-[11px] font-semibold"
        >
          AssemblyAI cloned voice IDs
        </label>
        <p
          id="assemblyai-voices-help"
          className="text-[10.5px] leading-relaxed text-muted-foreground"
        >
          Paste one cloned voice ID per line from AssemblyAI. Saved
          IDs appear in Compose when AssemblyAI is selected and work
          with English voice-over only.
        </p>
        <textarea
          id="assemblyai-voice-ids"
          value={assemblyAiVoiceIdsText}
          onChange={(event) =>
            setAssemblyAiVoiceIdsText(event.target.value)
          }
          disabled={!isOwner || savingTts}
          aria-describedby="assemblyai-voices-help tts-settings-error"
          rows={4}
          maxLength={
            MAX_ASSEMBLYAI_CLONED_VOICES *
            (MAX_ASSEMBLYAI_VOICE_ID_LENGTH + 1)
          }
          autoComplete="off"
          spellCheck={false}
          placeholder={"cloned-voice-id-or-uuid\nanother-cloned-voice-id"}
          className={textareaClass}
        />
        <StatusRow
          action={
            <Button
              type="submit"
              size="lg"
              disabled={!isOwner || savingTts}
            >
              {savingTts ? "Saving…" : "Save voice IDs"}
            </Button>
          }
        >
          {workspace?.assemblyAiVoiceIds?.length ?? 0} cloned voice
          {workspace?.assemblyAiVoiceIds?.length === 1 ? "" : "s"}{" "}
          saved.
        </StatusRow>
      </form>
    </SettingsBlock>
    );
  }

  /**
   * Same grouping for ElevenLabs: its key form and voice IDs live under the
   * ElevenLabs row, never in a shared stack at the bottom of the card.
   */
  function renderElevenLabsSettings() {
    return (
    <SettingsBlock
      title="ElevenLabs"
      description="Premade and custom voices, English and Filipino."
    >
      <form onSubmit={saveElevenLabsKey} className="space-y-2">
        <label
          htmlFor="elevenlabs-api-key"
          className="block text-[11px] font-semibold"
        >
          ElevenLabs API key
        </label>
        <p
          id="elevenlabs-key-help"
          className="text-[10.5px] leading-relaxed text-muted-foreground"
        >
          Save your key before selecting ElevenLabs. It is encrypted
          at rest and never returned to the browser.
        </p>
        <div className="flex flex-wrap gap-2">
          <input
            id="elevenlabs-api-key"
            type="password"
            autoComplete="off"
            value={elevenLabsKey}
            onChange={(event) => setElevenLabsKey(event.target.value)}
            disabled={!isOwner || savingTts}
            aria-describedby="elevenlabs-key-help tts-settings-error"
            maxLength={4096}
            placeholder={
              workspace?.elevenLabsKeyConfigured
                ? "Enter a new key to replace the saved key"
                : "Paste your ElevenLabs API key"
            }
            className={inputClass}
          />
          <Button
            type="submit"
            size="lg"
            disabled={!isOwner || savingTts || !elevenLabsKey.trim()}
          >
            {savingTts ? "Saving…" : "Save key"}
          </Button>
        </div>
        <StatusRow
          action={
            workspace?.elevenLabsKeyConfigured ? (
              <Button
                variant="ghost"
                size="icon-sm"
                className="tap-target text-destructive hover:bg-destructive/10 hover:text-destructive"
                aria-label="Remove ElevenLabs API key"
                title="Remove ElevenLabs API key"
                onClick={() =>
                  askDestructive(DESTRUCTIVE_ACTIONS["elevenlabs-key"])
                }
                disabled={!isOwner || savingTts}
              >
                <Trash2 className="size-3.5" aria-hidden />
              </Button>
            ) : null
          }
        >
          {workspace?.elevenLabsKeyConfigured
            ? "API key saved."
            : "No ElevenLabs API key saved."}
        </StatusRow>
      </form>

      <form onSubmit={saveElevenLabsVoiceIds} className="space-y-2">
        <label
          htmlFor="elevenlabs-voice-ids"
          className="block text-[11px] font-semibold"
        >
          ElevenLabs voice IDs
        </label>
        <p
          id="elevenlabs-voices-help"
          className="text-[10.5px] leading-relaxed text-muted-foreground"
        >
          Paste one ElevenLabs voice ID per line. Saved IDs appear in
          Compose when ElevenLabs is selected, alongside the premade
          voices.
        </p>
        <textarea
          id="elevenlabs-voice-ids"
          value={elevenLabsVoiceIdsText}
          onChange={(event) =>
            setElevenLabsVoiceIdsText(event.target.value)
          }
          disabled={!isOwner || savingTts}
          aria-describedby="elevenlabs-voices-help tts-settings-error"
          rows={4}
          maxLength={
            MAX_ELEVENLABS_VOICES * (MAX_ELEVENLABS_VOICE_ID_LENGTH + 1)
          }
          autoComplete="off"
          spellCheck={false}
          placeholder={"OZ0L6eISlOejga3XjDFt\nanother-voice-id"}
          className={textareaClass}
        />
        <StatusRow
          action={
            <Button
              type="submit"
              size="lg"
              disabled={!isOwner || savingTts}
            >
              {savingTts ? "Saving…" : "Save voice IDs"}
            </Button>
          }
        >
          {workspace?.elevenLabsVoiceIds?.length ?? 0} custom voice
          {workspace?.elevenLabsVoiceIds?.length === 1 ? "" : "s"}{" "}
          saved.
        </StatusRow>
      </form>
    </SettingsBlock>
    );
  }

  const isOwner = workspace?.role === "owner";

  return (
    <AppFrame>
      <div className="mx-auto w-full max-w-[880px] px-4 py-6 sm:px-6 lg:py-7">
        <p className="eyebrow">Manage</p>
        <h1 className="page-title mt-1">Settings</h1>
        <p className="mt-1 text-[12px] text-muted-foreground">
          Workspace identity, your account, AI and voice, and publishing.
        </p>

        <div className="mt-5 mb-3">
          <SettingsTabs active={tab} onSelect={selectTab} />
        </div>

        {tab === "general" && (
          <div
            id="settings-panel-general"
            role="tabpanel"
            aria-labelledby="settings-tab-general"
            className="space-y-3"
          >
            <SettingsCard
              id="workspace"
              title="Workspace"
              description={
                isOwner
                  ? "Shown across the sidebar and shared with your team."
                  : "Only workspace owners can rename the workspace."
              }
              footer={
                <Link
                  href="/team"
                  className="flex items-center gap-3 rounded-lg transition-colors hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                >
                  <span className="grid size-8 place-items-center rounded-lg bg-surface-3 text-secondary-foreground">
                    <UserPlus className="size-4" aria-hidden />
                  </span>
                  <span className="min-w-0 flex-1">
                    <p className="text-[12.5px] font-semibold">
                      Team &amp; invites
                    </p>
                    <p className="text-[10.5px] text-muted-foreground">
                      Add editors and manage pending invites
                    </p>
                  </span>
                  <ChevronRight className="size-4 text-faint" aria-hidden />
                </Link>
              }
            >
              {workspaceError && (
                <p className="mb-3 text-[11px] text-destructive">
                  Couldn&apos;t load your workspace settings — values below may
                  be out of date.
                </p>
              )}
              <form onSubmit={saveWorkspace} className="flex flex-wrap gap-2">
                <label className="sr-only" htmlFor="workspace-name">
                  Workspace name
                </label>
                <input
                  id="workspace-name"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  disabled={!isOwner || saving}
                  maxLength={60}
                  className={inputClass}
                />
                <Button
                  type="submit"
                  size="lg"
                  disabled={!isOwner || saving || name.trim() === workspace?.name}
                >
                  {saving ? "Saving…" : "Save"}
                </Button>
              </form>
              <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-[10.5px] text-muted-foreground">
                <span>
                  Your role:{" "}
                  <strong className="font-semibold text-foreground">
                    {isOwner ? "Owner" : "Editor"}
                  </strong>
                </span>
                <span>
                  Members:{" "}
                  <strong className="font-semibold text-foreground">
                    {workspace?.memberCount ?? "—"}
                  </strong>
                </span>
              </div>
            </SettingsCard>

            <SettingsCard
              id="account"
              title="Your account"
              description="The sign-in identity for this workspace."
            >
              <dl className="grid gap-3 sm:grid-cols-2">
                <div>
                  <dt className="text-[11px] font-semibold">Name</dt>
                  <dd className="mt-0.5 text-[12.5px] font-medium">
                    {session?.user?.name ?? "—"}
                  </dd>
                </div>
                <div>
                  <dt className="text-[11px] font-semibold">Email</dt>
                  <dd className="mt-0.5 truncate text-[12.5px] font-medium">
                    {session?.user?.email ?? "—"}
                  </dd>
                </div>
              </dl>

              <form
                onSubmit={changePassword}
                className="mt-4 grid max-w-md gap-2 border-t border-border/60 pt-4"
              >
                <h3 className="text-[11px] font-semibold">Password</h3>
                <p className="text-[10.5px] leading-relaxed text-muted-foreground">
                  Changing the password signs out your other devices.
                </p>
                <label className="sr-only" htmlFor="current-password">
                  Current password
                </label>
                <input
                  id="current-password"
                  type="password"
                  name="current-password"
                  autoComplete="current-password"
                  value={currentPassword}
                  onChange={(event) => setCurrentPassword(event.target.value)}
                  disabled={savingPassword}
                  required
                  placeholder="Current password"
                  className={inputClass}
                />
                <label className="sr-only" htmlFor="new-password">
                  New password (at least 8 characters)
                </label>
                <input
                  id="new-password"
                  type="password"
                  name="new-password"
                  autoComplete="new-password"
                  value={newPassword}
                  onChange={(event) => setNewPassword(event.target.value)}
                  disabled={savingPassword}
                  required
                  minLength={8}
                  placeholder="New password (at least 8 characters)"
                  className={inputClass}
                />
                <label className="sr-only" htmlFor="confirm-password">
                  Confirm new password
                </label>
                <input
                  id="confirm-password"
                  type="password"
                  name="confirm-password"
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(event) => setConfirmPassword(event.target.value)}
                  disabled={savingPassword}
                  required
                  placeholder="Confirm new password"
                  className={inputClass}
                />
                <div>
                  <Button
                    type="submit"
                    size="lg"
                    disabled={
                      savingPassword ||
                      !currentPassword ||
                      !newPassword ||
                      !confirmPassword
                    }
                  >
                    {savingPassword ? "Updating…" : "Update password"}
                  </Button>
                </div>
              </form>
            </SettingsCard>

            {isOwner ? (
              <SettingsCard
                id="local-storage"
                title="Local storage"
                description="Disk usage for staged uploads and generated media on this server. Unused uploads are deleted automatically after 2 hours; cleanup here removes them immediately. Files live outside the database — back up the storage folder with it."
                action={<OwnerOnlyBadge />}
              >
                {storageError ? (
                  <p role="alert" className="text-[11px] leading-relaxed text-destructive">
                    Couldn&apos;t load storage usage.
                  </p>
                ) : storageInfo ? (
                  <>
                    <dl className="grid gap-3 sm:grid-cols-2">
                      <div>
                        <dt className="text-[11px] font-semibold">Storage driver</dt>
                        <dd className="mt-0.5 text-[12.5px] font-medium">
                          {STORAGE_DRIVER_LABELS[storageInfo.driver]}
                        </dd>
                      </div>
                      {storageInfo.totalBytes !== null ? (
                        <div>
                          <dt className="text-[11px] font-semibold">Disk usage</dt>
                          <dd className="mt-0.5 text-[12.5px] font-medium">
                            {formatStorageBytes(storageInfo.totalBytes)} total
                          </dd>
                          {storageInfo.areas.length ? (
                            <dd className="mt-0.5 text-[10.5px] text-muted-foreground">
                              {storageInfo.areas
                                .map(
                                  (area) =>
                                    `${area.name} ${formatStorageBytes(area.bytes)}`,
                                )
                                .join(", ")}
                            </dd>
                          ) : null}
                        </div>
                      ) : null}
                      <div>
                        <dt className="text-[11px] font-semibold">Tracked uploads</dt>
                        <dd className="mt-0.5 text-[12.5px] font-medium">
                          {storageInfo.trackedUploads}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[11px] font-semibold">Unused uploads</dt>
                        <dd className="mt-0.5 text-[12.5px] font-medium">
                          {storageInfo.reclaimable.count} file
                          {storageInfo.reclaimable.count === 1 ? "" : "s"}
                          {storageInfo.reclaimable.bytes !== null
                            ? ` · ${formatStorageBytes(storageInfo.reclaimable.bytes)} reclaimable`
                            : ""}
                        </dd>
                      </div>
                    </dl>
                    <div className="mt-4 flex justify-end">
                      <Button
                        type="button"
                        variant="destructive"
                        size="sm"
                        disabled={storageInfo.reclaimable.count === 0}
                        onClick={askStorageCleanup}
                      >
                        <Trash2 className="mr-1.5 size-3.5" aria-hidden />
                        Clean up unused uploads
                      </Button>
                    </div>
                  </>
                ) : (
                  <p className="text-[11px] text-muted-foreground">
                    Loading storage usage…
                  </p>
                )}
              </SettingsCard>
            ) : null}
          </div>
        )}

        {tab === "appearance" && (
          <div
            id="settings-panel-appearance"
            role="tabpanel"
            aria-labelledby="settings-tab-appearance"
            className="space-y-3"
          >
            <SettingsCard
              id="appearance"
              title="Appearance"
              description="Color combination for your account. Applies everywhere you sign in."
            >
              {prefsError && (
                <p className="mb-3 text-[11px] text-destructive">
                  Couldn&apos;t load your saved theme — showing the default until
                  it loads.
                </p>
              )}
              <div
                className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3"
                role="radiogroup"
                aria-label="Theme"
              >
                {THEMES.map((option) => {
                  const selected = option.id === theme;
                  return (
                    <button
                      key={option.id}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      disabled={savingTheme}
                      onClick={() => void changeTheme(option.id)}
                      className={`flex items-center gap-2.5 rounded-lg border px-3 py-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-60 ${
                        selected
                          ? "border-ring bg-brand-soft/60 ring-2 ring-ring/30"
                          : "border-border hover:bg-surface-2"
                      }`}
                    >
                      <span className="flex shrink-0 items-center -space-x-1">
                        <span
                          className="size-5 rounded-full border border-border"
                          style={{ background: option.background }}
                        />
                        <span
                          className="size-5 rounded-full border border-white/60"
                          style={{ background: option.brand }}
                        />
                        <span
                          className="size-5 rounded-full border border-white/60"
                          style={{ background: option.accent }}
                        />
                      </span>
                      <span className="min-w-0 flex-1 text-[12px] font-medium">
                        {option.label}
                      </span>
                      {selected && (
                        <Check
                          className="size-4 shrink-0 text-brand-accent"
                          aria-hidden
                        />
                      )}
                    </button>
                  );
                })}
              </div>
            </SettingsCard>
          </div>
        )}

        {tab === "ai" && (
          <div
            id="settings-panel-ai"
            role="tabpanel"
            aria-labelledby="settings-tab-ai"
            className="space-y-3"
          >
            <SettingsCard
              id="ai-model"
              title="AI model"
              description={
                isOwner
                  ? "Free OpenRouter model that writes drafts for this workspace."
                  : "Only workspace owners can change the model."
              }
              action={<OwnerOnlyBadge />}
            >
              <div className="flex flex-wrap items-center gap-2">
                <label className="sr-only" htmlFor="ai-model">
                  AI model
                </label>
                <select
                  id="ai-model"
                  value={model}
                  onChange={(event) => void changeModel(event.target.value)}
                  disabled={!isOwner || savingModel || !model}
                  className={inputClass}
                >
                  {TEXT_MODELS.map((option) => (
                    <option key={option.id} value={option.id}>
                      {option.label}
                    </option>
                  ))}
                </select>
                <SavingIndicator active={savingModel} />
              </div>
              <p className="mt-2 text-[10.5px] leading-relaxed text-muted-foreground">
                {TEXT_MODELS.find((option) => option.id === model)?.detail ??
                  "Served through OpenRouter's free tier."}
              </p>
            </SettingsCard>

            <SettingsCard
              id="text-to-speech"
              title="Text-to-speech"
              description={
                isOwner
                  ? "Choose the voice-over provider used by every composer in this workspace."
                  : "Only workspace owners can change the voice-over provider."
              }
              action={
                <>
                  <OwnerOnlyBadge />
                  <SavingIndicator active={savingTts} />
                </>
              }
            >
              <div
                className="grid gap-2"
                role="radiogroup"
                aria-label="Text-to-speech provider"
              >
                {TTS_PROVIDERS.map((provider) => {
                  const selected =
                    provider.id ===
                    (workspace?.ttsProvider ?? DEFAULT_TTS_PROVIDER);
                  // Each provider owns its settings: the active provider's
                  // block is always visible, and one whose switch was refused
                  // expands in place so its key field is reachable.
                  const expanded = selected || setupProvider === provider.id;
                  return (
                    <Fragment key={provider.id}>
                      <button
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        disabled={!isOwner || savingTts}
                        onClick={() => void changeTtsProvider(provider.id)}
                        className={cn(
                          "flex min-h-11 items-center gap-3 rounded-lg border px-3 py-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-60",
                          selected
                            ? "border-ring bg-brand-soft/60 ring-2 ring-ring/30"
                            : "border-border hover:bg-surface-2"
                        )}
                      >
                        <span className="min-w-0 flex-1">
                          <span className="block text-[12px] font-semibold">
                            {provider.label}
                          </span>
                          <span className="mt-0.5 block text-[10.5px] leading-relaxed text-muted-foreground">
                            {provider.detail}
                          </span>
                        </span>
                        <ToggleSwitch checked={selected} />
                      </button>
                      {provider.id === "assemblyai" && expanded && (
                        <div
                          role="group"
                          aria-label="AssemblyAI settings"
                          className="min-w-0"
                        >
                          {renderAssemblyAiSettings()}
                        </div>
                      )}
                      {provider.id === "elevenlabs" && expanded && (
                        <div
                          role="group"
                          aria-label="ElevenLabs settings"
                          className="min-w-0"
                        >
                          {renderElevenLabsSettings()}
                        </div>
                      )}
                    </Fragment>
                  );
                })}
              </div>
              <p className="mt-2 text-[10.5px] leading-relaxed text-muted-foreground">
                {!workspace
                  ? "Loading the saved provider…"
                  : workspace.ttsConfigured
                    ? `${TTS_PROVIDERS.find((provider) => provider.id === workspace.ttsProvider)?.label} is ready for voice-over generation.`
                    : workspace.ttsProvider === "azure"
                      ? "Azure Speech is selected. Add AZURE_SPEECH_KEY and AZURE_SPEECH_REGION to the server environment to enable it."
                      : workspace.ttsProvider === "elevenlabs"
                        ? "ElevenLabs is selected but no API key is saved."
                        : "AssemblyAI is selected but no API key is saved."}
              </p>
              <p className="mt-1 text-[10.5px] leading-relaxed text-muted-foreground">
                Provider changes apply to the next voice-over. Regenerate existing
                narration afterward. Talking avatars always use Azure Speech.
              </p>

              <p
                id="tts-settings-error"
                role="alert"
                className={cn(
                  "mt-3 text-[11px] text-destructive",
                  !ttsError && "hidden",
                )}
              >
                {ttsError}
              </p>
            </SettingsCard>

            <SettingsCard
              id="youtube-transcripts"
              title="YouTube transcripts"
              description={
                workspace?.youtubeTranscriptsEnabled
                  ? "Extract timestamped YouTube transcripts from Downloads. New extractions use one TranscriptAPI credit; saved transcripts are reused."
                  : "YouTube transcript extraction is currently disabled on this server."
              }
              action={
                <>
                  <OwnerOnlyBadge />
                  <SavingIndicator active={savingTranscript} />
                </>
              }
            >
              <form onSubmit={saveTranscriptApiKey} className="space-y-2">
                <label
                  htmlFor="transcript-api-key"
                  className="block text-[11px] font-semibold"
                >
                  TranscriptAPI key
                </label>
                <p
                  id="transcript-key-help"
                  className="text-[10.5px] leading-relaxed text-muted-foreground"
                >
                  The key is workspace-scoped, encrypted at rest, and never
                  returned to the browser. All members can extract transcripts;
                  only owners can change the key.
                </p>
                <div className="flex flex-wrap gap-2">
                  <input
                    id="transcript-api-key"
                    type="password"
                    autoComplete="off"
                    value={transcriptApiKey}
                    onChange={(event) => setTranscriptApiKey(event.target.value)}
                    disabled={!isOwner || savingTranscript}
                    aria-describedby="transcript-key-help transcript-settings-error"
                    maxLength={4096}
                    placeholder={
                      workspace?.transcriptApiKeyConfigured
                        ? "Enter a new key to replace the saved key"
                        : "Paste your TranscriptAPI key"
                    }
                    className={inputClass}
                  />
                  <Button
                    type="submit"
                    size="lg"
                    disabled={
                      !isOwner || savingTranscript || !transcriptApiKey.trim()
                    }
                  >
                    {savingTranscript ? "Saving…" : "Save key"}
                  </Button>
                </div>
                <StatusRow
                  action={
                    workspace?.transcriptApiKeyConfigured ? (
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        className="tap-target text-destructive hover:bg-destructive/10 hover:text-destructive"
                        aria-label="Remove TranscriptAPI key"
                        title="Remove TranscriptAPI key"
                        onClick={() =>
                          askDestructive(DESTRUCTIVE_ACTIONS["transcript-key"])
                        }
                        disabled={!isOwner || savingTranscript}
                      >
                        <Trash2 className="size-3.5" aria-hidden />
                      </Button>
                    ) : null
                  }
                >
                  {workspace?.transcriptApiKeyConfigured
                    ? "API key saved."
                    : "No TranscriptAPI key saved."}
                </StatusRow>
              </form>
              <p
                id="transcript-settings-error"
                role="alert"
                className={cn(
                  "mt-3 text-[11px] text-destructive",
                  !transcriptError && "hidden",
                )}
              >
                {transcriptError}
              </p>
            </SettingsCard>
          </div>
        )}

        {tab === "publishing" && (
          <div
            id="settings-panel-publishing"
            role="tabpanel"
            aria-labelledby="settings-tab-publishing"
            className="space-y-3"
          >
            <SettingsCard
              id="publishing"
              title="Publishing"
              description="The Facebook Page this workspace publishes to."
            >
              <div className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-surface-2 px-3 py-2.5">
                <span className="grid size-8 place-items-center rounded-md bg-facebook text-[11px] font-bold text-white">
                  f
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[12px] font-semibold">
                    {connection.loading
                      ? "Checking…"
                      : connection.connected
                        ? (connection.page?.name ?? "Facebook Page")
                        : "No Page connected"}
                  </p>
                  <p className="text-[10px] text-muted-foreground">
                    {connection.connected
                      ? "Ready to publish and schedule"
                      : "Connect a Page to publish"}
                  </p>
                </div>
                {connection.connected ? (
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className="tap-target text-destructive hover:bg-destructive/10 hover:text-destructive"
                    aria-label="Disconnect Facebook Page"
                    title="Disconnect Facebook Page"
                    onClick={() =>
                      askDestructive(DESTRUCTIVE_ACTIONS["facebook-page"])
                    }
                    disabled={connection.refreshing}
                  >
                    <Trash2 className="size-3.5" aria-hidden />
                  </Button>
                ) : (
                  <Button
                    type="button"
                    size="lg"
                    disabled={connection.loading}
                    onClick={connection.connect}
                  >
                    Connect
                  </Button>
                )}
              </div>
              <DefaultPagePicker connected={connection.connected} />
            </SettingsCard>

          </div>
        )}

        {/* Rendered outside the panels so the text-to-speech section keeps a
            single alert of its own. */}
        <DestructiveConfirmDialog
          action={destructive?.action ?? null}
          busy={destructive?.busy ?? false}
          error={destructive?.error ?? null}
          onCancel={closeDestructive}
          onConfirm={() => void confirmDestructive()}
        />
      </div>
    </AppFrame>
  );
}
