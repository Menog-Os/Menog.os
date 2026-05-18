import type { SupertonicVoice } from "../supertonic-adapter/index.ts";

// ── Voice record ──────────────────────────────────────────────────────────────

export type { SupertonicVoice as VoiceRecord };

// ── Voice runtime state ───────────────────────────────────────────────────────

export interface VoiceRuntimeState {
  readonly voices: readonly SupertonicVoice[];
  readonly defaultVoiceId: string | null;
  readonly activeVoiceId: string | null;
  readonly discoveredAt: number | null;
}

// ── Language routing table ────────────────────────────────────────────────────
// Maps BCP-47 language tags (and prefixes) to preferred voice IDs.

export type LanguageVoiceMap = Map<string, string>;

// ── API ───────────────────────────────────────────────────────────────────────

export interface LocalVoiceRuntimeApi {
  loadVoices(voices: readonly SupertonicVoice[]): void;
  getVoice(voiceId: string): SupertonicVoice | null;
  listVoices(): readonly SupertonicVoice[];
  listByLanguage(language: string): readonly SupertonicVoice[];
  routeByLanguage(language: string): SupertonicVoice | null;
  setDefaultVoice(voiceId: string): void;
  getDefaultVoice(): SupertonicVoice | null;
  setActiveVoice(voiceId: string): void;
  getActiveVoice(): SupertonicVoice | null;
  resolveVoice(voiceId?: string | null): SupertonicVoice | null;
  mapLanguage(language: string, voiceId: string): void;
  getState(): VoiceRuntimeState;
}

// ── Language prefix matching ──────────────────────────────────────────────────
// Matches "en-US" against "en-US", then "en", then "*"

function matchLanguage(
  language: string,
  voices: readonly SupertonicVoice[],
  langMap: LanguageVoiceMap,
  voiceIndex: Map<string, SupertonicVoice>,
): SupertonicVoice | null {
  const candidates = [language, language.split("-")[0] ?? "", "*"];

  for (const candidate of candidates) {
    const mapped = langMap.get(candidate);
    if (mapped) {
      const voice = voiceIndex.get(mapped);
      if (voice) return voice;
    }
  }

  // Fallback: first voice whose language matches (prefix)
  const langPrefix = language.split("-")[0]?.toLowerCase() ?? "";
  return (
    voices.find((v) => v.language.toLowerCase().startsWith(langPrefix)) ??
    voices[0] ??
    null
  );
}

// ── Factory ───────────────────────────────────────────────────────────────────

export function createLocalVoiceRuntime(): LocalVoiceRuntimeApi {
  let voices: SupertonicVoice[] = [];
  let voiceIndex = new Map<string, SupertonicVoice>();
  let defaultVoiceId: string | null = null;
  let activeVoiceId: string | null = null;
  let discoveredAt: number | null = null;
  const langMap: LanguageVoiceMap = new Map();

  return {
    loadVoices(newVoices) {
      voices = [...newVoices];
      voiceIndex = new Map(newVoices.map((v) => [v.id, v]));
      discoveredAt = Date.now();

      // Auto-set default to first voice if not yet configured
      if (!defaultVoiceId && voices.length > 0) {
        defaultVoiceId = voices[0]!.id;
      }
    },

    getVoice(voiceId) {
      return voiceIndex.get(voiceId) ?? null;
    },

    listVoices() {
      return voices;
    },

    listByLanguage(language) {
      const prefix = language.split("-")[0]?.toLowerCase() ?? "";
      return voices.filter((v) => v.language.toLowerCase().startsWith(prefix));
    },

    routeByLanguage(language) {
      return matchLanguage(language, voices, langMap, voiceIndex);
    },

    setDefaultVoice(voiceId) {
      if (!voiceIndex.has(voiceId)) return;
      defaultVoiceId = voiceId;
    },

    getDefaultVoice() {
      return defaultVoiceId ? (voiceIndex.get(defaultVoiceId) ?? null) : (voices[0] ?? null);
    },

    setActiveVoice(voiceId) {
      if (!voiceIndex.has(voiceId)) return;
      activeVoiceId = voiceId;
    },

    getActiveVoice() {
      return activeVoiceId ? (voiceIndex.get(activeVoiceId) ?? null) : null;
    },

    resolveVoice(voiceId) {
      if (voiceId) return voiceIndex.get(voiceId) ?? null;
      if (activeVoiceId) return voiceIndex.get(activeVoiceId) ?? null;
      if (defaultVoiceId) return voiceIndex.get(defaultVoiceId) ?? null;
      return voices[0] ?? null;
    },

    mapLanguage(language, voiceId) {
      langMap.set(language, voiceId);
    },

    getState() {
      return { voices, defaultVoiceId, activeVoiceId, discoveredAt };
    },
  };
}
