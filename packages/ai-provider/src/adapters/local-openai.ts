import { createRuntimeEvent } from "@menog-os/event-bus";
import type { EventBusApi } from "@menog-os/event-bus";
import { createId } from "@menog-os/shared-types";
import {
  AiProviderError,
  type AiProviderErrorCode,
  type CompletionRequest,
  type CompletionResponse,
  type ModelKind,
  type ModelProviderApi,
  type ModelProviderHealth,
} from "../index.ts";

// ── Config types ──────────────────────────────────────────────────────────────

export interface LocalOpenAiAdapterConfig {
  provider_id: string;
  base_url: string;
  model_id: string;
  timeout_ms: number;
  max_context_tokens: number;
  api_key?: string;
}

export const LOCAL_OPENAI_ADAPTER_DEFAULTS = {
  base_url: "http://localhost:11434/v1",
  timeout_ms: 60_000,
  max_context_tokens: 4_096,
} as const;

// ── Factory options ───────────────────────────────────────────────────────────

export interface LocalOpenAiAdapterOptions {
  config: LocalOpenAiAdapterConfig;
  bus?: EventBusApi;
  priority?: number;
  fetchImpl?: typeof fetch;
}

// ── Config validation ─────────────────────────────────────────────────────────

function validateConfig(config: LocalOpenAiAdapterConfig): void {
  if (!config.provider_id || /\s/.test(config.provider_id)) {
    throw new AiProviderError(
      "INVALID_REQUEST",
      "Config.provider_id: must be non-empty and contain no whitespace",
    );
  }
  if (!config.base_url || !/^https?:\/\//.test(config.base_url)) {
    throw new AiProviderError(
      "INVALID_REQUEST",
      "Config.base_url: must start with http:// or https://",
    );
  }
  if (!config.model_id) {
    throw new AiProviderError("INVALID_REQUEST", "Config.model_id: must be non-empty");
  }
  if (
    !Number.isInteger(config.timeout_ms) ||
    config.timeout_ms < 1_000 ||
    config.timeout_ms > 600_000
  ) {
    throw new AiProviderError(
      "INVALID_REQUEST",
      "Config.timeout_ms: must be integer between 1000 and 600000",
    );
  }
  if (
    !Number.isInteger(config.max_context_tokens) ||
    config.max_context_tokens < 512 ||
    config.max_context_tokens > 2_097_152
  ) {
    throw new AiProviderError(
      "INVALID_REQUEST",
      "Config.max_context_tokens: must be integer between 512 and 2097152",
    );
  }
}

// ── Factory ───────────────────────────────────────────────────────────────────

