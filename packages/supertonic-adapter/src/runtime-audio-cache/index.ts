import type { EventBusApi } from "@menog-os/event-bus";
import { createRuntimeEvent } from "@menog-os/event-bus";
import type { AudioFormat } from "../supertonic-adapter/index.ts";

// ── Cache entry ───────────────────────────────────────────────────────────────

export interface AudioCacheEntry {
  readonly key: string;
  readonly textHash: string;
  readonly voiceId: string;
  readonly format: AudioFormat;
  readonly audioBase64: string;
  readonly byteSize: number;
  readonly durationMs: number;
  readonly createdAt: number;
  readonly lastAccessedAt: number;
  readonly hitCount: number;
}

// ── Cache stats ───────────────────────────────────────────────────────────────

export interface AudioCacheStats {
  readonly size: number;
  readonly maxSize: number;
  readonly totalBytes: number;
  readonly hitCount: number;
  readonly missCount: number;
  readonly evictionCount: number;
  readonly hitRate: number;
}

// ── Cache key ─────────────────────────────────────────────────────────────────
// Never encodes the raw text — only its hash, plus synthesis params.

export function buildCacheKey(
  textHash: string,
  voiceId: string,
  format: AudioFormat,
  speed: number,
): string {
  return `${textHash}:${voiceId}:${format}:${speed.toFixed(2)}`;
}

// ── API ───────────────────────────────────────────────────────────────────────

export interface RuntimeAudioCacheApi {
  get(key: string): AudioCacheEntry | null;
  set(key: string, entry: Omit<AudioCacheEntry, "key" | "createdAt" | "lastAccessedAt" | "hitCount">): void;
  has(key: string): boolean;
  delete(key: string): boolean;
  clear(): void;
  getStats(): AudioCacheStats;
  listEntries(): readonly Omit<AudioCacheEntry, "audioBase64">[];
}

// ── LRU eviction ─────────────────────────────────────────────────────────────
// Simple insertion-order Map — evict oldest when over capacity.

// ── Factory ───────────────────────────────────────────────────────────────────

export function createRuntimeAudioCache(
  bus: EventBusApi,
  maxSize = 128,
): RuntimeAudioCacheApi {
  const store = new Map<string, AudioCacheEntry>();
  let totalBytes = 0;
  let hitCount = 0;
  let missCount = 0;
  let evictionCount = 0;

  function emit(type: string, payload: Record<string, unknown>): void {
    bus.publish(
      createRuntimeEvent({ type, source: "runtime-audio-cache", payload }),
    ).catch(() => {});
  }

  function evictOldest(): void {
    const oldest = store.keys().next().value as string | undefined;
    if (oldest === undefined) return;
    const entry = store.get(oldest)!;
    store.delete(oldest);
    totalBytes -= entry.byteSize;
    evictionCount++;

    emit("audio.cache.updated", {
      action: "evicted",
      key: oldest,
      textHash: entry.textHash,
      voiceId: entry.voiceId,
      byteSize: entry.byteSize,
      cacheSize: store.size,
      totalBytes,
    });
  }

  return {
    get(key) {
      const entry = store.get(key);
      if (!entry) {
        missCount++;
        return null;
      }

      hitCount++;
      const updated: AudioCacheEntry = {
        ...entry,
        lastAccessedAt: Date.now(),
        hitCount: entry.hitCount + 1,
      };
      // Refresh LRU position
      store.delete(key);
      store.set(key, updated);
      return updated;
    },

    set(key, data) {
      const existing = store.get(key);
      if (existing) {
        totalBytes -= existing.byteSize;
        store.delete(key);
      }

      while (store.size >= maxSize) {
        evictOldest();
      }

      const now = Date.now();
      const entry: AudioCacheEntry = {
        key,
        ...data,
        createdAt: now,
        lastAccessedAt: now,
        hitCount: 0,
      };

      store.set(key, entry);
      totalBytes += entry.byteSize;

      emit("audio.cache.updated", {
        action: "added",
        key,
        textHash: data.textHash,
        voiceId: data.voiceId,
        format: data.format,
        byteSize: data.byteSize,
        durationMs: data.durationMs,
        cacheSize: store.size,
        totalBytes,
      });
    },

    has(key) {
      return store.has(key);
    },

    delete(key) {
      const entry = store.get(key);
      if (!entry) return false;
      store.delete(key);
      totalBytes -= entry.byteSize;

      emit("audio.cache.updated", {
        action: "deleted",
        key,
        textHash: entry.textHash,
        cacheSize: store.size,
        totalBytes,
      });

      return true;
    },

    clear() {
      const count = store.size;
      store.clear();
      totalBytes = 0;

      emit("audio.cache.updated", {
        action: "cleared",
        clearedCount: count,
        cacheSize: 0,
        totalBytes: 0,
      });
    },

    getStats() {
      const total = hitCount + missCount;
      return {
        size: store.size,
        maxSize,
        totalBytes,
        hitCount,
        missCount,
        evictionCount,
        hitRate: total > 0 ? Math.round((hitCount / total) * 1000) / 10 : 0,
      };
    },

    listEntries() {
      return [...store.values()].map(({ audioBase64: _omit, ...rest }) => rest);
    },
  };
}
