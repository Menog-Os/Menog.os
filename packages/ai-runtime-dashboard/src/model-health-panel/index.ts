import type { ModelRegistryEntry, ModelHealthRecord, ModelManifestEntry } from "@menog-os/bonsai-model-registry";

// ── Types ─────────────────────────────────────────────────────────────────────

export interface ModelHealthSummary {
  readonly totalModels: number;
  readonly loadedCount: number;
  readonly failedCount: number;
  readonly totalCommittedMemoryMb: number;
  readonly avgInferenceCount: number;
  readonly models: readonly ModelHealthRow[];
}

export interface ModelHealthRow {
  readonly id: string;
  readonly displayName: string;
  readonly backend: string;
  readonly sizeLabel: string;
  readonly quantization: string;
  readonly memoryRequirementMb: number;
  readonly contextLimit: number;
  readonly policyClassification: string;
  readonly inferenceCapabilities: readonly string[];
  readonly status: string;
  readonly loadedAt: number | null;
  readonly failedAt: number | null;
  readonly failReason: string | null;
  readonly peakMemoryMb: number | null;
  readonly inferenceCount: number;
  readonly lastInferenceAt: number | null;
  readonly available: boolean;
}

// ── Builder ───────────────────────────────────────────────────────────────────

export function buildModelHealthSummary(
  entries: ModelRegistryEntry[],
  committedMemoryMb: number,
): ModelHealthSummary {
  const rows: ModelHealthRow[] = entries.map((e) => toRow(e.manifest, e.health, e.status));

  const loaded = rows.filter((r) => r.status === "loaded");
  const failed = rows.filter((r) => r.status === "failed");
  const totalInferences = rows.reduce((s, r) => s + r.inferenceCount, 0);

  return {
    totalModels: rows.length,
    loadedCount: loaded.length,
    failedCount: failed.length,
    totalCommittedMemoryMb: committedMemoryMb,
    avgInferenceCount: rows.length > 0 ? Math.round(totalInferences / rows.length) : 0,
    models: rows,
  };
}

function toRow(
  manifest: ModelManifestEntry,
  health: ModelHealthRecord | null,
  status: string,
): ModelHealthRow {
  return {
    id: manifest.id,
    displayName: manifest.displayName,
    backend: manifest.backend,
    sizeLabel: manifest.sizeLabel,
    quantization: manifest.quantization,
    memoryRequirementMb: manifest.memoryRequirementMb,
    contextLimit: manifest.contextLimit,
    policyClassification: manifest.policyClassification,
    inferenceCapabilities: manifest.inferenceCapabilities,
    available: manifest.available,
    status,
    loadedAt: health?.loadedAt ?? null,
    failedAt: health?.failedAt ?? null,
    failReason: health?.failReason ?? null,
    peakMemoryMb: health?.peakMemoryMb ?? null,
    inferenceCount: health?.inferenceCount ?? 0,
    lastInferenceAt: health?.lastInferenceAt ?? null,
  };
}
