import type { EuAiActRiskTier } from "../ai-risk-classifier/index.ts";

// ── Types ─────────────────────────────────────────────────────────────────────

export interface ModelPolicyRule {
  readonly modelId: string;      // "bonsai-8b" | "bonsai-4b" | "bonsai-1b7" | "*"
  readonly backend?: string;     // "gguf" | "mlx" | "webgpu" — undefined = all
  readonly allowedTaskTypes: readonly string[];  // empty = all allowed
  readonly deniedTaskTypes: readonly string[];
  readonly maxRiskTier: EuAiActRiskTier;
  readonly maxTokens: number | null;
  readonly localOnly: boolean;   // always true in this system
  readonly requireOversightForTier: EuAiActRiskTier;
  readonly runtimeRestrictions: readonly string[];  // "no_pii" | "no_medical" | "no_legal" | "no_biometric"
  readonly allowedAgentTypes: readonly string[];    // empty = all allowed
}

export interface PolicyEvaluation {
  readonly allowed: boolean;
  readonly reason: string;
  readonly matchedRuleId: string | null;
  readonly appliedRestrictions: readonly string[];
  readonly oversightRequired: boolean;
}

export interface ModelPolicyEngineApi {
  addRule(id: string, rule: ModelPolicyRule): void;
  removeRule(id: string): void;
  getRule(id: string): ModelPolicyRule | null;
  listRules(): ReadonlyArray<{ id: string; rule: ModelPolicyRule }>;

  evaluate(
    modelId: string,
    backend: string | undefined,
    taskType: string | undefined,
    riskTier: EuAiActRiskTier,
    agentType: string | undefined,
    promptFlags: readonly string[],
  ): PolicyEvaluation;
}

// ── Default rules ─────────────────────────────────────────────────────────────

const TIER_ORDER: EuAiActRiskTier[] = ["minimal", "limited", "high", "unacceptable"];

function tierExceeds(actual: EuAiActRiskTier, max: EuAiActRiskTier): boolean {
  return TIER_ORDER.indexOf(actual) > TIER_ORDER.indexOf(max);
}

const RESTRICTION_FLAG_MAP: Record<string, string> = {
  no_pii:        "pii",
  no_medical:    "medical",
  no_legal:      "legal",
  no_biometric:  "biometric",
  no_financial:  "financial",
  no_surveillance: "surveillance",
  no_employment: "employment",
};

// ── Factory ───────────────────────────────────────────────────────────────────

