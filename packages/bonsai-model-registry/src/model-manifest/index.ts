import { z } from "zod";

// ── Enumerations ──────────────────────────────────────────────────────────────

export const BonsaiModelIdSchema = z.enum(["bonsai-8b", "bonsai-4b", "bonsai-1b7"]);
export type BonsaiModelId = z.infer<typeof BonsaiModelIdSchema>;

export const RuntimeBackendSchema = z.enum(["gguf", "mlx", "webgpu"]);
export type RuntimeBackend = z.infer<typeof RuntimeBackendSchema>;

export const QuantizationTypeSchema = z.enum(["Q4_K_M", "Q8_0", "F16", "F32", "none"]);
export type QuantizationType = z.infer<typeof QuantizationTypeSchema>;

export const InferenceCapabilitySchema = z.enum(["text-generation", "chat", "embedding", "code"]);
export type InferenceCapability = z.infer<typeof InferenceCapabilitySchema>;

// Sovereign classification: determines policy gate at load time.
// "restricted" requires an explicit policy ALLOW; "sensitive" requires user approval.
export const PolicyClassificationSchema = z.enum(["unrestricted", "standard", "restricted", "sensitive"]);
export type PolicyClassification = z.infer<typeof PolicyClassificationSchema>;

// ── Model entry schema ────────────────────────────────────────────────────────

export const ModelManifestEntrySchema = z.object({
  id: BonsaiModelIdSchema,
  displayName: z.string().min(1),
  sizeLabel: z.string().min(1),
  parameterCount: z.number().int().positive(),
  backend: RuntimeBackendSchema,
  quantization: QuantizationTypeSchema,
  memoryRequirementMb: z.number().int().positive(),
  contextLimit: z.number().int().positive(),
  inferenceCapabilities: z.array(InferenceCapabilitySchema).min(1),
  policyClassification: PolicyClassificationSchema,
  available: z.boolean(),
});

export type ModelManifestEntry = z.infer<typeof ModelManifestEntrySchema>;

// ── Static manifest ───────────────────────────────────────────────────────────
// Memory figures: GGUF Q4_K_M approximations; MLX F16; WebGPU is a placeholder.

export const BONSAI_MANIFEST: readonly ModelManifestEntry[] = Object.freeze([
  // ── Bonsai 8B ────────────────────────────────────────────────────────────
  {
    id: "bonsai-8b",
    displayName: "Bonsai 8B",
    sizeLabel: "8B",
    parameterCount: 8_000_000_000,
    backend: "gguf",
    quantization: "Q4_K_M",
    memoryRequirementMb: 5_000,
    contextLimit: 8192,
    inferenceCapabilities: ["text-generation", "chat", "code"],
    policyClassification: "standard",
    available: true,
  },
  {
    id: "bonsai-8b",
    displayName: "Bonsai 8B (MLX)",
    sizeLabel: "8B",
    parameterCount: 8_000_000_000,
    backend: "mlx",
    quantization: "F16",
    memoryRequirementMb: 16_000,
    contextLimit: 8192,
    inferenceCapabilities: ["text-generation", "chat", "code"],
    policyClassification: "standard",
    available: true,
  },
  {
    id: "bonsai-8b",
    displayName: "Bonsai 8B (WebGPU)",
    sizeLabel: "8B",
    parameterCount: 8_000_000_000,
    backend: "webgpu",
    quantization: "Q4_K_M",
    memoryRequirementMb: 6_000,
    contextLimit: 4096,
    inferenceCapabilities: ["text-generation", "chat"],
    policyClassification: "standard",
    available: false,
  },

  // ── Bonsai 4B ────────────────────────────────────────────────────────────
  {
    id: "bonsai-4b",
    displayName: "Bonsai 4B",
    sizeLabel: "4B",
    parameterCount: 4_000_000_000,
    backend: "gguf",
    quantization: "Q4_K_M",
    memoryRequirementMb: 2_500,
    contextLimit: 4096,
    inferenceCapabilities: ["text-generation", "chat", "code"],
    policyClassification: "unrestricted",
    available: true,
  },
  {
    id: "bonsai-4b",
    displayName: "Bonsai 4B (MLX)",
    sizeLabel: "4B",
    parameterCount: 4_000_000_000,
    backend: "mlx",
    quantization: "F16",
    memoryRequirementMb: 8_000,
    contextLimit: 4096,
    inferenceCapabilities: ["text-generation", "chat", "code"],
    policyClassification: "unrestricted",
    available: true,
  },
  {
    id: "bonsai-4b",
    displayName: "Bonsai 4B (WebGPU)",
    sizeLabel: "4B",
    parameterCount: 4_000_000_000,
    backend: "webgpu",
    quantization: "Q4_K_M",
    memoryRequirementMb: 3_000,
    contextLimit: 2048,
    inferenceCapabilities: ["text-generation", "chat"],
    policyClassification: "unrestricted",
    available: false,
  },

  // ── Bonsai 1.7B ──────────────────────────────────────────────────────────
  {
    id: "bonsai-1b7",
    displayName: "Bonsai 1.7B",
    sizeLabel: "1.7B",
    parameterCount: 1_700_000_000,
    backend: "gguf",
    quantization: "Q4_K_M",
    memoryRequirementMb: 1_100,
    contextLimit: 2048,
    inferenceCapabilities: ["text-generation", "chat", "embedding"],
    policyClassification: "unrestricted",
    available: true,
  },
  {
    id: "bonsai-1b7",
    displayName: "Bonsai 1.7B (MLX)",
    sizeLabel: "1.7B",
    parameterCount: 1_700_000_000,
    backend: "mlx",
    quantization: "F16",
    memoryRequirementMb: 3_400,
    contextLimit: 2048,
    inferenceCapabilities: ["text-generation", "chat", "embedding"],
    policyClassification: "unrestricted",
    available: true,
  },
  {
    id: "bonsai-1b7",
    displayName: "Bonsai 1.7B (WebGPU)",
    sizeLabel: "1.7B",
    parameterCount: 1_700_000_000,
    backend: "webgpu",
    quantization: "Q4_K_M",
    memoryRequirementMb: 1_400,
    contextLimit: 2048,
    inferenceCapabilities: ["text-generation", "chat"],
    policyClassification: "unrestricted",
    available: false,
  },
]);

// ── Manifest lookup helpers ───────────────────────────────────────────────────

export function getManifestEntries(id: BonsaiModelId): ModelManifestEntry[] {
  return BONSAI_MANIFEST.filter((e) => e.id === id);
}

export function getManifestEntry(id: BonsaiModelId, backend: RuntimeBackend): ModelManifestEntry | null {
  return BONSAI_MANIFEST.find((e) => e.id === id && e.backend === backend) ?? null;
}

export function getAllManifestEntries(): readonly ModelManifestEntry[] {
  return BONSAI_MANIFEST;
}
