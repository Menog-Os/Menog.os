// NO CLOUD TTS. All synthesis is local. Text never appears in any log or event payload.

import { createRuntimeEvent } from "@menog-os/event-bus";
import type { EventBusApi } from "@menog-os/event-bus";
import type { PolicyEngineApi } from "@menog-os/policy-engine";

import {
  createSupertonicAdapter,
  SUPERTONIC_DEFAULTS,
  SupertonicAdapterError,
} from "./supertonic-adapter/index.ts";
import type {
  SupertonicAdapterConfig,
  SupertonicAdapterApi,
  SupertonicVoice,
  AudioFormat,
} from "./supertonic-adapter/index.ts";

import { createLocalVoiceRuntime } from "./local-voice-runtime/index.ts";
import type { LocalVoiceRuntimeApi, VoiceRuntimeState } from "./local-voice-runtime/index.ts";

import { createTtsPolicyLayer, hashText } from "./tts-policy-layer/index.ts";
import type { TtsPolicyDecision } from "./tts-policy-layer/index.ts";

import { createAudioEventStream } from "./audio-event-stream/index.ts";
import type { AudioEventStreamApi, AudioStreamResult, AudioChunk } from "./audio-event-stream/index.ts";

import { createRuntimeAudioCache, buildCacheKey } from "./runtime-audio-cache/index.ts";
import type { RuntimeAudioCacheApi, AudioCacheStats } from "./runtime-audio-cache/index.ts";

// Re-export sub-module types
export type { SupertonicVoice as VoiceRecord, AudioFormat, SupertonicAdapterConfig } from "./supertonic-adapter/index.ts";
export { SUPERTONIC_DEFAULTS, SupertonicAdapterError, SupertonicAdapterErrorCode } from "./supertonic-adapter/index.ts";
export type { VoiceRuntimeState } from "./local-voice-runtime/index.ts";
export type { TtsPolicyDecision } from "./tts-policy-layer/index.ts";
export { hashText, isLocalEndpoint } from "./tts-policy-layer/index.ts";
export type { AudioChunk, AudioStreamResult, AudioStreamDiagnostics } from "./audio-event-stream/index.ts";
export type { AudioCacheStats, AudioCacheEntry } from "./runtime-audio-cache/index.ts";
export { buildCacheKey } from "./runtime-audio-cache/index.ts";

// ── Event types ───────────────────────────────────────────────────────────────

export const TtsEventTypes = {
  TTS_STARTED: "tts.started",
  TTS_COMPLETED: "tts.completed",
  TTS_FAILED: "tts.failed",
  AUDIO_CACHE_UPDATED: "audio.cache.updated",
} as const;

// ── TTS health ────────────────────────────────────────────────────────────────

export type TtsHealthStatus = "UNKNOWN" | "HEALTHY" | "UNAVAILABLE" | "DEGRADED";

export interface TtsHealthState {
  readonly status: TtsHealthStatus;
  readonly latencyMs: number | null;
  readonly version: string | null;
  readonly checkedAt: number | null;
  readonly error: string | null;
}

// ── Runtime diagnostics ───────────────────────────────────────────────────────

export interface TtsDiagnostics {
  readonly health: TtsHealthState;
  readonly voiceCount: number;
  readonly cache: AudioCacheStats;
  readonly stream: ReturnType<AudioEventStreamApi["getDiagnostics"]>;
  readonly synthesisCount: number;
  readonly failureCount: number;
  readonly totalDurationMs: number;
  readonly baseUrl: string;
}

// ── Synthesis request / result ────────────────────────────────────────────────

export interface TtsSynthesisRequest {
  readonly agentId: string;
  readonly text: string;
  readonly voiceId?: string | null;
  readonly language?: string;
  readonly format?: AudioFormat;
  readonly speed?: number;
  readonly pitch?: number;
  readonly correlationId?: string;
  readonly bypassCache?: boolean;
}

export interface TtsSynthesisResult {
  readonly requestId: string;
  readonly audioBase64: string;
  readonly format: AudioFormat;
  readonly sampleRate: number;
  readonly durationMs: number;
  readonly voiceId: string;
  readonly fromCache: boolean;
  readonly textHash: string;
  readonly policyDecision: TtsPolicyDecision;
}

// ── Stream synthesis result ───────────────────────────────────────────────────

export interface TtsStreamSynthesisResult {
  readonly stream: AsyncGenerator<AudioChunk, AudioStreamResult, undefined>;
  readonly requestId: string;
  readonly voiceId: string;
  readonly format: AudioFormat;
  readonly policyDecision: TtsPolicyDecision;
  readonly fromCache: boolean;
  readonly textHash: string;
}

// ── Options / API ─────────────────────────────────────────────────────────────

