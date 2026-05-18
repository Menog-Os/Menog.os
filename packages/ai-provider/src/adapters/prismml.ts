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

export type ModelFormat = "gguf" | "ggml" | "safetensors" | "unknown";
export type RuntimeType = "llama.cpp" | "prismml" | "unknown";

export interface PrismMlAdapterConfig {
  provider_id: string;
  base_url: string;
  model_id: string;
  model_format: ModelFormat;
  runtime_type: RuntimeType;
  timeout_ms: number;
  max_context_tokens: number;
}

export const PRISMML_ADAPTER_DEFAULTS = {
  base_url: "http://localhost:8080/v1",
  timeout_ms: 60_000,
  max_context_tokens: 4_096,
  model_format: "gguf" as ModelFormat,
  runtime_type: "prismml" as RuntimeType,
} as const;

// ── Extended interface types ───────────────────────────────────────────────────

export interface PrismMlServerModel {
  readonly id: string;
  readonly object: "model";
  readonly created: number;
  readonly ownedBy: string;
}

export interface PrismMlModelMetadata {
  readonly modelId: string;
  readonly format: ModelFormat;
  readonly runtimeType: RuntimeType;
  readonly maxContextTokens: number;
  readonly serverModels: readonly PrismMlServerModel[];
  readonly discoveredAt: number;
}

export interface PrismMlAdapterApi extends ModelProviderApi {
  getModelMetadata(): PrismMlModelMetadata | null;
  listServerModels(): Promise<readonly PrismMlServerModel[]>;
  getConfig(): Readonly<PrismMlAdapterConfig>;
}

// ── Factory options ───────────────────────────────────────────────────────────

export interface PrismMlAdapterOptions {
  config: PrismMlAdapterConfig;
  bus?: EventBusApi;
  priority?: number;
  fetchImpl?: typeof fetch;
}

// ── Config validation ─────────────────────────────────────────────────────────

