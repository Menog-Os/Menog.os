import type { EventBusApi } from "@menog-os/event-bus";
import type { ModelProviderApi } from "../index.ts";
import { createPrismMlAdapter, PRISMML_ADAPTER_DEFAULTS } from "./prismml.ts";
import { createLocalOpenAiAdapter, LOCAL_OPENAI_ADAPTER_DEFAULTS } from "./local-openai.ts";

// ── Bonsai GGUF provider (wraps PrismML) ────────────────────────────────────

export interface BonsaiGgufProviderOptions {
  bus?: EventBusApi;
  modelId?: string;
  baseUrl?: string;
  priority?: number;
  fetchImpl?: typeof fetch;
}

export function createBonsaiGgufProvider(options: BonsaiGgufProviderOptions = {}): ModelProviderApi {
  return createPrismMlAdapter({
    config: {
      provider_id: "prismml-bonsai",
      base_url: options.baseUrl ?? PRISMML_ADAPTER_DEFAULTS.base_url,
      model_id: options.modelId ?? "bonsai-default",
      model_format: "gguf",
      runtime_type: "prismml",
      timeout_ms: PRISMML_ADAPTER_DEFAULTS.timeout_ms,
      max_context_tokens: PRISMML_ADAPTER_DEFAULTS.max_context_tokens,
    },
    bus: options.bus,
    priority: options.priority ?? 1,
    fetchImpl: options.fetchImpl,
  });
}

// ── Bonsai MLX provider (wraps local-openai, darwin only) ───────────────────

export interface BonsaiMlxProviderOptions {
  bus?: EventBusApi;
  modelId?: string;
  baseUrl?: string;
  priority?: number;
  fetchImpl?: typeof fetch;
}

export function createBonsaiMlxProvider(options: BonsaiMlxProviderOptions = {}): ModelProviderApi {
  return createLocalOpenAiAdapter({
    config: {
      provider_id: "bonsai-mlx",
      base_url: options.baseUrl ?? "http://localhost:8081/v1",
      model_id: options.modelId ?? "bonsai-mlx-default",
      timeout_ms: LOCAL_OPENAI_ADAPTER_DEFAULTS.timeout_ms,
      max_context_tokens: LOCAL_OPENAI_ADAPTER_DEFAULTS.max_context_tokens,
    },
    bus: options.bus,
    priority: options.priority ?? 2,
    fetchImpl: options.fetchImpl,
  });
}

// ── Default Bonsai provider (env-driven) ─────────────────────────────────────

export interface DefaultBonsaiProviderOptions {
  bus?: EventBusApi;
  fetchImpl?: typeof fetch;
  env?: Record<string, string | undefined>;
}

export function createDefaultBonsaiProvider(options: DefaultBonsaiProviderOptions = {}): ModelProviderApi {
  const env = options.env ?? process.env;

  const forceBackend = env["BONSAI_BACKEND"];

  if (forceBackend === "mlx" || (process.platform === "darwin" && forceBackend !== "gguf")) {
    const baseUrl = env["BONSAI_MLX_URL"] ?? "http://localhost:8081/v1";
    const modelId = env["BONSAI_MLX_MODEL"] ?? "bonsai-mlx-default";
    return createBonsaiMlxProvider({ bus: options.bus, baseUrl, modelId, fetchImpl: options.fetchImpl });
  }

  const baseUrl = env["PRISMML_BASE_URL"] ?? PRISMML_ADAPTER_DEFAULTS.base_url;
  const modelId = env["BONSAI_MODEL_ID"] ?? "bonsai-default";
  return createBonsaiGgufProvider({ bus: options.bus, baseUrl, modelId, fetchImpl: options.fetchImpl });
}
