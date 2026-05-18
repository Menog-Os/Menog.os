// Supertonic is a local-only TTS server. No cloud fallback, no remote endpoints.

import { createId } from "@menog-os/shared-types";

// ── Wire format types (Supertonic HTTP API) ───────────────────────────────────

export interface SupertonicVoice {
  readonly id: string;
  readonly name: string;
  readonly language: string;
  readonly gender: "male" | "female" | "neutral";
  readonly sampleRate: number;
  readonly description: string;
}

export type AudioFormat = "wav" | "mp3" | "ogg" | "pcm";

export interface SupertonicSynthesisRequest {
  readonly text: string;
  readonly voiceId: string;
  readonly format: AudioFormat;
  readonly speed: number;
  readonly pitch: number;
}

export interface SupertonicSynthesisResponse {
  readonly requestId: string;
  readonly audioBase64: string;
  readonly format: AudioFormat;
  readonly sampleRate: number;
  readonly durationMs: number;
  readonly characterCount: number;
}

// ── Errors ────────────────────────────────────────────────────────────────────

export class SupertonicAdapterError extends Error {
  readonly code: SupertonicAdapterErrorCode;

  constructor(code: SupertonicAdapterErrorCode, message: string) {
    super(message);
    this.name = "SupertonicAdapterError";
    this.code = code;
  }
}

export const SupertonicAdapterErrorCode = {
  SERVER_UNAVAILABLE: "SERVER_UNAVAILABLE",
  SYNTHESIS_FAILED: "SYNTHESIS_FAILED",
  VOICE_NOT_FOUND: "VOICE_NOT_FOUND",
  INVALID_REQUEST: "INVALID_REQUEST",
  TIMEOUT: "TIMEOUT",
} as const;

export type SupertonicAdapterErrorCode =
  (typeof SupertonicAdapterErrorCode)[keyof typeof SupertonicAdapterErrorCode];

// ── Health probe result ───────────────────────────────────────────────────────

export interface SupertonicHealthProbe {
  readonly available: boolean;
  readonly latencyMs: number;
  readonly version: string | null;
  readonly error: string | null;
}

// ── Config ────────────────────────────────────────────────────────────────────

export interface SupertonicAdapterConfig {
  readonly baseUrl: string;
  readonly timeoutMs: number;
  readonly defaultFormat: AudioFormat;
  readonly defaultSpeed: number;
  readonly defaultPitch: number;
}

export const SUPERTONIC_DEFAULTS: SupertonicAdapterConfig = {
  baseUrl: "http://localhost:9200",
  timeoutMs: 30_000,
  defaultFormat: "wav",
  defaultSpeed: 1.0,
  defaultPitch: 1.0,
};

// ── API ───────────────────────────────────────────────────────────────────────

export interface SupertonicAdapterApi {
  probe(): Promise<SupertonicHealthProbe>;
  listVoices(): Promise<readonly SupertonicVoice[]>;
  synthesize(request: SupertonicSynthesisRequest): Promise<SupertonicSynthesisResponse>;
  readonly config: SupertonicAdapterConfig;
}

// ── Factory ───────────────────────────────────────────────────────────────────

export function createSupertonicAdapter(
  config: Partial<SupertonicAdapterConfig> = {},
  fetchImpl: typeof fetch = globalThis.fetch,
): SupertonicAdapterApi {
  const cfg: SupertonicAdapterConfig = { ...SUPERTONIC_DEFAULTS, ...config };

  async function fetchWithTimeout(
    url: string,
    init: RequestInit,
    timeoutMs: number,
  ): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetchImpl(url, { ...init, signal: controller.signal });
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") {
        throw new SupertonicAdapterError("TIMEOUT", `Request timed out after ${timeoutMs}ms`);
      }
      throw new SupertonicAdapterError("SERVER_UNAVAILABLE", `Network error: ${String(err)}`);
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    config: cfg,

    async probe() {
      const start = Date.now();
      try {
        const res = await fetchWithTimeout(
          `${cfg.baseUrl}/health`,
          {},
          Math.min(cfg.timeoutMs, 5_000),
        );
        const latencyMs = Date.now() - start;

        if (!res.ok) {
          return { available: false, latencyMs, version: null, error: `HTTP ${res.status}` };
        }

        const body = (await res.json().catch(() => ({}))) as { status?: string; version?: string };
        const available = body.status === "ok";
        return { available, latencyMs, version: body.version ?? null, error: null };
      } catch (err) {
        return {
          available: false,
          latencyMs: Date.now() - start,
          version: null,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },

    async listVoices() {
      const res = await fetchWithTimeout(
        `${cfg.baseUrl}/voices`,
        {},
        Math.min(cfg.timeoutMs, 10_000),
      );

      if (!res.ok) {
        throw new SupertonicAdapterError("SERVER_UNAVAILABLE", `Failed to list voices: HTTP ${res.status}`);
      }

      const body = (await res.json()) as {
        voices?: Array<{
          id: string;
          name: string;
          language: string;
          gender?: string;
          sample_rate?: number;
          description?: string;
        }>;
      };

      return (body.voices ?? []).map((v) => ({
        id: v.id,
        name: v.name,
        language: v.language,
        gender: (v.gender === "male" || v.gender === "female" ? v.gender : "neutral") as SupertonicVoice["gender"],
        sampleRate: v.sample_rate ?? 22050,
        description: v.description ?? "",
      }));
    },

    async synthesize(request) {
      if (!request.text.trim()) {
        throw new SupertonicAdapterError("INVALID_REQUEST", "Text must not be empty");
      }

      const requestId = createId("tts");

      const body = {
        text: request.text,
        voice_id: request.voiceId,
        format: request.format,
        speed: request.speed,
        pitch: request.pitch,
      };

      const res = await fetchWithTimeout(
        `${cfg.baseUrl}/synthesize`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        },
        cfg.timeoutMs,
      );

      if (res.status === 404) {
        throw new SupertonicAdapterError("VOICE_NOT_FOUND", `Voice ${request.voiceId} not found`);
      }

      if (!res.ok) {
        let detail = "";
        try { detail = await res.text(); } catch { /* ignore */ }
        throw new SupertonicAdapterError("SYNTHESIS_FAILED", `Synthesis failed (HTTP ${res.status}): ${detail}`);
      }

      const parsed = (await res.json()) as {
        audio_base64?: string;
        format?: string;
        sample_rate?: number;
        duration_ms?: number;
        character_count?: number;
      };

      if (!parsed.audio_base64) {
        throw new SupertonicAdapterError("SYNTHESIS_FAILED", "Server returned empty audio payload");
      }

      return {
        requestId,
        audioBase64: parsed.audio_base64,
        format: (parsed.format as AudioFormat) ?? request.format,
        sampleRate: parsed.sample_rate ?? 22050,
        durationMs: parsed.duration_ms ?? 0,
        characterCount: parsed.character_count ?? request.text.length,
      };
    },
  };
}
