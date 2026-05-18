// ── ModelKind ─────────────────────────────────────────────────────────────────

export type ModelKind = "llm" | "tts" | "stt" | "embedding" | "vision";

// ── ModelProviderStatus / Health ──────────────────────────────────────────────

export type ModelProviderStatus = "UNKNOWN" | "HEALTHY" | "UNAVAILABLE" | "DEGRADED";

export interface ModelProviderHealth {
  status: ModelProviderStatus;
  latencyMs?: number;
  checkedAt?: number;
  error?: string;
}

// ── Completion types ──────────────────────────────────────────────────────────

export interface CompletionMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface CompletionRequest {
  model?: string;
  messages: CompletionMessage[];
  temperature?: number;
  maxTokens?: number;
  stop?: string[];
  correlationId?: string;
}

export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface CompletionResponse {
  id: string;
  model: string;
  provider: string;
  content: string;
  usage: TokenUsage;
  finishReason: "stop" | "length" | "error";
  durationMs: number;
}

// ── AiProviderError ───────────────────────────────────────────────────────────

export const AiProviderErrorCode = {
  INVALID_REQUEST: "INVALID_REQUEST",
  PROVIDER_UNAVAILABLE: "PROVIDER_UNAVAILABLE",
  COMPLETION_FAILED: "COMPLETION_FAILED",
  NOT_IMPLEMENTED: "NOT_IMPLEMENTED",
} as const;

export type AiProviderErrorCode = (typeof AiProviderErrorCode)[keyof typeof AiProviderErrorCode];

export class AiProviderError extends Error {
  readonly code: AiProviderErrorCode;

  constructor(code: AiProviderErrorCode, message: string) {
    super(message);
    this.name = "AiProviderError";
    this.code = code;
  }
}

// ── ModelProviderApi ──────────────────────────────────────────────────────────

export interface ModelProviderApi {
  readonly name: string;
  readonly displayName: string;
  readonly kind: ModelKind;
  readonly priority: number;
  boot(): Promise<void>;
  shutdown(): Promise<void>;
  isAvailable(): Promise<boolean>;
  getHealth(): ModelProviderHealth;
  complete(request: CompletionRequest): Promise<CompletionResponse>;
}

// ── Re-exports ────────────────────────────────────────────────────────────────

export {
  createModelProviderRouter,
  createMockProvider,
  RouterError,
  PROVIDER_DEFAULTS,
} from "./router.ts";

export type {
  ModelTaskType,
  LatencyGoal,
  FilterReason,
  ProviderRoutingMeta,
  ScoreBreakdown,
  RejectedProvider,
  RoutingDecision,
  RoutingRequest,
  ProviderDefault,
  ModelProviderRouterOptions,
  ModelProviderRouterApi,
  MockProviderOptions,
} from "./router.ts";

export { createPrismMlAdapter, PRISMML_ADAPTER_DEFAULTS } from "./adapters/prismml.ts";
export type {
  ModelFormat,
  RuntimeType,
  PrismMlAdapterConfig,
  PrismMlAdapterOptions,
  PrismMlAdapterApi,
  PrismMlModelMetadata,
  PrismMlServerModel,
} from "./adapters/prismml.ts";

export { createLocalOpenAiAdapter, LOCAL_OPENAI_ADAPTER_DEFAULTS } from "./adapters/local-openai.ts";
export type {
  LocalOpenAiAdapterConfig,
  LocalOpenAiAdapterOptions,
} from "./adapters/local-openai.ts";

export {
  createBonsaiGgufProvider,
  createBonsaiMlxProvider,
  createDefaultBonsaiProvider,
} from "./adapters/bonsai-provider.ts";
export type {
  BonsaiGgufProviderOptions,
  BonsaiMlxProviderOptions,
  DefaultBonsaiProviderOptions,
} from "./adapters/bonsai-provider.ts";

export { createHealthMonitor } from "./health-monitor.ts";
export type {
  ProviderStatusRecord,
  HealthMonitorOptions,
  HealthMonitorApi,
} from "./health-monitor.ts";
