import {
  defaultVoiceForLanguage,
  TTS_VOICES,
} from "./voices";

export const TTS_PROVIDERS = [
  {
    id: "azure",
    label: "Azure Speech",
    detail: "English and Filipino voices with adjustable speaking speed.",
  },
  {
    id: "assemblyai",
    label: "AssemblyAI",
    detail: "English and cloned voices at natural speed. Filipino is not supported.",
  },
  {
    id: "elevenlabs",
    label: "ElevenLabs",
    detail: "Premade and custom voice IDs in English and Filipino at natural speed.",
  },
] as const;

export type TtsProviderId = (typeof TTS_PROVIDERS)[number]["id"];

export const DEFAULT_TTS_PROVIDER: TtsProviderId = "azure";

export type SpeechVoice = {
  readonly id: string;
  readonly locale: string;
  readonly language: "en" | "tl";
  readonly label: string;
  readonly name: string;
  readonly gender: string;
  readonly cloned?: boolean;
  readonly supportsSpeed?: boolean;
  readonly supportsWordBoundaries?: boolean;
};

export const MAX_ASSEMBLYAI_CLONED_VOICES = 20;
export const MAX_ASSEMBLYAI_VOICE_ID_LENGTH = 64;

export const ASSEMBLYAI_TTS_VOICES = [
  {
    id: "aai-kyla",
    locale: "en-US",
    language: "en",
    label: "English (US)",
    name: "Kyla",
    gender: "Female",
  },
  {
    id: "aai-aaliyah",
    locale: "en-US",
    language: "en",
    label: "English (US)",
    name: "Aaliyah",
    gender: "Female",
  },
  {
    id: "aai-peter",
    locale: "en-US",
    language: "en",
    label: "English (US)",
    name: "Peter",
    gender: "Male",
  },
  {
    id: "aai-titus",
    locale: "en-US",
    language: "en",
    label: "English (US)",
    name: "Titus",
    gender: "Male",
  },
] as const satisfies readonly SpeechVoice[];

export function normalizeVoiceIdList(
  value: unknown,
  limits: { max: number; maxLength: number },
): string[] | null {
  if (!Array.isArray(value) || value.length > limits.max) {
    return null;
  }

  const ids: string[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== "string") return null;
    const id = entry.trim();
    if (
      !id ||
      id.length > limits.maxLength ||
      /[\s\u0000-\u001f\u007f]/.test(id)
    ) {
      return null;
    }
    const key = id.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    ids.push(id);
  }
  return ids;
}

function readVoiceIdList(
  value: unknown,
  normalize: (parsed: unknown) => string[] | null,
): string[] {
  let parsed = value;
  if (typeof parsed === "string") {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      return [];
    }
  }
  return normalize(parsed) ?? [];
}

export function normalizeAssemblyAiVoiceIds(value: unknown): string[] | null {
  return normalizeVoiceIdList(value, {
    max: MAX_ASSEMBLYAI_CLONED_VOICES,
    maxLength: MAX_ASSEMBLYAI_VOICE_ID_LENGTH,
  });
}

export function readAssemblyAiVoiceIds(value: unknown): string[] {
  return readVoiceIdList(value, normalizeAssemblyAiVoiceIds);
}

export const MAX_ELEVENLABS_VOICES = 20;
export const MAX_ELEVENLABS_VOICE_ID_LENGTH = 64;

// ElevenLabs Infinity voice IDs. The original premade/Default IDs this list
// used (Rachel, Adam, Bella, Josh) are deprecated — Default voices are
// unavailable on accounts created after March 2026 and all expire 2026-12-31
// (see https://help.elevenlabs.io/hc/en-us/articles/26942950589969).
export const ELEVENLABS_TTS_VOICES = [
  {
    id: "OZ0L6eISlOejga3XjDFt",
    locale: "en-US",
    language: "en",
    label: "English (US)",
    name: "Talia",
    gender: "Female",
  },
  {
    id: "WQP7cQUF5aAS6Axh5yaa",
    locale: "en-US",
    language: "en",
    label: "English (US)",
    name: "Elara",
    gender: "Female",
  },
  {
    id: "gOupLcAkjEnguROwi4oS",
    locale: "en-US",
    language: "en",
    label: "English (US)",
    name: "Darian",
    gender: "Male",
  },
  {
    id: "fnYMz3F5gMEDGMWcH1ex",
    locale: "en-US",
    language: "en",
    label: "English (US)",
    name: "Finley",
    gender: "Male",
  },
] as const satisfies readonly SpeechVoice[];

