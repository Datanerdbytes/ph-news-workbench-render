"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { VoiceOverAudio } from "@/components/compose/voice-over-panel";
import {
  DEFAULT_TTS_PROVIDER,
  defaultVoiceForProvider,
  isTtsProviderId,
  isVoiceForProvider,
  providerSupportsLanguage,
  providerSupportsSpeed,
  providerSupportsWordBoundaries,
  readAssemblyAiVoiceIds,
  readElevenLabsVoiceIds,
  voicesForProvider,
  type TtsProviderId,
} from "@/lib/tts/providers";
import { MAX_TTS_CHARACTERS, normalizeSpeechText } from "@/lib/tts/text";
import {
  normalizeTtsWordBoundaries,
  type TtsWordBoundary,
} from "@/lib/tts/boundaries";

type TtsNarrationOptions = {
  hasMedia: boolean;
  mediaKind?: "video" | "photos";
  disabled?: boolean;
  /** A dedicated text-to-speech surface starts enabled instead of using a toggle. */
  initiallyEnabled?: boolean;
  /** Standalone speech generation does not need footage attached. */
  requiresMedia?: boolean;
  /** Reels need recording support to bake narration; an MP3 preview does not. */
  requiresRecordingSupport?: boolean;
  /** Disable word timings when the audio will not be used for subtitles. */
  includeWordBoundaries?: boolean;
};

function supportsNarratedReel() {
  return (
    typeof AudioContext !== "undefined" &&
    typeof MediaRecorder !== "undefined" &&
    typeof HTMLCanvasElement !== "undefined"
  );
}

const subscribeBrowserSupport = () => () => {};
const serverBrowserSupport = () => false;

