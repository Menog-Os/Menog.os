import { createRuntimeEvent } from "@menog-os/event-bus";
import type { EventBusApi } from "@menog-os/event-bus";
import { createId } from "@menog-os/shared-types";
import type { CompletionRequest, CompletionResponse, ModelProviderApi } from "./index.ts";

// ── Task and goal types ───────────────────────────────────────────────────────

export type ModelTaskType =
  | "general"
  | "coding"
  | "reasoning"
  | "summarization"
  | "embedding"
  | "tts";

export type LatencyGoal = "realtime" | "interactive" | "batch";

// ── Filter reasons ────────────────────────────────────────────────────────────

export type FilterReason =
  | "phase2_placeholder"
  | "policy_blocked"
  | "policy_not_allowed"
  | "offline_required"
  | "memory_budget_exceeded"
  | "platform_mismatch"
  | "unavailable";

// ── Routing metadata (attached to ModelProviderApi instances) ─────────────────

export interface ProviderRoutingMeta {
  isPlaceholder?: boolean;
  supportedTasks?: ModelTaskType[];
  platform?: "darwin" | "win32" | "linux" | "any";
  requiresLocalServer?: boolean;
  memoryEstimateMb?: number;
}

// ── Score breakdown ───────────────────────────────────────────────────────────

export interface ScoreBreakdown {
  base: number;
  taskAffinity: number;
  latencyGoal: number;
  deviceAffinity: number;
  preferenceBonus: number;
  total: number;
}

// ── Rejected provider record ──────────────────────────────────────────────────

export interface RejectedProvider {
  name: string;
  reason: FilterReason;
  detail?: string;
}

// ── Routing decision ──────────────────────────────────────────────────────────

export interface RoutingDecision {
  id: string;
  selectedProvider: string;
  score: ScoreBreakdown;
  rejected: RejectedProvider[];
  taskType: ModelTaskType;
  latencyGoal: LatencyGoal;
  timestamp: number;
}

// ── Router error ──────────────────────────────────────────────────────────────

export class RouterError extends Error {
  readonly code = "NO_PROVIDER_AVAILABLE" as const;
  readonly partialDecision: Omit<RoutingDecision, "selectedProvider" | "score">;

  constructor(
    message: string,
    partialDecision: Omit<RoutingDecision, "selectedProvider" | "score">,
  ) {
    super(message);
    this.name = "RouterError";
    this.partialDecision = partialDecision;
  }
}

// ── Routing request ───────────────────────────────────────────────────────────

export interface RoutingRequest {
  taskType?: ModelTaskType;
  latencyGoal?: LatencyGoal;
  preferredProvider?: string;
  requireOffline?: boolean;
  policyAllowedProviders?: string[];
  policyBlockedProviders?: string[];
  memoryBudgetMb?: number;
  completionRequest?: CompletionRequest;
}

// ── Provider defaults ─────────────────────────────────────────────────────────

export interface ProviderDefault {
  priority: number;
  meta: ProviderRoutingMeta;
}

export const PROVIDER_DEFAULTS: Record<string, ProviderDefault> = {
  "prismml-bonsai": {
    priority: 1,
    meta: {
      isPlaceholder: false,
      supportedTasks: ["general", "coding", "reasoning", "summarization"],
      platform: "any",
      requiresLocalServer: true,
      memoryEstimateMb: 4096,
    },
  },
  "bonsai-mlx": {
    priority: 2,
    meta: {
      isPlaceholder: false,
      supportedTasks: ["general", "coding", "reasoning", "summarization"],
      platform: "darwin",
      requiresLocalServer: false,
      memoryEstimateMb: 2048,
    },
  },
  ollama: {
    priority: 10,
    meta: {
      isPlaceholder: false,
      supportedTasks: ["general", "coding", "reasoning", "summarization"],
      platform: "any",
      requiresLocalServer: true,
      memoryEstimateMb: 4096,
    },
  },
  webgpu: {
    priority: 99,
    meta: {
      isPlaceholder: true,
      supportedTasks: ["general"],
      platform: "any",
      requiresLocalServer: false,
      memoryEstimateMb: 8192,
    },
  },
  "mock-test-provider": {
    priority: 100,
    meta: {
      isPlaceholder: false,
      supportedTasks: ["general", "coding", "reasoning", "summarization", "embedding", "tts"],
      platform: "any",
      requiresLocalServer: false,
      memoryEstimateMb: 0,
    },
  },
};

// ── Scoring ───────────────────────────────────────────────────────────────────