export interface LocalTtsRuntimeOptions {
  bus: EventBusApi;
  policyEngine: PolicyEngineApi;
  baseUrl?: string;
  timeoutMs?: number;
  defaultFormat?: AudioFormat;
  cacheSize?: number;
  fetchImpl?: typeof fetch;
}

export interface LocalTtsRuntimeApi {
  boot(): Promise<void>;
  shutdown(): Promise<void>;

  // Synthesis
  synthesize(request: TtsSynthesisRequest): Promise<TtsSynthesisResult>;
  synthesizeStream(request: TtsSynthesisRequest): Promise<TtsStreamSynthesisResult>;

  // Voice management
  listVoices(): readonly SupertonicVoice[];
  getVoice(voiceId: string): SupertonicVoice | null;
  setDefaultVoice(voiceId: string): void;
  routeByLanguage(language: string): SupertonicVoice | null;
  getVoiceState(): VoiceRuntimeState;

  // Cache
  getCacheStats(): AudioCacheStats;
  clearCache(): void;

  // Diagnostics
  getHealth(): TtsHealthState;
  getDiagnostics(): TtsDiagnostics;

  // Internals exposed for daemon routes
  readonly adapter: SupertonicAdapterApi;
  readonly cache: RuntimeAudioCacheApi;
  readonly voiceRuntime: LocalVoiceRuntimeApi;
}

// ── Factory ───────────────────────────────────────────────────────────────────