function validateConfig(config: PrismMlAdapterConfig): void {
  if (!config.provider_id || /\s/.test(config.provider_id)) {
    throw new AiProviderError(
      "INVALID_REQUEST",
      "Config.provider_id: must be non-empty and contain no whitespace",
    );
  }
  if (
    !config.base_url ||
    !/^https?:\/\//.test(config.base_url) ||
    !config.base_url.endsWith("/v1")
  ) {
    throw new AiProviderError(
      "INVALID_REQUEST",
      "Config.base_url: must start with http:// or https:// and end with /v1",
    );
  }
  if (!config.model_id) {
    throw new AiProviderError("INVALID_REQUEST", "Config.model_id: must be non-empty");
  }
  const validFormats: ModelFormat[] = ["gguf", "ggml", "safetensors", "unknown"];
  if (!validFormats.includes(config.model_format)) {
    throw new AiProviderError(
      "INVALID_REQUEST",
      `Config.model_format: must be one of ${validFormats.join(", ")}`,
    );
  }
  const validRuntimes: RuntimeType[] = ["llama.cpp", "prismml", "unknown"];
  if (!validRuntimes.includes(config.runtime_type)) {
    throw new AiProviderError(
      "INVALID_REQUEST",
      `Config.runtime_type: must be one of ${validRuntimes.join(", ")}`,
    );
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

// ── Helpers ───────────────────────────────────────────────────────────────────

function serverRoot(baseUrl: string): string {
  return baseUrl.slice(0, -3); // strip "/v1"
}

// ── Factory ───────────────────────────────────────────────────────────────────

export function createPrismMlAdapter(options: PrismMlAdapterOptions): PrismMlAdapterApi {
  const config = options.config;
  const bus = options.bus;
  const priority = options.priority ?? 1;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const healthCacheTtlMs = 10_000;

  validateConfig(config);

  const root = serverRoot(config.base_url);

  let health: ModelProviderHealth = { status: "UNKNOWN" };
  let metadata: PrismMlModelMetadata | null = null;
  let booted = false;
  let healthCache: { available: boolean; checkedAt: number } | null = null;

  function emit(event: ReturnType<typeof createRuntimeEvent>): void {
    if (bus) {
      bus.publish(event).catch(() => {});
    }
  }

  async function probeHealth(): Promise<{
    available: boolean;
    latencyMs: number;
    serverStatus: string | null;
    error: string | null;
  }> {
    const timeoutMs = Math.min(config.timeout_ms, 5_000);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const startedAt = Date.now();
    try {
      const res = await fetchImpl(`${root}/health`, { signal: controller.signal });
      const latencyMs = Date.now() - startedAt;
      if (res.status !== 200) {
        return { available: false, latencyMs, serverStatus: null, error: `HTTP ${res.status}` };
      }
      const body = (await res.json()) as { status?: string };
      const serverStatus = body.status ?? null;
      return { available: serverStatus === "ok", latencyMs, serverStatus, error: null };
    } catch (err) {
      const latencyMs = Date.now() - startedAt;
      return { available: false, latencyMs, serverStatus: null, error: String(err) };
    } finally {
      clearTimeout(timer);
    }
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

  const adapter: PrismMlAdapterApi = {
    get name() {
      return config.provider_id;
    },
    get displayName() {
      return `PrismML (${config.model_id})`;
    },
    get kind(): ModelKind {
      return "llm";
    },
    get priority() {
      return priority;
    },

    getConfig(): Readonly<PrismMlAdapterConfig> {
      return config;
    },

    getModelMetadata(): PrismMlModelMetadata | null {
      return metadata;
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
            serverStatus: result.serverStatus,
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

      if (result.available) {
        health = { status: "HEALTHY", latencyMs: result.latencyMs, checkedAt: Date.now() };
        healthCache = { available: true, checkedAt: Date.now() };

        try {
          const models = await adapter.listServerModels();
          metadata = {
            modelId: config.model_id,
            format: config.model_format,
            runtimeType: config.runtime_type,
            maxContextTokens: config.max_context_tokens,
            serverModels: models,
            discoveredAt: Date.now(),
          };
        } catch {
          metadata = null;
        }
      } else {
        health = {
          status: "UNAVAILABLE",
          latencyMs: result.latencyMs,
          checkedAt: Date.now(),
          ...(result.error ? { error: result.error } : {}),
        };
        healthCache = { available: false, checkedAt: Date.now() };

        emit(
          createRuntimeEvent({
            type: "ai.inference.health.checked",
            source: config.provider_id,
            priority: "normal",
            payload: {
              providerId: config.provider_id,
              available: false,
              latencyMs: result.latencyMs,
              serverStatus: result.serverStatus,
              error: result.error,
            },
          }),
        );
      }
    },

    async shutdown(): Promise<void> {
      health = { status: "UNKNOWN" };
      metadata = null;
      booted = false;
      healthCache = null;
    },

    async listServerModels(): Promise<readonly PrismMlServerModel[]> {
      const timeoutMs = Math.min(config.timeout_ms, 10_000);
      const res = await fetchWithTimeout(`${config.base_url}/models`, {}, timeoutMs);

      if (!res.ok) {
        throw new AiProviderError(
          "PROVIDER_UNAVAILABLE",
          `Failed to list models: HTTP ${res.status}`,
        );
      }

      let body: {
        object: string;
        data: Array<{ id: string; object: string; created: number; owned_by: string }>;
      };
      try {
        body = (await res.json()) as typeof body;
      } catch {
        throw new AiProviderError(
          "PROVIDER_UNAVAILABLE",
          "Failed to list models: Invalid JSON response",
        );
      }

      const models: PrismMlServerModel[] = (body.data ?? []).map((m) => ({
        id: m.id,
        object: "model" as const,
        created: m.created,
        ownedBy: m.owned_by,
      }));

      emit(
        createRuntimeEvent({
          type: "ai.inference.model.listed",
          source: config.provider_id,
          priority: "normal",
          payload: {
            providerId: config.provider_id,
            models: models.map((m) => ({ id: m.id, created: m.created, ownedBy: m.ownedBy })),
            count: models.length,
          },
        }),
      );

      return models;
    },

    async complete(request: CompletionRequest): Promise<CompletionResponse> {
      if ((request as Record<string, unknown>)["stream"] === true) {
        throw new AiProviderError(
          "NOT_IMPLEMENTED",
          "Streaming completions are not supported in Phase 1.2. " +
            "Remove stream: true from the request or wait for Phase 2.",
        );
      }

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
            runtimeType: config.runtime_type,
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
              runtimeType: config.runtime_type,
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
          `${config.base_url}/chat/completions`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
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

      const tokensPerSecond =
        durationMs > 0
          ? Math.round((completionTokens / (durationMs / 1000)) * 100) / 100
          : 0;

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
            runtimeType: config.runtime_type,
            modelFormat: config.model_format,
            durationMs,
            promptTokens,
            completionTokens,
            totalTokens,
            tokensPerSecond,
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