function scoreProvider(
  provider: ModelProviderApi,
  meta: ProviderRoutingMeta,
  request: RoutingRequest,
  platform: string,
): ScoreBreakdown {
  const priority = provider.priority;
  const base = Math.max(0, 100 - priority * 10);

  const taskType = request.taskType ?? "general";
  let taskAffinity = 0;
  if (meta.supportedTasks && meta.supportedTasks.includes(taskType)) {
    taskAffinity = 20;
  } else if (meta.supportedTasks && meta.supportedTasks.length > 0) {
    taskAffinity = -30;
  }

  const latencyGoal = request.latencyGoal ?? "interactive";
  let latencyGoalScore = 0;
  const requiresServer = meta.requiresLocalServer ?? false;
  if (latencyGoal === "realtime") {
    latencyGoalScore = requiresServer ? -10 : 20;
  } else if (latencyGoal === "batch") {
    latencyGoalScore = 0;
  } else {
    latencyGoalScore = 0;
  }

  let deviceAffinity = 0;
  if (meta.platform === "darwin" && platform === "darwin") {
    deviceAffinity = 15;
  }

  let preferenceBonus = 0;
  if (request.preferredProvider && provider.name === request.preferredProvider) {
    preferenceBonus = 50;
  }

  const total = base + taskAffinity + latencyGoalScore + deviceAffinity + preferenceBonus;

  return { base, taskAffinity, latencyGoal: latencyGoalScore, deviceAffinity, preferenceBonus, total };
}

// ── Router ────────────────────────────────────────────────────────────────────

export interface ModelProviderRouterOptions {
  bus?: EventBusApi;
  metaMap?: Map<string, ProviderRoutingMeta>;
  platform?: string;
}

export interface ModelProviderRouterApi {
  addProvider(provider: ModelProviderApi, meta?: ProviderRoutingMeta): void;
  removeProvider(name: string): void;
  getProviders(): readonly ModelProviderApi[];
  route(request: RoutingRequest): Promise<{ provider: ModelProviderApi; decision: RoutingDecision }>;
  routedComplete(request: RoutingRequest & { completionRequest: CompletionRequest }): Promise<{ response: CompletionResponse; decision: RoutingDecision }>;
}