export function createLocalTtsRuntime(options: LocalTtsRuntimeOptions): LocalTtsRuntimeApi {
  const { bus, policyEngine } = options;

  const adapterConfig: Partial<SupertonicAdapterConfig> = {
    baseUrl: options.baseUrl ?? SUPERTONIC_DEFAULTS.baseUrl,
    timeoutMs: options.timeoutMs ?? SUPERTONIC_DEFAULTS.timeoutMs,
    defaultFormat: options.defaultFormat ?? SUPERTONIC_DEFAULTS.defaultFormat,
  };

  const adapter = createSupertonicAdapter(adapterConfig, options.fetchImpl);
  const voiceRuntime = createLocalVoiceRuntime();
  const policyLayer = createTtsPolicyLayer(policyEngine);
  const audioStream = createAudioEventStream(bus);
  const cache = createRuntimeAudioCache(bus, options.cacheSize ?? 128);

  let health: TtsHealthState = {
    status: "UNKNOWN",
    latencyMs: null,
    version: null,
    checkedAt: null,
    error: null,
  };

  let synthesisCount = 0;
  let failureCount = 0;
  let totalDurationMs = 0;

  function emit(
    type: string,
    payload: Record<string, unknown>,
    priority: "low" | "normal" | "high" | "critical" = "normal",
    correlationId?: string,
  ): void {
    bus.publish(
      createRuntimeEvent({ type, source: "supertonic-adapter", priority, payload, correlationId }),
    ).catch(() => {});
  }

  async function refreshHealth(): Promise<void> {
    const probe = await adapter.probe();
    health = {
      status: probe.available ? "HEALTHY" : "UNAVAILABLE",
      latencyMs: probe.latencyMs,
      version: probe.version,
      checkedAt: Date.now(),
      error: probe.error,
    };
  }

  async function resolveAndSynthesize(
    request: TtsSynthesisRequest,
  ): Promise<{ synthesis: Awaited<ReturnType<typeof adapter["synthesize"]>>; voiceId: string; fromCache: boolean; textHash: string; policyDecision: TtsPolicyDecision }> {
    // 1. Enforce local-only endpoint
    policyLayer.assertLocalEndpoint(adapter.config.baseUrl);

    // 2. Resolve voice
    const voice = voiceRuntime.resolveVoice(request.voiceId) ??
      voiceRuntime.routeByLanguage(request.language ?? "en");

    if (!voice) {
      throw new SupertonicAdapterError("VOICE_NOT_FOUND", "No voice available for synthesis");
    }

    const voiceId = voice.id;
    const format = request.format ?? adapter.config.defaultFormat;
    const speed = request.speed ?? adapter.config.defaultSpeed;
    const pitch = request.pitch ?? adapter.config.defaultPitch;

    // 3. Policy gate — text hash used, text never passed to policy engine
    const policyDecision = policyLayer.evaluate({
      agentId: request.agentId,
      text: request.text,
      voiceId,
      language: voice.language,
      correlationId: request.correlationId,
    });

    if (policyDecision.verdict !== "ALLOW") {
      throw new Error(
        `TTS synthesis blocked by policy (${policyDecision.verdict}): ${policyDecision.reason}`,
      );
    }

    const textHash = policyDecision.textHash;

    // 4. Cache lookup
    const cacheKey = buildCacheKey(textHash, voiceId, format, speed);

    if (!request.bypassCache) {
      const cached = cache.get(cacheKey);
      if (cached) {
        return {
          synthesis: {
            requestId: cached.key,
            audioBase64: cached.audioBase64,
            format: cached.format,
            sampleRate: 22050,
            durationMs: cached.durationMs,
            characterCount: request.text.length,
          },
          voiceId,
          fromCache: true,
          textHash,
          policyDecision,
        };
      }
    }

    // 5. Synthesize
    const synthesis = await adapter.synthesize({
      text: request.text,
      voiceId,
      format,
      speed,
      pitch,
    });

    // 6. Store in cache (audio bytes stored, but key is hash-based — no raw text)
    const byteSize = Math.floor((synthesis.audioBase64.length * 3) / 4);
    cache.set(cacheKey, {
      textHash,
      voiceId,
      format,
      audioBase64: synthesis.audioBase64,
      byteSize,
      durationMs: synthesis.durationMs,
    });

    return { synthesis, voiceId, fromCache: false, textHash, policyDecision };
  }

  return {
    adapter,
    cache,
    voiceRuntime,

    async boot() {
      await refreshHealth();

      if (health.status === "HEALTHY") {
        try {
          const voices = await adapter.listVoices();
          voiceRuntime.loadVoices(voices);
        } catch {
          health = { ...health, status: "DEGRADED", error: "Voice catalog unavailable" };
        }
      }

      emit(
        "tts.runtime.booted",
        {
          status: health.status,
          voiceCount: voiceRuntime.listVoices().length,
          version: health.version,
          baseUrl: adapter.config.baseUrl,
        },
        "high",
      );
    },

    async shutdown() {
      health = { status: "UNKNOWN", latencyMs: null, version: null, checkedAt: null, error: null };
      emit("tts.runtime.shutdown", { baseUrl: adapter.config.baseUrl }, "normal");
    },

    async synthesize(request) {
      const startedAt = Date.now();

      emit(
        TtsEventTypes.TTS_STARTED,
        {
          agentId: request.agentId,
          voiceId: request.voiceId ?? null,
          language: request.language ?? null,
          format: request.format ?? adapter.config.defaultFormat,
          textLength: request.text.length,
          // text deliberately omitted
        },
        "normal",
        request.correlationId,
      );

      try {
        const { synthesis, voiceId, fromCache, textHash, policyDecision } =
          await resolveAndSynthesize(request);

        const durationMs = synthesis.durationMs;
        synthesisCount++;
        totalDurationMs += durationMs;

        emit(
          TtsEventTypes.TTS_COMPLETED,
          {
            requestId: synthesis.requestId,
            agentId: request.agentId,
            voiceId,
            format: synthesis.format,
            durationMs,
            byteSize: Math.floor((synthesis.audioBase64.length * 3) / 4),
            fromCache,
            textHash,
            textLength: request.text.length,
            elapsedMs: Date.now() - startedAt,
          },
          "normal",
          request.correlationId,
        );

        return {
          requestId: synthesis.requestId,
          audioBase64: synthesis.audioBase64,
          format: synthesis.format,
          sampleRate: synthesis.sampleRate,
          durationMs,
          voiceId,
          fromCache,
          textHash,
          policyDecision,
        };
      } catch (err) {
        failureCount++;

        emit(
          TtsEventTypes.TTS_FAILED,
          {
            agentId: request.agentId,
            voiceId: request.voiceId ?? null,
            textHash: hashText(request.text),
            textLength: request.text.length,
            error: err instanceof Error ? err.message : String(err),
            elapsedMs: Date.now() - startedAt,
          },
          "high",
          request.correlationId,
        );

        throw err;
      }
    },

    async synthesizeStream(request) {
      const { synthesis, voiceId, fromCache, textHash, policyDecision } =
        await resolveAndSynthesize(request);

      const stream = audioStream.emit(synthesis, {
        voiceId,
        textHash,
        textLength: request.text.length,
        correlationId: request.correlationId,
      });

      return {
        stream,
        requestId: synthesis.requestId,
        voiceId,
        format: synthesis.format,
        policyDecision,
        fromCache,
        textHash,
      };
    },

    listVoices() {
      return voiceRuntime.listVoices();
    },

    getVoice(voiceId) {
      return voiceRuntime.getVoice(voiceId);
    },

    setDefaultVoice(voiceId) {
      voiceRuntime.setDefaultVoice(voiceId);
    },

    routeByLanguage(language) {
      return voiceRuntime.routeByLanguage(language);
    },

    getVoiceState() {
      return voiceRuntime.getState();
    },

    getCacheStats() {
      return cache.getStats();
    },

    clearCache() {
      cache.clear();
    },

    getHealth() {
      return health;
    },

    getDiagnostics() {
      return {
        health,
        voiceCount: voiceRuntime.listVoices().length,
        cache: cache.getStats(),
        stream: audioStream.getDiagnostics(),
        synthesisCount,
        failureCount,
        totalDurationMs,
        baseUrl: adapter.config.baseUrl,
      };
    },
  };
}
