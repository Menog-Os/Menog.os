// Local-only vector store with hash-based embedding.
// Embedding uses word-unigram + bigram hashing trick (bag-of-words with L2 norm).
// Semantic accuracy improves transparently when Bonsai embedding model is wired in.
// All search is flat cosine scan — correct for local-scale stores (< 50K entries).

import { createId, now } from "@menog-os/shared-types";

// ── Memory type ───────────────────────────────────────────────────────────────
// Defined here as the base module; imported by all upstream sub-modules.

export type MemoryType = "agent" | "short_term" | "long_term" | "skill";

export const MEMORY_TYPES: readonly MemoryType[] = ["agent", "short_term", "long_term", "skill"];

// ── Vector entry ──────────────────────────────────────────────────────────────

export interface VectorEntry {
  readonly id: string;
  readonly agentId: string;
  readonly sessionId: string | null;
  readonly memoryType: MemoryType;
  readonly text: string;
  readonly textHash: string;
  readonly embedding: Float32Array;
  readonly skillId: string | null;
  readonly tags: readonly string[];
  readonly tokenCount: number;
  readonly createdAt: number;
  readonly lastAccessedAt: number;
  readonly accessCount: number;
}

// ── Search ────────────────────────────────────────────────────────────────────

export interface VectorSearchResult {
  readonly entry: VectorEntry;
  readonly score: number; // cosine similarity in [0, 1]
  readonly rank: number;
}

export interface SearchOptions {
  readonly agentId?: string;
  readonly sessionId?: string;
  readonly memoryType?: MemoryType;
  readonly topK?: number;
  readonly minScore?: number;
}

// ── API ───────────────────────────────────────────────────────────────────────

export interface VectorContextLoaderApi {
  insert(entry: Omit<VectorEntry, "id" | "createdAt" | "lastAccessedAt" | "accessCount">): string;
  search(queryEmbedding: Float32Array, options?: SearchOptions): readonly VectorSearchResult[];
  getById(id: string): VectorEntry | null;
  delete(id: string): boolean;
  listByAgent(agentId: string, memoryType?: MemoryType): readonly VectorEntry[];
  count(agentId?: string): number;
  clear(agentId?: string): number;
}

// ── Text utilities ────────────────────────────────────────────────────────────

// djb2 hash — same algorithm used throughout the project
function djb2(s: string): number {
  let h = 5381;
  for (let i = 0; i < s.length; i++) {
    h = ((h << 5) + h) ^ (s.charCodeAt(i) & 0xff);
    h = h >>> 0;
  }
  return h;
}

export function hashText(text: string): string {
  return djb2(text).toString(16).padStart(8, "0");
}

export function estimateTokens(text: string): number {
  // ~4 chars per GPT token — conservative estimate
  return Math.max(1, Math.ceil(text.length / 4));
}

// ── Hash-based embedding ──────────────────────────────────────────────────────
// Hashing trick: word tokens mapped to vector buckets via djb2.
// Similar texts share word/bigram tokens → similar embeddings → high cosine similarity.
// Replace body with `await bonsaiProvider.embed(text)` when Bonsai embedding is wired in.

export function hashEmbed(text: string, dim: number): Float32Array {
  const vec = new Float32Array(dim);
  const words = text.toLowerCase().match(/\b[a-z0-9]+\b/g) ?? [];

  for (let wi = 0; wi < words.length; wi++) {
    const word = words[wi]!;

    // Unigram with full weight
    vec[djb2(word) % dim]! += 1.0;

    // Character trigrams for sub-word matching (handles morphological variants)
    for (let ci = 0; ci + 3 <= word.length; ci++) {
      const tri = word.slice(ci, ci + 3);
      vec[djb2(tri) % dim]! += 0.25;
    }

    // Bigram with following word
    const nextWord = words[wi + 1];
    if (nextWord !== undefined) {
      const bigram = word + "\x00" + nextWord;
      vec[djb2(bigram) % dim]! += 0.5;
    }
  }

  // L2 normalize
  let norm = 0;
  for (let i = 0; i < dim; i++) norm += (vec[i]!) ** 2;
  norm = Math.sqrt(norm) || 1;
  for (let i = 0; i < dim; i++) vec[i]! /= norm;

  return vec;
}

// ── Cosine similarity ─────────────────────────────────────────────────────────

export function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  let dot = 0;
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) dot += (a[i]!) * (b[i]!);
  // Embeddings are already L2-normalised so ||a||=||b||=1 → cosine = dot
  return Math.max(0, Math.min(1, dot));
}

// ── Factory ───────────────────────────────────────────────────────────────────

export function createVectorContextLoader(vectorDim = 128): VectorContextLoaderApi {
  const store = new Map<string, VectorEntry>();

  function touchEntry(entry: VectorEntry): VectorEntry {
    const updated: VectorEntry = {
      ...entry,
      lastAccessedAt: now(),
      accessCount: entry.accessCount + 1,
    };
    store.set(entry.id, updated);
    return updated;
  }

  return {
    insert(data) {
      const id = createId("mem");
      const t = now();
      const entry: VectorEntry = {
        id,
        agentId: data.agentId,
        sessionId: data.sessionId,
        memoryType: data.memoryType,
        text: data.text,
        textHash: data.textHash,
        embedding: data.embedding,
        skillId: data.skillId,
        tags: data.tags,
        tokenCount: data.tokenCount,
        createdAt: t,
        lastAccessedAt: t,
        accessCount: 0,
      };
      store.set(id, entry);
      return id;
    },

    search(queryEmbedding, options = {}) {
      const { agentId, sessionId, memoryType, topK = 10, minScore = 0 } = options;

      const results: VectorSearchResult[] = [];

      for (const entry of store.values()) {
        if (agentId && entry.agentId !== agentId) continue;
        if (sessionId && entry.sessionId !== sessionId) continue;
        if (memoryType && entry.memoryType !== memoryType) continue;

        if (entry.embedding.length !== queryEmbedding.length) continue;

        const score = cosineSimilarity(queryEmbedding, entry.embedding);
        if (score >= minScore) {
          results.push({ entry: touchEntry(entry), score, rank: 0 });
        }
      }

      results.sort((a, b) => b.score - a.score);
      const topResults = results.slice(0, topK);
      return topResults.map((r, i) => ({ ...r, rank: i + 1 }));
    },

    getById(id) {
      const entry = store.get(id);
      if (!entry) return null;
      return touchEntry(entry);
    },

    delete(id) {
      return store.delete(id);
    },

    listByAgent(agentId, memoryType) {
      const result: VectorEntry[] = [];
      for (const entry of store.values()) {
        if (entry.agentId !== agentId) continue;
        if (memoryType && entry.memoryType !== memoryType) continue;
        result.push(entry);
      }
      result.sort((a, b) => b.createdAt - a.createdAt);
      return result;
    },

    count(agentId) {
      if (!agentId) return store.size;
      let n = 0;
      for (const entry of store.values()) {
        if (entry.agentId === agentId) n++;
      }
      return n;
    },

    clear(agentId) {
      if (!agentId) {
        const n = store.size;
        store.clear();
        return n;
      }
      let n = 0;
      for (const [id, entry] of store.entries()) {
        if (entry.agentId === agentId) {
          store.delete(id);
          n++;
        }
      }
      return n;
    },
  };
}