export function createModelProviderRouter(options: ModelProviderRouterOptions = {}): ModelProviderRouterApi {
  const bus = options.bus;
  const metaMap = options.metaMap ?? new Map<string, ProviderRoutingMeta>();
  const platform = options.platform ?? process.platform;
  const providers = new Map<string, ModelProviderApi>();

  function emit(event: ReturnType<typeof createRuntimeEvent>): void {
    if (bus) {
      bus.publish(event).catch(() => {});
    }
  }

  function getMeta(provider: ModelProviderApi): ProviderRoutingMeta {
    const explicit = metaMap.get(provider.name);
    if (explicit) return explicit;
    const defaults = PROVIDER_DEFAULTS[provider.name];
    return defaults?.meta ?? {};
  }

  return {
    addProvider(provider: ModelProviderApi, meta?: ProviderRoutingMeta): void {
      providers.set(provider.name, provider);
      if (meta) {
        metaMap.set(provider.name, meta);
      }
    },

    removeProvider(name: string): void {
      providers.delete(name);
      metaMap.delete(name);
    },

    getProviders(): readonly ModelProviderApi[] {
      return Array.from(providers.values());
    },

    async route(
      request: RoutingRequest,
    ): Promise<{ provider: ModelProviderApi; decision: RoutingDecision }> {
      const taskType = request.taskType ?? "general";
      const latencyGoal = request.latencyGoal ?? "interactive";
      const decisionId = createId("route");

      const rejected: RejectedProvider[] = [];
      const scored: Array<{ provider: ModelProviderApi; score: ScoreBreakdown }> = [];

      for (const provider of providers.values()) {
        const meta = getMeta(provider);

        // Filter 1: phase2_placeholder
        if (meta.isPlaceholder) {
          rejected.push({ name: provider.name, reason: "phase2_placeholder" });
          continue;
        }

        // Filter 2: policy_blocked
        if (request.policyBlockedProviders?.includes(provider.name)) {
          rejected.push({ name: provider.name, reason: "policy_blocked" });
          continue;
        }

        // Filter 3: policy_not_allowed
        if (
          request.policyAllowedProviders !== undefined &&
          !request.policyAllowedProviders.includes(provider.name)
        ) {
          rejected.push({ name: provider.name, reason: "policy_not_allowed" });
          continue;
        }

        // Filter 4: offline_required
        if (request.requireOffline && meta.requiresLocalServer) {
          rejected.push({ name: provider.name, reason: "offline_required" });
          continue;
        }

        // Filter 5: memory_budget_exceeded
        if (
          request.memoryBudgetMb !== undefined &&
          meta.memoryEstimateMb !== undefined &&
          meta.memoryEstimateMb > request.memoryBudgetMb
        ) {
          rejected.push({
            name: provider.name,
            reason: "memory_budget_exceeded",
            detail: `${meta.memoryEstimateMb}MB > ${request.memoryBudgetMb}MB budget`,
          });
          continue;
        }

        // Filter 6: platform_mismatch
        if (
          meta.platform !== undefined &&
          meta.platform !== "any" &&
          meta.platform !== platform
        ) {
          rejected.push({
            name: provider.name,
            reason: "platform_mismatch",
            detail: `requires ${meta.platform}, running on ${platform}`,
          });
          continue;
        }

        // Filter 7: unavailable (cached health check)
        const health = provider.getHealth();
        if (health.status === "UNAVAILABLE") {
          rejected.push({
            name: provider.name,
            reason: "unavailable",
            detail: health.error,
          });
          continue;
        }

        // Filter 8: unavailable (live check if status is UNKNOWN)
        if (health.status === "UNKNOWN") {
          const available = await provider.isAvailable();
          if (!available) {
            rejected.push({
              name: provider.name,
              reason: "unavailable",
              detail: "isAvailable() returned false",
            });
            continue;
          }
        }

        const score = scoreProvider(provider, meta, request, platform);
        scored.push({ provider, score });
      }

      const partialDecision = {
        id: decisionId,
        rejected,
        taskType,
        latencyGoal,
        timestamp: Date.now(),
      };

      if (scored.length === 0) {
        emit(
          createRuntimeEvent({
            type: "model.router.no_provider",
            source: "model-router",
            priority: "high",
            payload: {
              decisionId,
              taskType,
              latencyGoal,
              rejected: rejected.map((r) => ({ name: r.name, reason: r.reason })),
              totalProviders: providers.size,
            },
          }),
        );

        throw new RouterError("No provider available for the requested task", partialDecision);
      }

      scored.sort((a, b) => b.score.total - a.score.total);
      const winner = scored[0]!;

      const decision: RoutingDecision = {
        ...partialDecision,
        selectedProvider: winner.provider.name,
        score: winner.score,
      };

      emit(
        createRuntimeEvent({
          type: "model.router.decision",
          source: "model-router",
          priority: "normal",
          payload: {
            decisionId,
            selectedProvider: winner.provider.name,
            score: winner.score,
            rejected: rejected.map((r) => ({ name: r.name, reason: r.reason })),
            taskType,
            latencyGoal,
            candidateCount: scored.length,
          },
        }),
      );

      return { provider: winner.provider, decision };
    },

    async routedComplete(
      request: RoutingRequest & { completionRequest: CompletionRequest },
    ): Promise<{ response: CompletionResponse; decision: RoutingDecision }> {
      const { provider, decision } = await this.route(request);
      const response = await provider.complete(request.completionRequest);
      return { response, decision };
    },
  };
}

// ── Mock provider factory ─────────────────────────────────────────────────────

export interface MockProviderOptions {
  name?: string;
  priority?: number;
  kind?: ModelProviderApi["kind"];
  response?: Partial<CompletionResponse>;
  available?: boolean;
  shouldFail?: boolean;
  failMessage?: string;
}

export function createMockProvider(options: MockProviderOptions = {}): ModelProviderApi {
  const name = options.name ?? "mock-test-provider";
  const priority = options.priority ?? 100;
  const kind = options.kind ?? "llm";
  const available = options.available ?? true;
  const shouldFail = options.shouldFail ?? false;

  let health: ModelProviderApi["getHealth"] extends () => infer R ? R : never = {
    status: available ? "HEALTHY" : "UNAVAILABLE",
  };

  return {
    get name() {
      return name;
    },
    get displayName() {
      return `Mock Provider (${name})`;
    },
    get kind() {
      return kind;
    },
    get priority() {
      return priority;
    },
    getHealth() {
      return health;
    },
    async isAvailable() {
      return available;
    },
    async boot() {
      health = { status: available ? "HEALTHY" : "UNAVAILABLE" };
    },
    async shutdown() {
      health = { status: "UNKNOWN" };
    },
    async complete(request: CompletionRequest): Promise<CompletionResponse> {
      if (shouldFail) {
        const { AiProviderError } = await import("./index.ts");
        throw new AiProviderError(
          "COMPLETION_FAILED",
          options.failMessage ?? "Mock provider forced failure",
        );
      }
      const id = createId("mock");
      return {
        id,
        model: request.model ?? "mock-model",
        provider: name,
        content: options.response?.content ?? "Mock response",
        usage: options.response?.usage ?? { promptTokens: 10, completionTokens: 20, totalTokens: 30 },
        finishReason: options.response?.finishReason ?? "stop",
        durationMs: options.response?.durationMs ?? 50,
      };
    },
  };
}