export function createLocalOpenAiAdapter(options: LocalOpenAiAdapterOptions): ModelProviderApi {
  const config = options.config;
  const bus = options.bus;
  const priority = options.priority ?? 10;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const healthCacheTtlMs = 10_000;

  validateConfig(config);

  const baseUrl = config.base_url.endsWith("/")
    ? config.base_url.slice(0, -1)
    : config.base_url;

  let health: ModelProviderHealth = { status: "UNKNOWN" };
  let booted = false;
  let healthCache: { available: boolean; checkedAt: number } | null = null;

  function emit(event: ReturnType<typeof createRuntimeEvent>): void {
    if (bus) {
      bus.publish(event).catch(() => {});
    }
  }

  function buildHeaders(): Record<string, string> {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (config.api_key) {
      headers["Authorization"] = `Bearer ${config.api_key}`;
    }
    return headers;
  }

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
        throw new AiProviderError(
          "PROVIDER_UNAVAILABLE",
          `Request to ${config.provider_id} timed out after ${timeoutMs}ms`,
        );
      }
      throw new AiProviderError("PROVIDER_UNAVAILABLE", `Network error: ${String(err)}`);
    } finally {
      clearTimeout(timer);
    }
  }

  async function probeHealth(): Promise<{ available: boolean; latencyMs: number; error: string | null }> {
    const timeoutMs = Math.min(config.timeout_ms, 5_000);
    const startedAt = Date.now();
    try {
      const res = await fetchWithTimeout(`${baseUrl}/models`, { headers: buildHeaders() }, timeoutMs);
      const latencyMs = Date.now() - startedAt;
      if (!res.ok) {
        return { available: false, latencyMs, error: `HTTP ${res.status}` };
      }
      return { available: true, latencyMs, error: null };
    } catch (err) {
      const latencyMs = Date.now() - startedAt;
      return { available: false, latencyMs, error: String(err) };
    }
  }

  const adapter: ModelProviderApi = {
    get name() {
      return config.provider_id;
    },
    get displayName() {
      return `Local OpenAI (${config.model_id})`;
    },
    get kind(): ModelKind {
      return "llm";
    },
    get priority() {
      return priority;
    },

    getHealth(): ModelProviderHealth {
      return health;
    },

    async isAvailable(): Promise<boolean> {
      if (healthCache && Date.now() - healthCache.checkedAt < healthCacheTtlMs) {
        return healthCache.available;
      }

      const result = await probeHealth();

      health = {
        status: result.available ? "HEALTHY" : "UNAVAILABLE",
        latencyMs: result.latencyMs,
        checkedAt: Date.now(),
        ...(result.error ? { error: result.error } : {}),
      };
      healthCache = { available: result.available, checkedAt: Date.now() };

      emit(
        createRuntimeEvent({
          type: "ai.inference.health.checked",
          source: config.provider_id,
          priority: "normal",
          payload: {
            providerId: config.provider_id,
            available: result.available,
            latencyMs: result.latencyMs,
            error: result.error,
          },
        }),
      );

      return result.available;
    },

    async boot(): Promise<void> {
      if (booted) return;
      booted = true;

      const result = await probeHealth();

      health = {
        status: result.available ? "HEALTHY" : "UNAVAILABLE",
        latencyMs: result.latencyMs,
        checkedAt: Date.now(),
        ...(result.error ? { error: result.error } : {}),
      };
      healthCache = { available: result.available, checkedAt: Date.now() };
    },

    async shutdown(): Promise<void> {
      health = { status: "UNKNOWN" };
      booted = false;
      healthCache = null;
    },

    async complete(request: CompletionRequest): Promise<CompletionResponse> {
      const totalChars = request.messages.reduce((n, m) => n + m.content.length, 0);
      const estimatedPromptTokens = Math.ceil(totalChars / 3.5);
      if (estimatedPromptTokens > config.max_context_tokens) {
        throw new AiProviderError(
          "INVALID_REQUEST",
          `Estimated prompt exceeds max_context_tokens (${config.max_context_tokens})`,
        );
      }

      const resolvedModel =
        !request.model || request.model === "default" ? config.model_id : request.model;

      const requestId = createId("req");

      const bodyObj: Record<string, unknown> = {
        model: resolvedModel,
        messages: request.messages,
        temperature: request.temperature ?? 0.7,
        stream: false,
      };
      if (request.maxTokens !== undefined) {
        bodyObj.max_tokens = request.maxTokens;
      }
      if (request.stop && request.stop.length > 0) {
        bodyObj.stop = request.stop;
      }

      emit(
        createRuntimeEvent({
          type: "ai.inference.started",
          source: config.provider_id,
          priority: "normal",
          correlationId: request.correlationId,
          payload: {
            requestId,
            providerId: config.provider_id,
            model: resolvedModel,
            messageCount: request.messages.length,
            estimatedPromptTokens,
            maxTokens: request.maxTokens ?? null,
            correlationId: request.correlationId ?? null,
          },
        }),
      );

      const startedAt = Date.now();

      function emitFailed(durationMs: number, err: AiProviderError): void {
        emit(
          createRuntimeEvent({
            type: "ai.inference.failed",
            source: config.provider_id,
            priority: "high",
            correlationId: request.correlationId,
            payload: {
              requestId,
              providerId: config.provider_id,
              model: resolvedModel,
              durationMs,
              errorCode: err.code,
              error: err.message,
              correlationId: request.correlationId ?? null,
            },
          }),
        );
      }

      let res: Response;
      try {
        res = await fetchWithTimeout(
          `${baseUrl}/chat/completions`,
          {
            method: "POST",
            headers: buildHeaders(),
            body: JSON.stringify(bodyObj),
          },
          config.timeout_ms,
        );
      } catch (err) {
        const durationMs = Date.now() - startedAt;
        const aiErr =
          err instanceof AiProviderError
            ? err
            : new AiProviderError("PROVIDER_UNAVAILABLE", `Network error: ${String(err)}`);
        emitFailed(durationMs, aiErr);
        throw aiErr;
      }

      if (!res.ok) {
        const durationMs = Date.now() - startedAt;
        let errorText = "";
        try {
          errorText = await res.text();
        } catch {
          // ignore
        }

        let code: AiProviderErrorCode;
        let message: string;
        if (res.status === 400) {
          code = "INVALID_REQUEST";
          message = `Bad request: ${errorText}`;
        } else if (res.status === 401 || res.status === 403) {
          code = "PROVIDER_UNAVAILABLE";
          message = `Auth error: ${res.status}`;
        } else if (res.status === 422) {
          code = "INVALID_REQUEST";
          message = `Unprocessable: ${errorText}`;
        } else {
          code = "COMPLETION_FAILED";
          message = `Server error ${res.status}: ${errorText}`;
        }

        const aiErr = new AiProviderError(code, message);
        emitFailed(durationMs, aiErr);
        throw aiErr;
      }

      let parsed: {
        id?: string;
        model?: string;
        choices?: Array<{
          message?: { content?: string };
          finish_reason?: string;
        }>;
        usage?: {
          prompt_tokens?: number;
          completion_tokens?: number;
          total_tokens?: number;
        };
      };

      try {
        parsed = (await res.json()) as typeof parsed;
      } catch {
        const durationMs = Date.now() - startedAt;
        const aiErr = new AiProviderError(
          "COMPLETION_FAILED",
          `Invalid JSON response from ${config.provider_id}`,
        );
        emitFailed(durationMs, aiErr);
        throw aiErr;
      }

      if (!parsed.choices || parsed.choices.length === 0) {
        const durationMs = Date.now() - startedAt;
        const aiErr = new AiProviderError(
          "COMPLETION_FAILED",
          `Empty choices in response from ${config.provider_id}`,
        );
        emitFailed(durationMs, aiErr);
        throw aiErr;
      }

      const durationMs = Date.now() - startedAt;
      const choice = parsed.choices[0]!;
      const usage = parsed.usage ?? {};
      const promptTokens = usage.prompt_tokens ?? 0;
      const completionTokens = usage.completion_tokens ?? 0;
      const totalTokens = usage.total_tokens ?? promptTokens + completionTokens;

      const rawFinish = choice.finish_reason;
      const finishReason: "stop" | "length" | "error" =
        rawFinish === "stop" ? "stop" : rawFinish === "length" ? "length" : "error";

      const response: CompletionResponse = {
        id: parsed.id ?? requestId,
        model: parsed.model ?? resolvedModel,
        provider: config.provider_id,
        content: choice.message?.content ?? "",
        usage: { promptTokens, completionTokens, totalTokens },
        finishReason,
        durationMs,
      };

      emit(
        createRuntimeEvent({
          type: "ai.inference.completed",
          source: config.provider_id,
          priority: "high",
          correlationId: request.correlationId,
          payload: {
            requestId,
            providerId: config.provider_id,
            model: resolvedModel,
            durationMs,
            promptTokens,
            completionTokens,
            totalTokens,
            finishReason,
            correlationId: request.correlationId ?? null,
          },
        }),
      );

      return response;
    },
  };

  return adapter;
}
