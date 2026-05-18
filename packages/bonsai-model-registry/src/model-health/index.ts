import type { BonsaiModelId, RuntimeBackend } from "../model-manifest/index.ts";

// ── Model lifecycle states ────────────────────────────────────────────────────

export type ModelStatus = "unloaded" | "loading" | "loaded" | "failed" | "unloading";

export interface ModelHealthRecord {
  readonly modelId: BonsaiModelId;
  readonly backend: RuntimeBackend;
  readonly status: ModelStatus;
  readonly loadedAt: number | null;
  readonly failedAt: number | null;
  readonly failReason: string | null;
  readonly peakMemoryMb: number | null;
  readonly inferenceCount: number;
  readonly lastInferenceAt: number | null;
}

// ── Runtime key ──────────────────────────────────────────────────────────────

function key(modelId: BonsaiModelId, backend: RuntimeBackend): string {
  return `${modelId}::${backend}`;
}

// ── ModelHealthTracker ────────────────────────────────────────────────────────

export interface ModelHealthTrackerApi {
  getRecord(modelId: BonsaiModelId, backend: RuntimeBackend): ModelHealthRecord | null;
  getAllRecords(): ModelHealthRecord[];
  setStatus(modelId: BonsaiModelId, backend: RuntimeBackend, status: ModelStatus, meta?: { failReason?: string }): void;
  recordInference(modelId: BonsaiModelId, backend: RuntimeBackend, memoryMb?: number): void;
  reset(modelId: BonsaiModelId, backend: RuntimeBackend): void;
}

export function createModelHealthTracker(): ModelHealthTrackerApi {
  const store = new Map<string, ModelHealthRecord>();

  function get(modelId: BonsaiModelId, backend: RuntimeBackend): ModelHealthRecord {
    const k = key(modelId, backend);
    return store.get(k) ?? {
      modelId,
      backend,
      status: "unloaded",
      loadedAt: null,
      failedAt: null,
      failReason: null,
      peakMemoryMb: null,
      inferenceCount: 0,
      lastInferenceAt: null,
    };
  }

  return {
    getRecord(modelId, backend) {
      return store.get(key(modelId, backend)) ?? null;
    },

    getAllRecords() {
      return [...store.values()];
    },

    setStatus(modelId, backend, status, meta = {}) {
      const prev = get(modelId, backend);
      const now = Date.now();
      store.set(key(modelId, backend), {
        ...prev,
        status,
        loadedAt: status === "loaded" ? now : prev.loadedAt,
        failedAt: status === "failed" ? now : prev.failedAt,
        failReason: status === "failed" ? (meta.failReason ?? "unknown") : prev.failReason,
      });
    },

    recordInference(modelId, backend, memoryMb) {
      const prev = get(modelId, backend);
      store.set(key(modelId, backend), {
        ...prev,
        inferenceCount: prev.inferenceCount + 1,
        lastInferenceAt: Date.now(),
        peakMemoryMb:
          memoryMb != null
            ? Math.max(prev.peakMemoryMb ?? 0, memoryMb)
            : prev.peakMemoryMb,
      });
    },

    reset(modelId, backend) {
      store.delete(key(modelId, backend));
    },
  };
}