export function useTtsNarration({
  hasMedia,
  mediaKind = "video",
  disabled = false,
  initiallyEnabled = false,
  requiresMedia = true,
  requiresRecordingSupport = true,
  includeWordBoundaries = true,
}: TtsNarrationOptions) {
  const [enabled, setEnabledState] = useState(initiallyEnabled);
  const [text, setText] = useState("");
  const [language, setLanguageState] = useState<"en" | "tl">("en");
  const [provider, setProvider] = useState<TtsProviderId>(DEFAULT_TTS_PROVIDER);
  const [providerConfigured, setProviderConfigured] = useState(false);
  const [providerLoading, setProviderLoading] = useState(true);
  const [providerRefreshing, setProviderRefreshing] = useState(false);
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [settingsError, setSettingsError] = useState("");
  const [clonedVoiceIds, setClonedVoiceIds] = useState<string[]>([]);
  const [elevenLabsVoiceIds, setElevenLabsVoiceIds] = useState<string[]>([]);
  const [voiceId, setVoiceIdState] = useState(() =>
    defaultVoiceForProvider(DEFAULT_TTS_PROVIDER, "en"),
  );
  const [speed, setSpeed] = useState(1);
  const [originalVolume, setOriginalVolume] = useState(0.25);
  const [audio, setAudio] = useState<VoiceOverAudio | null>(null);
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState("");

  const browserSupported = useSyncExternalStore(
    subscribeBrowserSupport,
    () => !requiresRecordingSupport || supportsNarratedReel(),
    serverBrowserSupport,
  );

  const settingsLoadedRef = useRef(false);
  const settingsRequestId = useRef(0);
  const generation = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const audioUrlRef = useRef<string | null>(null);
  const languageRef = useRef(language);

  const normalizedText = useMemo(() => normalizeSpeechText(text), [text]);
  const effectiveSpeed = providerSupportsSpeed(provider, voiceId) ? speed : 1;
  const textTooLong = normalizedText.length > MAX_TTS_CHARACTERS;
  const languageSupported = providerSupportsLanguage(provider, language);
  const settingsAvailable =
    settingsLoaded &&
    !providerLoading &&
    !settingsError &&
    providerConfigured &&
    languageSupported;
  const stale = Boolean(
    audio &&
      (audio.text !== normalizedText ||
        audio.provider !== provider ||
        audio.voiceId !== voiceId ||
        audio.language !== language ||
        audio.speed !== effectiveSpeed),
  );
  const ready = Boolean(
    enabled &&
      (!requiresMedia || hasMedia) &&
      audio &&
      settingsAvailable &&
      !stale &&
      !generating &&
      browserSupported,
  );

  useEffect(() => {
    languageRef.current = language;
  }, [language]);

  useEffect(() => {
    let active = true;
    async function loadSettings() {
      const requestId = ++settingsRequestId.current;
      if (!settingsLoadedRef.current) setProviderLoading(true);
      else setProviderRefreshing(true);
      setSettingsError("");
      try {
        const response = await fetch("/api/workspace", { cache: "no-store" });
        if (!response.ok) {
          throw new Error("Could not load the saved voice-over provider.");
        }
        const data = await response.json();
        if (!active || requestId !== settingsRequestId.current) return;
        const nextProvider = isTtsProviderId(data.ttsProvider)
          ? data.ttsProvider
          : DEFAULT_TTS_PROVIDER;
        const nextVoiceIds = readAssemblyAiVoiceIds(data.assemblyAiVoiceIds);
        const nextElevenLabsVoiceIds = readElevenLabsVoiceIds(
          data.elevenLabsVoiceIds,
        );
        setProvider(nextProvider);
        setProviderConfigured(data.ttsConfigured === true);
        setClonedVoiceIds(nextVoiceIds);
        setElevenLabsVoiceIds(nextElevenLabsVoiceIds);
        setVoiceIdState((current) =>
          isVoiceForProvider(current, nextProvider, nextVoiceIds, nextElevenLabsVoiceIds)
            ? current
            : defaultVoiceForProvider(nextProvider, languageRef.current),
        );
        settingsLoadedRef.current = true;
        setSettingsLoaded(true);
      } catch {
        if (active && requestId === settingsRequestId.current) {
          setSettingsError(
            "Could not load the saved voice-over provider. Reopen Settings and try again.",
          );
        }
      } finally {
        if (active && requestId === settingsRequestId.current) {
          setProviderLoading(false);
          setProviderRefreshing(false);
        }
      }
    }
    const refreshOnFocus = () => void loadSettings();
    void loadSettings();
    window.addEventListener("focus", refreshOnFocus);
    return () => {
      active = false;
      window.removeEventListener("focus", refreshOnFocus);
    };
  }, []);

  useEffect(
    () => () => {
      generation.current += 1;
      abortRef.current?.abort();
      if (audioUrlRef.current) URL.revokeObjectURL(audioUrlRef.current);
      audioUrlRef.current = null;
    },
    [],
  );

  const setLanguage = useCallback((next: "en" | "tl") => {
    languageRef.current = next;
    setLanguageState(next);
    setVoiceIdState(defaultVoiceForProvider(provider, next));
  }, [provider]);

  const setVoiceId = useCallback(
    (next: string) => {
      setVoiceIdState(next);
      const voice = voicesForProvider(
        provider,
        clonedVoiceIds,
        elevenLabsVoiceIds,
      ).find(
        (candidate) => candidate.id === next,
      );
      if (voice && voice.language !== languageRef.current) {
        languageRef.current = voice.language;
        setLanguageState(voice.language);
      }
    },
    [provider, clonedVoiceIds, elevenLabsVoiceIds],
  );

  const cancel = useCallback(() => {
    generation.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    setGenerating(false);
    setError("");
  }, []);

  const remove = useCallback(() => {
    cancel();
    if (audioUrlRef.current) URL.revokeObjectURL(audioUrlRef.current);
    audioUrlRef.current = null;
    setAudio(null);
  }, [cancel]);

  const setEnabled = useCallback(
    (next: boolean) => {
      if (!next) remove();
      setEnabledState(next);
    },
    [remove],
  );

  const reset = useCallback(() => {
    remove();
    setEnabledState(false);
    setText("");
  }, [remove]);

  const setDuration = useCallback((duration: number) => {
    setAudio((current) => (current ? { ...current, duration } : current));
  }, []);

  const validationError = requiresRecordingSupport && !browserSupported
    ? "This browser cannot record narrated reels. Use a browser with AudioContext, Canvas, and MediaRecorder support."
    : textTooLong
      ? `Narration is limited to ${MAX_TTS_CHARACTERS} characters.`
      : "";

  const unavailableReason = !enabled
    ? undefined
    : providerLoading
      ? "Loading the saved voice-over provider"
      : settingsError
        ? settingsError
        : !providerConfigured
          ? "Configure the voice-over provider in Settings"
          : !languageSupported
            ? "AssemblyAI supports English only; choose Azure Speech for Filipino or Tagalog"
            : requiresRecordingSupport && !browserSupported
              ? "This browser cannot record narrated reels"
              : requiresMedia && !hasMedia
                ? mediaKind === "photos"
                  ? "Add at least one photo for the voice-over"
                  : "Choose a video for the voice-over"
                : !normalizedText
                  ? "Write a narration script"
                  : textTooLong
                    ? `Narration is limited to ${MAX_TTS_CHARACTERS} characters`
                    : generating
                      ? "Wait for the voice-over to finish generating"
                      : !audio
                        ? "Generate the voice-over before publishing"
                        : stale
                          ? "Regenerate the voice-over for the updated script or settings"
                          : undefined;

  const canGenerate = Boolean(
    enabled &&
      !disabled &&
      !generating &&
      !validationError &&
      normalizedText &&
      (!requiresMedia || hasMedia) &&
      settingsAvailable,
  );

  const generate = useCallback(async () => {
    if (!canGenerate) return;
    const requestId = ++generation.current;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const requestProvider = provider;
    const requestVoiceId = voiceId;
    const requestLanguage = language;
    const requestSpeed = effectiveSpeed;
    const requestText = normalizedText;
    setGenerating(true);
    setError("");
    try {
      const response = await fetch("/api/tts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: requestText,
          voiceId: requestVoiceId,
          speed: requestSpeed,
          language: requestLanguage,
          includeWordBoundaries:
            includeWordBoundaries &&
            providerSupportsWordBoundaries(requestProvider, requestVoiceId),
        }),
        signal: controller.signal,
      });
      if (!response.ok) {
        const data = await response.json().catch(() => null);
        throw new Error(
          data?.error ?? "The voice-over could not be generated. Please try again.",
        );
      }
      if (requestId !== generation.current) return;
      const responseProvider = response.headers?.get("X-TTS-Provider");
      const responseVoice = response.headers?.get("X-TTS-Voice");
      if (
        (responseProvider && responseProvider !== requestProvider) ||
        (responseVoice && responseVoice !== requestVoiceId)
      ) {
        throw new Error(
          "Voice-over settings changed while generating. Regenerate the voice-over.",
        );
      }
      let blob: Blob;
      let wordBoundaries: TtsWordBoundary[] | undefined;
      if (response.headers.get("Content-Type")?.includes("multipart/form-data")) {
        const formData = await response.formData();
        const audio = formData.get("audio");
        const metadata = formData.get("metadata");
        if (!(audio instanceof Blob) || typeof metadata !== "string") {
          throw new Error("The speech service returned an invalid audio response.");
        }
        let parsed: { wordBoundaries?: unknown };
        try {
          parsed = JSON.parse(metadata) as { wordBoundaries?: unknown };
        } catch {
          throw new Error("The speech service returned invalid audio metadata.");
        }
        wordBoundaries = normalizeTtsWordBoundaries(parsed.wordBoundaries);
        blob = audio;
      } else {
        blob = await response.blob();
      }
      if (!blob.size) {
        throw new Error("The speech service returned no audio. Please try again.");
      }
      if (requestId !== generation.current) return;
      const url = URL.createObjectURL(blob);
      if (audioUrlRef.current) URL.revokeObjectURL(audioUrlRef.current);
      audioUrlRef.current = url;
      setAudio({
        blob,
        url,
        text: requestText,
        voiceId: requestVoiceId,
        provider: requestProvider,
        language: requestLanguage,
        speed: requestSpeed,
        duration: 0,
        wordBoundaries,
      });
    } catch (caught) {
      if (caught instanceof Error && caught.name === "AbortError") return;
      if (requestId === generation.current) {
        setError(
          caught instanceof Error
            ? caught.message
            : "The voice-over could not be generated.",
        );
      }
    } finally {
      if (requestId === generation.current) {
        abortRef.current = null;
        setGenerating(false);
      }
    }
  }, [
    canGenerate,
    effectiveSpeed,
    includeWordBoundaries,
    language,
    normalizedText,
    provider,
    voiceId,
  ]);

  return {
    enabled,
    setEnabled,
    text,
    setText,
    normalizedText,
    textTooLong,
    language,
    setLanguage,
    provider,
    providerConfigured,
    providerLoading,
    providerRefreshing,
    settingsLoaded,
    settingsError,
    clonedVoiceIds,
    elevenLabsVoiceIds,
    voiceId,
    setVoiceId,
    speed,
    setSpeed,
    effectiveSpeed,
    originalVolume,
    setOriginalVolume,
    audio,
    generating,
    error,
    stale,
    ready,
    hasMedia,
    browserSupported,
    validationError,
    unavailableReason,
    canGenerate,
    generate,
    cancel,
    remove,
    reset,
    setDuration,
  };
}

export type TtsNarrationController = ReturnType<typeof useTtsNarration>;
