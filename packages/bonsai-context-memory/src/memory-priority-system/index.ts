// Memory priority scoring and context window compression.
// Priority = weighted sum of recency, frequency, and semantic relevance.
// Context compression is greedy: highest-score entries fill the token budget first.

import type { MemoryType, VectorEntry } from "../vector-context-loader/index.ts";

// ── Priority weights per memory type ─────────────────────────────────────────
// Recency dominates short-term; relevance dominates long-term; agent memories
// balance all three; skill memories weight relevance most.

const WEIGHTS: Record<MemoryType, { recency: number; frequency: number; relevance: number }> = {
  short_term: { recency: 0.60, frequency: 0.10, relevance: 0.30 },
  long_term:  { recency: 0.10, frequency: 0.40, relevance: 0.50 },
  agent:      { recency: 0.20, frequency: 0.30, relevance: 0.50 },
  skill:      { recency: 0.30, frequency: 0.30, relevance: 0.40 },
};

// ── Score model ───────────────────────────────────────────────────────────────

export interface PriorityScore {
  readonly total: number;
  readonly recency: number;
  readonly frequency: number;
  readonly relevance: number;
}

export interface ScoredEntry {
  readonly entry: VectorEntry;
  readonly score: PriorityScore;
}

// ── Context window ────────────────────────────────────────────────────────────

export interface ContextWindow {
  readonly entries: readonly VectorEntry[];
  readonly totalTokens: number;
  readonly maxTokens: number;
  readonly compressionApplied: boolean;
  readonly droppedCount: number;
}

// ── API ───────────────────────────────────────────────────────────────────────

export interface MemoryPrioritySystemApi {
  score(entry: VectorEntry, relevanceScore?: number, queryTime?: number): PriorityScore;
  rankEntries(entries: readonly VectorEntry[], relevanceMap?: ReadonlyMap<string, number>): readonly ScoredEntry[];
  buildContextWindow(
    entries: readonly VectorEntry[],
    maxTokens: number,
    relevanceMap?: ReadonlyMap<string, number>,
  ): ContextWindow;
}

// ── Scoring functions ─────────────────────────────────────────────────────────

// Exponential decay: 1.0 at t=0, 0.9 after 1 h, 0.37 after 10 h, ~0 after 48 h
function recencyScore(lastAccessedAt: number, queryTime: number): number {
  const ageHours = (queryTime - lastAccessedAt) / (1000 * 3600);
  return Math.exp(-0.1 * Math.max(0, ageHours));
}

// Log-compressed frequency: 0 at 0 accesses, ~0.5 at 10, ~0.8 at 100
function frequencyScore(accessCount: number): number {
  return Math.log1p(accessCount) / Math.log1p(1000);
}

// ── Factory ───────────────────────────────────────────────────────────────────

export function createMemoryPrioritySystem(): MemoryPrioritySystemApi {
  function score(
    entry: VectorEntry,
    relevance = 0,
    queryTime = Date.now(),
  ): PriorityScore {
    const w = WEIGHTS[entry.memoryType];
    const r = recencyScore(entry.lastAccessedAt, queryTime);
    const f = frequencyScore(entry.accessCount);
    const total = w.recency * r + w.frequency * f + w.relevance * relevance;

    return {
      total: Math.min(1, Math.max(0, total)),
      recency: r,
      frequency: f,
      relevance,
    };
  }

  function rankEntries(
    entries: readonly VectorEntry[],
    relevanceMap: ReadonlyMap<string, number> = new Map(),
  ): readonly ScoredEntry[] {
    const qt = Date.now();
    const scored: ScoredEntry[] = entries.map((e) => ({
      entry: e,
      score: score(e, relevanceMap.get(e.id) ?? 0, qt),
    }));
    scored.sort((a, b) => b.score.total - a.score.total);
    return scored;
  }

  function buildContextWindow(
    entries: readonly VectorEntry[],
    maxTokens: number,
    relevanceMap: ReadonlyMap<string, number> = new Map(),
  ): ContextWindow {
    const ranked = rankEntries(entries, relevanceMap);
    const selected: VectorEntry[] = [];
    let totalTokens = 0;

    for (const { entry } of ranked) {
      if (totalTokens + entry.tokenCount > maxTokens) continue;
      selected.push(entry);
      totalTokens += entry.tokenCount;
    }

    const compressionApplied = selected.length < ranked.length;
    const droppedCount = ranked.length - selected.length;

    return {
      entries: selected,
      totalTokens,
      maxTokens,
      compressionApplied,
      droppedCount,
    };
  }

  return { score, rankEntries, buildContextWindow };
}