export function normalizeElevenLabsVoiceIds(value: unknown): string[] | null {
  return normalizeVoiceIdList(value, {
    max: MAX_ELEVENLABS_VOICES,
    maxLength: MAX_ELEVENLABS_VOICE_ID_LENGTH,
  });
}

export function readElevenLabsVoiceIds(value: unknown): string[] {
  return readVoiceIdList(value, normalizeElevenLabsVoiceIds);
}

export function isTtsProviderId(value: unknown): value is TtsProviderId {
  return TTS_PROVIDERS.some((provider) => provider.id === value);
}

export function ttsProviderLabel(value: TtsProviderId): string {
  return TTS_PROVIDERS.find((provider) => provider.id === value)?.label ?? value;
}

export function voicesForProvider(
  provider: TtsProviderId,
  assemblyAiVoiceIds: readonly string[] = [],
  elevenLabsVoiceIds: readonly string[] = [],
): readonly SpeechVoice[] {
  if (provider === "assemblyai") {
    const builtInIds = new Set(
      ASSEMBLYAI_TTS_VOICES.map((voice) => voice.id.toLowerCase()),
    );
    const clonedIds = (normalizeAssemblyAiVoiceIds(assemblyAiVoiceIds) ?? []).filter(
      (id) => !builtInIds.has(id.toLowerCase()),
    );
    return [
      ...ASSEMBLYAI_TTS_VOICES,
      ...clonedIds.map((id) => ({
        id,
        locale: "en-US",
        language: "en" as const,
        label: "Cloned",
        name: id,
        gender: "Custom",
        cloned: true,
      })),
    ];
  }
  if (provider === "elevenlabs") {
    const builtInIds = new Set(
      ELEVENLABS_TTS_VOICES.map((voice) => voice.id.toLowerCase()),
    );
    const customIds = (normalizeElevenLabsVoiceIds(elevenLabsVoiceIds) ?? []).filter(
      (id) => !builtInIds.has(id.toLowerCase()),
    );
    return [
      ...ELEVENLABS_TTS_VOICES,
      ...customIds.map((id) => ({
        id,
        locale: "en-US",
        language: "en" as const,
        label: "Custom",
        name: id,
        gender: "Custom",
        cloned: true,
      })),
    ];
  }
  return TTS_VOICES;
}

export function isVoiceForProvider(
  value: unknown,
  provider: TtsProviderId,
  assemblyAiVoiceIds: readonly string[] = [],
  elevenLabsVoiceIds: readonly string[] = [],
): value is string {
  return voicesForProvider(provider, assemblyAiVoiceIds, elevenLabsVoiceIds).some(
    (voice) => voice.id === value,
  );
}

export function defaultVoiceForProvider(
  provider: TtsProviderId,
  language: "en" | "tl" = "en",
): string {
  if (provider === "assemblyai") return ASSEMBLYAI_TTS_VOICES[0].id;
  if (provider === "elevenlabs") return ELEVENLABS_TTS_VOICES[0].id;
  return defaultVoiceForLanguage(language);
}

export function providerSupportsLanguage(
  provider: TtsProviderId,
  language: "en" | "tl",
): boolean {
  return provider === "azure" || provider === "elevenlabs" || language === "en";
}

export function providerSupportsSpeed(
  provider: TtsProviderId,
  voiceId?: string,
): boolean {
  if (provider !== "azure") return false;
  const voice = TTS_VOICES.find((entry) => entry.id === voiceId);
  return !voice || !("supportsSpeed" in voice) || voice.supportsSpeed;
}

export function providerSupportsWordBoundaries(
  provider: TtsProviderId,
  voiceId?: string,
): boolean {
  if (provider === "elevenlabs") return true;
  if (provider !== "azure") return false;
  const voice = TTS_VOICES.find((entry) => entry.id === voiceId);
  // No catalog voice opts out any more (Dragon HD included — verified to
  // emit SDK word boundaries); the flag stays honored if one ever does.
  const flag = (
    voice as { supportsWordBoundaries?: unknown } | undefined
  )?.supportsWordBoundaries;
  return flag !== false;
}
