// Full retrieval pipeline: query text → embedding → vector search → priority rank → context window.
// Synchronous internals; async interface reserved for future Bonsai embedding model calls.

import { createId, now } from "@menog-os/shared-types";
import type { MemoryType, VectorEntry, VectorContextLoaderApi, VectorSearchResult } from "../vector-context-loader/index.ts";
import { hashEmbed, hashText } from "../vector-context-loader/index.ts";
import type { SemanticMemoryBridgeApi } from "../semantic-memory-bridge/index.ts";
import type { MemoryPrioritySystemApi, ContextWindow } from "../memory-priority-system/index.ts";

// ── Query ─────────────────────────────────────────────────────────────────────

export interface RetrievalQuery {
  readonly agentId: string;
  readonly queryText: string;
  readonly sessionId?: string;
  readonly memoryTypes?: readonly MemoryType[];
  readonly topK?: number;
  readonly maxTokens?: number;
  readonly minScore?: number;
  readonly correlationId?: string;
}

// ── Result ────────────────────────────────────────────────────────────────────

export interface RetrievalResult {
  readonly queryId: string;
  readonly agentId: string;
  readonly queryTextHash: string;
  readonly totalCandidates: number;
  readonly searchResults: readonly VectorSearchResult[];
  readonly contextWindow: ContextWindow;
  readonly durationMs: number;
}

// ── API ───────────────────────────────────────────────────────────────────────

export interface ContextRetrievalEngineApi {
  retrieve(query: RetrievalQuery): Promise<RetrievalResult>;
  // Sync variant used internally by loadContext
  retrieveSync(query: RetrievalQuery): RetrievalResult;
}

// ── Factory ───────────────────────────────────────────────────────────────────

export function createContextRetrievalEngine(
  vectorStore: VectorContextLoaderApi,
  bridge: SemanticMemoryBridgeApi,
  prioritySystem: MemoryPrioritySystemApi,
  vectorDim: number,
): ContextRetrievalEngineApi {

  function runRetrieval(query: RetrievalQuery): RetrievalResult {
    const t0 = now();
    const queryId = createId("qry");
    const {
      agentId,
      queryText,
      sessionId,
      memoryTypes,
      topK = 20,
      maxTokens = 4096,
      minScore = 0,
    } = query;

    const queryHash = hashText(queryText);
    const queryEmbedding = hashEmbed(queryText, vectorDim);

    // ── Step 1: vector search across requested memory types ───────────────────
    // Run one search per memory type and merge results, or one broad search if
    // no types specified.

    const searchResults: VectorSearchResult[] = [];

    if (!memoryTypes || memoryTypes.length === 0) {
      const results = vectorStore.search(queryEmbedding, {
        agentId,
        sessionId,
        topK: topK * 2,
        minScore,
      });
      searchResults.push(...results);
    } else {
      for (const memType of memoryTypes) {
        const results = vectorStore.search(queryEmbedding, {
          agentId,
          sessionId,
          memoryType: memType,
          topK,
          minScore,
        });
        searchResults.push(...results);
      }

      // Re-sort merged results
      searchResults.sort((a, b) => b.score - a.score);
      searchResults.splice(topK * 2);
    }

    // Re-rank by position
    const ranked = searchResults.map((r, i) => ({ ...r, rank: i + 1 }));

    // ── Step 2: build relevance map from search scores ─────────────────────────
    const relevanceMap = new Map<string, number>(
      ranked.map((r) => [r.entry.id, r.score]),
    );

    // ── Step 3: priority-rank all candidates and compress into context window ──
    const candidateEntries: VectorEntry[] = ranked.map((r) => r.entry);

    const contextWindow = prioritySystem.buildContextWindow(
      candidateEntries,
      maxTokens,
      relevanceMap,
    );

    return {
      queryId,
      agentId,
      queryTextHash: queryHash,
      totalCandidates: ranked.length,
      searchResults: ranked,
      contextWindow,
      durationMs: now() - t0,
    };
  }

  return {
    async retrieve(query) {
      // Async wrapper: future Bonsai embedding call will be awaited here
      return runRetrieval(query);
    },

    retrieveSync(query) {
      return runRetrieval(query);
    },
  };
}
