import type { PolicyEngineApi, EvaluationRequest } from "@menog-os/policy-engine";
import type { ModelManifestEntry, InferenceCapability, PolicyClassification } from "../model-manifest/index.ts";

// ── Capability resolution result ──────────────────────────────────────────────

export interface CapabilityResolution {
  readonly allowed: boolean;
  readonly verdict: "ALLOW" | "DENY" | "REQUIRE_USER_APPROVAL";
  readonly reason: string;
  readonly capability: InferenceCapability;
  readonly policyClassification: PolicyClassification;
}

export interface LoadAuthorization {
  readonly authorized: boolean;
  readonly verdict: "ALLOW" | "DENY" | "REQUIRE_USER_APPROVAL";
  readonly reason: string;
  readonly riskLevel: string;
}

// ── Capability layer ──────────────────────────────────────────────────────────

export interface ModelCapabilityLayerApi {
  resolveCapability(
    agentId: string,
    entry: ModelManifestEntry,
    capability: InferenceCapability,
    correlationId?: string,
  ): CapabilityResolution;

  authorizeLoad(
    agentId: string,
    entry: ModelManifestEntry,
    correlationId?: string,
  ): LoadAuthorization;

  getSupportedCapabilities(entry: ModelManifestEntry): readonly InferenceCapability[];
}

// ── Policy resource naming convention ────────────────────────────────────────
// Follows the pattern used across policy-engine evaluations.

function modelResource(entry: ModelManifestEntry): string {
  return `model://${entry.id}/${entry.backend}`;
}

// ── Factory ───────────────────────────────────────────────────────────────────

export function createModelCapabilityLayer(policyEngine: PolicyEngineApi): ModelCapabilityLayerApi {
  return {
    resolveCapability(agentId, entry, capability, correlationId) {
      const request: EvaluationRequest = {
        agentId,
        action: "infer",
        capability: `model.infer.${capability}`,
        resource: modelResource(entry),
        context: {
          modelId: entry.id,
          backend: entry.backend,
          policyClassification: entry.policyClassification,
        },
        correlationId,
      };

      const decision = policyEngine.evaluate(request);

      return {
        allowed: decision.verdict === "ALLOW",
        verdict: decision.verdict,
        reason: decision.reason,
        capability,
        policyClassification: entry.policyClassification,
      };
    },

    authorizeLoad(agentId, entry, correlationId) {
      const request: EvaluationRequest = {
        agentId,
        action: "load",
        capability: `model.load.${entry.policyClassification}`,
        resource: modelResource(entry),
        context: {
          modelId: entry.id,
          backend: entry.backend,
          memoryRequirementMb: entry.memoryRequirementMb,
          policyClassification: entry.policyClassification,
        },
        correlationId,
      };

      const decision = policyEngine.evaluate(request);

      return {
        authorized: decision.verdict === "ALLOW",
        verdict: decision.verdict,
        reason: decision.reason,
        riskLevel: decision.riskLevel,
      };
    },

    getSupportedCapabilities(entry) {
      return entry.inferenceCapabilities;
    },
  };
}