export function createModelPolicyEngine(): ModelPolicyEngineApi {
  const rules = new Map<string, ModelPolicyRule>();

  // Seed default policy rules for the three Bonsai model families
  const defaults: Array<[string, ModelPolicyRule]> = [
    [
      "default-bonsai-8b",
      {
        modelId: "bonsai-8b",
        allowedTaskTypes: [],
        deniedTaskTypes: [],
        maxRiskTier: "high",
        maxTokens: 32_768,
        localOnly: true,
        requireOversightForTier: "high",
        runtimeRestrictions: ["no_biometric"],
        allowedAgentTypes: [],
      },
    ],
    [
      "default-bonsai-4b",
      {
        modelId: "bonsai-4b",
        allowedTaskTypes: [],
        deniedTaskTypes: [],
        maxRiskTier: "limited",
        maxTokens: 16_384,
        localOnly: true,
        requireOversightForTier: "high",
        runtimeRestrictions: ["no_biometric"],
        allowedAgentTypes: [],
      },
    ],
    [
      "default-bonsai-1b7",
      {
        modelId: "bonsai-1b7",
        allowedTaskTypes: ["general", "summarization", "tts", "embedding"],
        deniedTaskTypes: ["reasoning"],
        maxRiskTier: "minimal",
        maxTokens: 8_192,
        localOnly: true,
        requireOversightForTier: "high",
        runtimeRestrictions: ["no_biometric", "no_medical", "no_legal"],
        allowedAgentTypes: [],
      },
    ],
    [
      "wildcard-global",
      {
        modelId: "*",
        allowedTaskTypes: [],
        deniedTaskTypes: [],
        maxRiskTier: "high",
        maxTokens: null,
        localOnly: true,
        requireOversightForTier: "high",
        runtimeRestrictions: [],
        allowedAgentTypes: [],
      },
    ],
  ];

  for (const [id, rule] of defaults) {
    rules.set(id, rule);
  }

  function findRule(modelId: string, backend?: string): { id: string; rule: ModelPolicyRule } | null {
    // Exact model match first (any backend or specific backend)
    for (const [id, rule] of rules) {
      if (rule.modelId === modelId) {
        if (!rule.backend || rule.backend === backend) return { id, rule };
      }
    }
    // Wildcard fallback
    for (const [id, rule] of rules) {
      if (rule.modelId === "*") return { id, rule };
    }
    return null;
  }

  return {
    addRule(id, rule) {
      rules.set(id, rule);
    },

    removeRule(id) {
      rules.delete(id);
    },

    getRule(id) {
      return rules.get(id) ?? null;
    },

    listRules() {
      return Array.from(rules.entries()).map(([id, rule]) => ({ id, rule }));
    },

    evaluate(modelId, backend, taskType, riskTier, agentType, promptFlags) {
      const match = findRule(modelId, backend);
      if (!match) {
        return {
          allowed: false,
          reason: `No policy rule for model "${modelId}"`,
          matchedRuleId: null,
          appliedRestrictions: [],
          oversightRequired: false,
        };
      }

      const { id, rule } = match;

      // Risk tier ceiling
      if (tierExceeds(riskTier, rule.maxRiskTier)) {
        return {
          allowed: false,
          reason: `Risk tier "${riskTier}" exceeds model ceiling "${rule.maxRiskTier}"`,
          matchedRuleId: id,
          appliedRestrictions: rule.runtimeRestrictions,
          oversightRequired: false,
        };
      }

      // Denied task types
      if (taskType && rule.deniedTaskTypes.includes(taskType)) {
        return {
          allowed: false,
          reason: `Task type "${taskType}" is explicitly denied for ${modelId}`,
          matchedRuleId: id,
          appliedRestrictions: rule.runtimeRestrictions,
          oversightRequired: false,
        };
      }

      // Allowed task types (if non-empty, acts as allowlist)
      if (rule.allowedTaskTypes.length > 0 && taskType && !rule.allowedTaskTypes.includes(taskType)) {
        return {
          allowed: false,
          reason: `Task type "${taskType}" not in allowlist for ${modelId}`,
          matchedRuleId: id,
          appliedRestrictions: rule.runtimeRestrictions,
          oversightRequired: false,
        };
      }

      // Agent type check
      if (rule.allowedAgentTypes.length > 0 && agentType && !rule.allowedAgentTypes.includes(agentType)) {
        return {
          allowed: false,
          reason: `Agent type "${agentType}" not permitted for ${modelId}`,
          matchedRuleId: id,
          appliedRestrictions: rule.runtimeRestrictions,
          oversightRequired: false,
        };
      }

      // Runtime restriction violations
      const violations: string[] = [];
      for (const restriction of rule.runtimeRestrictions) {
        const flag = RESTRICTION_FLAG_MAP[restriction];
        if (flag && promptFlags.includes(flag)) {
          violations.push(restriction);
        }
      }
      if (violations.length > 0) {
        return {
          allowed: false,
          reason: `Runtime restriction(s) violated: ${violations.join(", ")}`,
          matchedRuleId: id,
          appliedRestrictions: rule.runtimeRestrictions,
          oversightRequired: false,
        };
      }

      // Oversight requirement
      const oversightRequired = tierExceeds(riskTier, rule.requireOversightForTier)
        || riskTier === rule.requireOversightForTier;

      return {
        allowed: true,
        reason: `Policy rule "${id}" permits this operation`,
        matchedRuleId: id,
        appliedRestrictions: rule.runtimeRestrictions,
        oversightRequired,
      };
    },
  };
}
