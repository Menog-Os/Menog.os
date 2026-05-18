// Bridge between the Bonsai runtime and the vector memory store.
// Generates embeddings (hash-based placeholder; swappable for Bonsai embed model),
// enforces per-agent entry limits, and exposes typed read/write operations.

import type { MemoryType, VectorEntry, VectorContextLoaderApi } from "../vector-context-loader/index.ts";
import { hashEmbed, hashText, estimateTokens } from "../vector-context-loader/index.ts";
import type { MemoryPrioritySystemApi } from "../memory-priority-system/index.ts";

// ── Write / delete requests ───────────────────────────────────────────────────

export interface MemoryWriteRequest {
  readonly agentId: string;
  readonly sessionId?: string;
  readonly memoryType: MemoryType;
  readonly content: string;
  readonly skillId?: string;
  readonly tags?: readonly string[];
}

// ── Stats ─────────────────────────────────────────────────────────────────────

export interface MemoryStats {
  readonly totalEntries: number;
  readonly totalTokens: number;
  readonly agentCount: number;
  readonly byType: Record<MemoryType, number>;
}

// ── API ───────────────────────────────────────────────────────────────────────

export interface SemanticMemoryBridgeApi {
  write(request: MemoryWriteRequest): string;          // returns entry id
  getById(id: string): VectorEntry | null;
  deleteById(id: string): boolean;
  listByAgent(agentId: string, memoryType?: MemoryType): readonly VectorEntry[];
  getStats(): MemoryStats;
}

// ── Per-type capacity defaults ────────────────────────────────────────────────
// Short-term is bounded tightly; long-term is larger; skill/agent moderate.

const TYPE_CAPACITY: Record<MemoryType, number> = {
  short_term: 50,
  long_term:  500,
  agent:      200,
  skill:      100,
};

// ── Factory ───────────────────────────────────────────────────────────────────

export function createSemanticMemoryBridge(
  vectorStore: VectorContextLoaderApi,
  prioritySystem: MemoryPrioritySystemApi,
  vectorDim: number,
  maxEntriesPerAgent = 1000,
): SemanticMemoryBridgeApi {

  // Enforce per-agent-per-type capacity: evict lowest-priority entry when over limit
  function enforceCapacity(agentId: string, memoryType: MemoryType): void {
    const typeMax = TYPE_CAPACITY[memoryType];
    const entries = vectorStore.listByAgent(agentId, memoryType);

    if (entries.length < typeMax) return;

    // Score and evict lowest-priority
    const ranked = prioritySystem.rankEntries(entries);
    const lowestPriority = ranked[ranked.length - 1];
    if (lowestPriority) {
      vectorStore.delete(lowestPriority.entry.id);
    }
  }

  function computeStats(): MemoryStats {
    const byType: Record<MemoryType, number> = {
      agent: 0, short_term: 0, long_term: 0, skill: 0,
    };
    const agents = new Set<string>();
    let totalTokens = 0;
    let totalEntries = 0;

    // We must iterate through all agent entries — we don't have a global listing,
    // so the bridge maintains its own agent registry.
    for (const agentId of knownAgents) {
      for (const type of Object.keys(byType) as MemoryType[]) {
        const entries = vectorStore.listByAgent(agentId, type);
        byType[type] += entries.length;
        totalEntries += entries.length;
        for (const e of entries) totalTokens += e.tokenCount;
        if (entries.length > 0) agents.add(agentId);
      }
    }

    return { totalEntries, totalTokens, agentCount: agents.size, byType };
  }

  const knownAgents = new Set<string>();

  return {
    write(request) {
      const { agentId, memoryType, content, sessionId, skillId, tags } = request;

      knownAgents.add(agentId);

      // Check global per-agent limit before type-level check
      const totalForAgent = vectorStore.count(agentId);
      if (totalForAgent >= maxEntriesPerAgent) {
        // Evict globally lowest-priority entry for this agent
        const allEntries = [
          ...vectorStore.listByAgent(agentId, "short_term"),
          ...vectorStore.listByAgent(agentId, "long_term"),
          ...vectorStore.listByAgent(agentId, "agent"),
          ...vectorStore.listByAgent(agentId, "skill"),
        ];
        const ranked = prioritySystem.rankEntries(allEntries);
        const oldest = ranked[ranked.length - 1];
        if (oldest) vectorStore.delete(oldest.entry.id);
      }

      // Per-type capacity
      enforceCapacity(agentId, memoryType);

      const embedding = hashEmbed(content, vectorDim);
      const textHash = hashText(content);
      const tokenCount = estimateTokens(content);

      return vectorStore.insert({
        agentId,
        sessionId: sessionId ?? null,
        memoryType,
        text: content,
        textHash,
        embedding,
        skillId: skillId ?? null,
        tags: tags ?? [],
        tokenCount,
      });
    },

    getById(id) {
      return vectorStore.getById(id);
    },

    deleteById(id) {
      return vectorStore.delete(id);
    },

    listByAgent(agentId, memoryType) {
      return vectorStore.listByAgent(agentId, memoryType);
    },

    getStats() {
      return computeStats();
    },
  };
}
