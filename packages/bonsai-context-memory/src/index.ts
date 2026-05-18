// Living contextual runtime memory for Bonsai agents.
// All storage is local-only in-process. Text is stored locally; only textHash
// appears in events — consistent with the system's privacy posture.
// Embedding: hash-based (word-unigram + bigram + trigram hashing trick).
// Future: swap hashEmbed for bonsaiProvider.embed() for real semantic search.

import { createRuntimeEvent } from "@menog-os/event-bus";
import type { EventBusApi } from "@menog-os/event-bus";
import type { PolicyEngineApi, EvaluationRequest } from "@menog-os/policy-engine";
import { createId } from "@menog-os/shared-types";

import { createVectorContextLoader } from "./vector-context-loader/index.ts";
import type {
  VectorContextLoaderApi,
  VectorEntry,
  MemoryType,
  MEMORY_TYPES,
} from "./vector-context-loader/index.ts";

import { createMemoryPrioritySystem } from "./memory-priority-system/index.ts";
import type { MemoryPrioritySystemApi, ContextWindow, ScoredEntry } from "./memory-priority-system/index.ts";

import { createSemanticMemoryBridge } from "./semantic-memory-bridge/index.ts";
import type { SemanticMemoryBridgeApi, MemoryWriteRequest, MemoryStats } from "./semantic-memory-bridge/index.ts";

import { createContextRetrievalEngine } from "./context-retrieval-engine/index.ts";
import type { ContextRetrievalEngineApi, RetrievalQuery, RetrievalResult } from "./context-retrieval-engine/index.ts";

// Re-export all sub-module types for consumers
export type { MemoryType } from "./vector-context-loader/index.ts";
export type { VectorEntry, VectorSearchResult, SearchOptions, VectorContextLoaderApi } from "./vector-context-loader/index.ts";
export { hashText, estimateTokens, cosineSimilarity } from "./vector-context-loader/index.ts";
export type { PriorityScore, ScoredEntry, ContextWindow, MemoryPrioritySystemApi } from "./memory-priority-system/index.ts";
export type { MemoryWriteRequest, MemoryStats, SemanticMemoryBridgeApi } from "./semantic-memory-bridge/index.ts";
export type { RetrievalQuery, RetrievalResult, ContextRetrievalEngineApi } from "./context-retrieval-engine/index.ts";

// ── Event types ───────────────────────────────────────────────────────────────

export const MemoryEventTypes = {
  MEMORY_CONTEXT_LOADED:     "memory.context.loaded",
  MEMORY_RETRIEVAL_COMPLETED: "memory.retrieval.completed",
  SEMANTIC_SEARCH_COMPLETED: "semantic.search.completed",
} as const;

// ── Runtime diagnostics ───────────────────────────────────────────────────────

export interface ContextMemoryDiagnostics {
  readonly stats: MemoryStats;
  readonly retrievalCount: number;
  readonly writeCount: number;
  readonly cacheHitRate: number;      // fraction of recalls that reused recent context
  readonly avgRetrievalMs: number;
  readonly vectorDim: number;
  readonly maxTokensPerContext: number;
  readonly bootedAt: number | null;
}

// ── Options / API ─────────────────────────────────────────────────────────────

export interface BonsaiContextMemoryOptions {
  bus: EventBusApi;
  policyEngine: PolicyEngineApi;
  maxTokensPerContext?: number;  // default 4096
  vectorDim?: number;            // default 128; replace with Bonsai embed dim when ready
  maxEntriesPerAgent?: number;   // default 1000
}

export interface BonsaiContextMemoryApi {
  boot(): Promise<void>;
  shutdown(): Promise<void>;

  // Memory write
  remember(request: MemoryWriteRequest): Promise<string>;

  // Semantic retrieval
  recall(query: RetrievalQuery): Promise<RetrievalResult>;

  // Context window for a session (all memory types, compressed to token budget)
  loadContext(agentId: string, sessionId?: string, maxTokens?: number): Promise<ContextWindow>;

  // Direct management
  forget(id: string): Promise<boolean>;
  listMemories(agentId: string, memoryType?: MemoryType): readonly VectorEntry[];

  // Stats
  getDiagnostics(): ContextMemoryDiagnostics;

  // Sub-systems (exposed for daemon routes and simulation layer)
  readonly vectorStore: VectorContextLoaderApi;
  readonly bridge: SemanticMemoryBridgeApi;
  readonly prioritySystem: MemoryPrioritySystemApi;
  readonly retrieval: ContextRetrievalEngineApi;
}

// ── Factory ───────────────────────────────────────────────────────────────────

