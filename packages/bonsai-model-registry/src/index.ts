import { createRuntimeEvent } from "@menog-os/event-bus";
import type { EventBusApi } from "@menog-os/event-bus";
import type { PolicyEngineApi } from "@menog-os/policy-engine";

import {
  getAllManifestEntries,
  getManifestEntry,
  getManifestEntries,
  BONSAI_MANIFEST,
} from "./model-manifest/index.ts";
import type {
  ModelManifestEntry,
  BonsaiModelId,
  RuntimeBackend,
  InferenceCapability,
} from "./model-manifest/index.ts";

import { createModelHealthTracker } from "./model-health/index.ts";
import type { ModelHealthRecord, ModelStatus } from "./model-health/index.ts";

import { createModelCapabilityLayer } from "./model-capability-layer/index.ts";
import type { CapabilityResolution, LoadAuthorization } from "./model-capability-layer/index.ts";

// Re-export sub-module types for consumers
export type { ModelManifestEntry, BonsaiModelId, RuntimeBackend, InferenceCapability };
export type { ModelHealthRecord, ModelStatus };
export type { CapabilityResolution, LoadAuthorization };
export {
  getAllManifestEntries,
  getManifestEntry,
  getManifestEntries,
  BONSAI_MANIFEST,
};

// ── Event types ───────────────────────────────────────────────────────────────

export const ModelEventTypes = {
  MODEL_LOADED: "model.loaded",
  MODEL_UNLOADED: "model.unloaded",
  MODEL_FAILED: "model.failed",
  MODEL_MEMORY_WARNING: "model.memory.warning",
} as const;

// ── Registry view (read-side snapshot) ───────────────────────────────────────

export interface ModelRegistryEntry {
  readonly manifest: ModelManifestEntry;
  readonly health: ModelHealthRecord | null;
  readonly status: ModelStatus;
}

// ── Options / API ─────────────────────────────────────────────────────────────

export interface BonsaiModelRegistryOptions {
  bus: EventBusApi;
  policyEngine: PolicyEngineApi;
  /** MB threshold above which a model.memory.warning event is emitted at load. */
  memoryWarningThresholdMb?: number;
}

export interface BonsaiModelRegistryApi {
  /** Load a model variant, running policy check and emitting lifecycle events. */
  load(
    modelId: BonsaiModelId,
    backend: RuntimeBackend,
    requestingAgentId?: string,
    correlationId?: string,
  ): Promise<{ success: boolean; reason?: string }>;

  /** Unload a currently-loaded model variant. */
  unload(
    modelId: BonsaiModelId,
    backend: RuntimeBackend,
    correlationId?: string,
  ): Promise<void>;

  /** Mark a model as failed from an external runtime. */
  markFailed(
    modelId: BonsaiModelId,
    backend: RuntimeBackend,
    reason: string,
    correlationId?: string,
  ): void;

  /** Record an inference event against a loaded model. */
  recordInference(
    modelId: BonsaiModelId,
    backend: RuntimeBackend,
    memoryMb?: number,
  ): void;

  /** Resolve whether an agent may invoke a specific inference capability. */
  resolveCapability(
    agentId: string,
    modelId: BonsaiModelId,
    backend: RuntimeBackend,
    capability: InferenceCapability,
    correlationId?: string,
  ): CapabilityResolution | null;

  /** Snapshot of all manifest entries enriched with live health state. */
  listModels(): ModelRegistryEntry[];

  /** Single entry lookup. */
  getModel(modelId: BonsaiModelId, backend: RuntimeBackend): ModelRegistryEntry | null;

  /** All currently-loaded models. */
  getLoadedModels(): ModelRegistryEntry[];

  /** Total memory committed by loaded models, in MB. */
  totalCommittedMemoryMb(): number;
}

// ── Factory ───────────────────────────────────────────────────────────────────