export function createBonsaiContextMemory(
  options: BonsaiContextMemoryOptions,
): BonsaiContextMemoryApi {
  const {
    bus,
    policyEngine,
    maxTokensPerContext = 4096,
    vectorDim = 128,
    maxEntriesPerAgent = 1000,
  } = options;

  const vectorStore = createVectorContextLoader(vectorDim);
  const prioritySystem = createMemoryPrioritySystem();
  const bridge = createSemanticMemoryBridge(vectorStore, prioritySystem, vectorDim, maxEntriesPerAgent);
  const retrieval = createContextRetrievalEngine(vectorStore, bridge, prioritySystem, vectorDim);

  let bootedAt: number | null = null;
  let retrievalCount = 0;
  let writeCount = 0;
  let totalRetrievalMs = 0;
  let contextHits = 0;

  function emit(
    type: string,
    payload: Record<string, unknown>,
    priority: "low" | "normal" | "high" | "critical" = "normal",
    correlationId?: string,
  ): void {
    bus.publish(
      createRuntimeEvent({ type, source: "bonsai-context-memory", priority, payload, correlationId }),
    ).catch(() => {});
  }

  function policyGate(agentId: string, action: "read" | "write", memoryType: MemoryType, correlationId?: string): void {
    const evalRequest: EvaluationRequest = {
      agentId,
      action,
      capability: `memory.${action}.${memoryType}`,
      resource: `memory://${agentId}/${memoryType}`,
      context: { memoryType },
      correlationId,
    };
    const decision = policyEngine.evaluate(evalRequest);
    if (decision.verdict !== "ALLOW") {
      throw new Error(
        `Memory ${action} blocked by policy (${decision.verdict}): ${decision.reason}`,
      );
    }
  }

  return {
    vectorStore,
    bridge,
    prioritySystem,
    retrieval,

    async boot() {
      bootedAt = Date.now();
      emit(
        "memory.runtime.booted",
        { vectorDim, maxTokensPerContext, maxEntriesPerAgent },
        "high",
      );
    },

    async shutdown() {
      const stats = bridge.getStats();
      emit("memory.runtime.shutdown", { totalEntries: stats.totalEntries }, "normal");
      bootedAt = null;
    },

    async remember(request) {
      policyGate(request.agentId, "write", request.memoryType);

      const id = bridge.write(request);
      writeCount++;

      const entry = bridge.getById(id);
      emit(
        "memory.written",
        {
          id,
          agentId: request.agentId,
          memoryType: request.memoryType,
          sessionId: request.sessionId ?? null,
          skillId: request.skillId ?? null,
          textHash: entry?.textHash ?? "",
          tokenCount: entry?.tokenCount ?? 0,
          tags: request.tags ?? [],
        },
        "normal",
      );

      return id;
    },

    async recall(query) {
      policyGate(query.agentId, "read", (query.memoryTypes?.[0] ?? "agent"), query.correlationId);

      const result = await retrieval.retrieve({
        ...query,
        maxTokens: query.maxTokens ?? maxTokensPerContext,
      });

      retrievalCount++;
      totalRetrievalMs += result.durationMs;

      // Emit semantic.search.completed with vector search metadata
      emit(
        MemoryEventTypes.SEMANTIC_SEARCH_COMPLETED,
        {
          queryId: result.queryId,
          agentId: result.agentId,
          queryTextHash: result.queryTextHash,
          totalCandidates: result.totalCandidates,
          topScore: result.searchResults[0]?.score ?? 0,
          durationMs: result.durationMs,
        },
        "normal",
        query.correlationId,
      );

      // Emit retrieval.completed with context window summary
      emit(
        MemoryEventTypes.MEMORY_RETRIEVAL_COMPLETED,
        {
          queryId: result.queryId,
          agentId: result.agentId,
          entriesReturned: result.contextWindow.entries.length,
          totalTokens: result.contextWindow.totalTokens,
          compressionApplied: result.contextWindow.compressionApplied,
          droppedCount: result.contextWindow.droppedCount,
          durationMs: result.durationMs,
        },
        "normal",
        query.correlationId,
      );

      return result;
    },

    async loadContext(agentId, sessionId, maxTokens = maxTokensPerContext) {
      // Aggregate all memory types for this agent and compress to token budget
      const allEntries: VectorEntry[] = [
        ...vectorStore.listByAgent(agentId, "agent"),
        ...vectorStore.listByAgent(agentId, "short_term"),
        ...vectorStore.listByAgent(agentId, "long_term"),
        ...vectorStore.listByAgent(agentId, "skill"),
      ].filter((e) => !sessionId || !e.sessionId || e.sessionId === sessionId);

      const contextWindow = prioritySystem.buildContextWindow(allEntries, maxTokens);

      if (contextWindow.entries.length > 0) contextHits++;

      emit(
        MemoryEventTypes.MEMORY_CONTEXT_LOADED,
        {
          agentId,
          sessionId: sessionId ?? null,
          entriesLoaded: contextWindow.entries.length,
          totalTokens: contextWindow.totalTokens,
          maxTokens: contextWindow.maxTokens,
          compressionApplied: contextWindow.compressionApplied,
          droppedCount: contextWindow.droppedCount,
          totalAvailable: allEntries.length,
        },
        "normal",
      );

      return contextWindow;
    },

    async forget(id) {
      return bridge.deleteById(id);
    },

    listMemories(agentId, memoryType) {
      return bridge.listByAgent(agentId, memoryType);
    },

    getDiagnostics() {
      const stats = bridge.getStats();
      return {
        stats,
        retrievalCount,
        writeCount,
        cacheHitRate: retrievalCount > 0 ? Math.round((contextHits / retrievalCount) * 1000) / 10 : 0,
        avgRetrievalMs: retrievalCount > 0 ? Math.round(totalRetrievalMs / retrievalCount) : 0,
        vectorDim,
        maxTokensPerContext,
        bootedAt,
      };
    },
  };
}