export function createBonsaiModelRegistry(
  options: BonsaiModelRegistryOptions,
): BonsaiModelRegistryApi {
  const { bus, policyEngine, memoryWarningThresholdMb = 8_000 } = options;

  const healthTracker = createModelHealthTracker();
  const capabilityLayer = createModelCapabilityLayer(policyEngine);

  function emit(
    type: string,
    payload: Record<string, unknown>,
    priority: "low" | "normal" | "high" | "critical" = "normal",
    correlationId?: string,
  ): void {
    bus.publish(
      createRuntimeEvent({ type, source: "bonsai-model-registry", priority, payload, correlationId }),
    ).catch(() => {});
  }

  function toEntry(manifest: ModelManifestEntry): ModelRegistryEntry {
    const health = healthTracker.getRecord(manifest.id, manifest.backend);
    return {
      manifest,
      health,
      status: health?.status ?? "unloaded",
    };
  }

  return {
    async load(modelId, backend, requestingAgentId = "system", correlationId) {
      const manifest = getManifestEntry(modelId, backend);
      if (!manifest) {
        return { success: false, reason: `No manifest entry for ${modelId}/${backend}` };
      }

      if (!manifest.available) {
        return { success: false, reason: `${manifest.displayName} is not yet available (placeholder)` };
      }

      healthTracker.setStatus(modelId, backend, "loading");

      // Policy gate: evaluate before committing memory
      const auth: LoadAuthorization = capabilityLayer.authorizeLoad(
        requestingAgentId,
        manifest,
        correlationId,
      );

      if (!auth.authorized) {
        healthTracker.setStatus(modelId, backend, "failed", {
          failReason: `policy denied: ${auth.reason}`,
        });
        emit(
          ModelEventTypes.MODEL_FAILED,
          {
            modelId,
            backend,
            displayName: manifest.displayName,
            reason: `policy denied: ${auth.reason}`,
            verdict: auth.verdict,
          },
          "high",
          correlationId,
        );
        return { success: false, reason: `Policy denied load: ${auth.reason}` };
      }

      // Memory pressure warning emitted before completing load
      if (manifest.memoryRequirementMb >= memoryWarningThresholdMb) {
        emit(
          ModelEventTypes.MODEL_MEMORY_WARNING,
          {
            modelId,
            backend,
            displayName: manifest.displayName,
            memoryRequirementMb: manifest.memoryRequirementMb,
            thresholdMb: memoryWarningThresholdMb,
          },
          "high",
          correlationId,
        );
      }

      healthTracker.setStatus(modelId, backend, "loaded");

      emit(
        ModelEventTypes.MODEL_LOADED,
        {
          modelId,
          backend,
          displayName: manifest.displayName,
          quantization: manifest.quantization,
          memoryRequirementMb: manifest.memoryRequirementMb,
          contextLimit: manifest.contextLimit,
          policyClassification: manifest.policyClassification,
          inferenceCapabilities: manifest.inferenceCapabilities,
        },
        "normal",
        correlationId,
      );

      return { success: true };
    },

    async unload(modelId, backend, correlationId) {
      const manifest = getManifestEntry(modelId, backend);
      healthTracker.setStatus(modelId, backend, "unloading");
      healthTracker.setStatus(modelId, backend, "unloaded");

      emit(
        ModelEventTypes.MODEL_UNLOADED,
        {
          modelId,
          backend,
          displayName: manifest?.displayName ?? modelId,
        },
        "normal",
        correlationId,
      );
    },

    markFailed(modelId, backend, reason, correlationId) {
      const manifest = getManifestEntry(modelId, backend);
      healthTracker.setStatus(modelId, backend, "failed", { failReason: reason });

      emit(
        ModelEventTypes.MODEL_FAILED,
        {
          modelId,
          backend,
          displayName: manifest?.displayName ?? modelId,
          reason,
        },
        "high",
        correlationId,
      );
    },

    recordInference(modelId, backend, memoryMb) {
      healthTracker.recordInference(modelId, backend, memoryMb);
    },

    resolveCapability(agentId, modelId, backend, capability, correlationId) {
      const manifest = getManifestEntry(modelId, backend);
      if (!manifest) return null;
      return capabilityLayer.resolveCapability(agentId, manifest, capability, correlationId);
    },

    listModels() {
      return getAllManifestEntries().map(toEntry);
    },

    getModel(modelId, backend) {
      const manifest = getManifestEntry(modelId, backend);
      if (!manifest) return null;
      return toEntry(manifest);
    },

    getLoadedModels() {
      return getAllManifestEntries()
        .map(toEntry)
        .filter((e) => e.status === "loaded");
    },

    totalCommittedMemoryMb() {
      return getAllManifestEntries()
        .filter((m) => {
          const h = healthTracker.getRecord(m.id, m.backend);
          return h?.status === "loaded";
        })
        .reduce((sum, m) => sum + m.memoryRequirementMb, 0);
    },
  };
}
