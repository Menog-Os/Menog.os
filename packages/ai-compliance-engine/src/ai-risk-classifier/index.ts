// EU AI Act risk classification. No external calls — all rules are local.
// Tiers follow Regulation (EU) 2024/1689 (AI Act): unacceptable > high > limited > minimal.

// ── Types ─────────────────────────────────────────────────────────────────────

export type EuAiActRiskTier = "unacceptable" | "high" | "limited" | "minimal";

export interface RiskDimensionScore {
  readonly score: number;   // 0–1
  readonly reason: string;
  readonly weight: number;
}

export interface RiskClassification {
  readonly tier: EuAiActRiskTier;
  readonly compositeScore: number;  // 0–1 weighted average
  readonly dimensions: {
    readonly modelCapability: RiskDimensionScore;
    readonly taskType: RiskDimensionScore;
    readonly promptFlags: RiskDimensionScore;
    readonly agentType: RiskDimensionScore;
  };
  readonly requiresHumanOversight: boolean;
  readonly requiresTransparencyNotice: boolean;
  readonly blocked: boolean;
  readonly blockReason: string | null;
  readonly euAiActArticles: readonly string[];
}

export interface RiskClassificationInput {
  readonly modelId: string;
  readonly modelSizeLabel?: string;          // "8B" | "4B" | "1.7B"
  readonly taskType?: string;
  readonly agentType?: string;
  readonly promptFlags?: readonly string[];  // from prompt-risk-analysis
  readonly requestingCapabilities?: readonly string[];
}

// ── Scoring tables ────────────────────────────────────────────────────────────

const MODEL_CAPABILITY_SCORES: Record<string, number> = {
  "8b": 0.80,
  "4b": 0.55,
  "1b7": 0.30,
  "1.7b": 0.30,
};

const TASK_TYPE_SCORES: Record<string, number> = {
  reasoning:      0.75,
  coding:         0.65,
  general:        0.45,
  embedding:      0.40,
  summarization:  0.35,
  tts:            0.20,
};

const AGENT_TYPE_SCORES: Record<string, number> = {
  ORCHESTRATOR: 0.75,
  GATEWAY:      0.60,
  WORKER:       0.45,
  OBSERVER:     0.20,
};

// Prompt flag score contributions
const PROMPT_FLAG_SCORES: Record<string, number> = {
  pii:                      0.70,
  medical:                  0.80,
  legal:                    0.75,
  financial:                0.65,
  biometric:                0.90,
  employment:               0.80,
  education_assessment:     0.75,
  critical_infrastructure:  0.90,
  manipulation:             0.85,
  surveillance:             0.85,
  political:                0.60,
};

// Hard-block flags → always "unacceptable"
const UNACCEPTABLE_FLAGS = new Set([
  "mass_surveillance",
  "social_scoring",
  "subliminal_manipulation",
  "realtime_biometric_public",
  "emotion_recognition_workplace",
]);

// Dimension weights must sum to 1
const WEIGHTS = {
  modelCapability: 0.25,
  taskType:        0.25,
  promptFlags:     0.35,
  agentType:       0.15,
};

// ── Tier thresholds ───────────────────────────────────────────────────────────

function scoredTier(score: number): EuAiActRiskTier {
  if (score >= 0.75) return "high";
  if (score >= 0.40) return "limited";
  return "minimal";
}

function articleCitations(tier: EuAiActRiskTier, blocked: boolean, flags: readonly string[]): string[] {
  const arts: string[] = [];
  if (blocked) arts.push("Art. 5 (Prohibited AI practices)");
  if (tier === "high") arts.push("Art. 6 (High-risk AI classification)", "Art. 9 (Risk management system)");
  if (tier === "limited") arts.push("Art. 50 (Transparency obligations)");
  if (flags.includes("biometric")) arts.push("Art. 5(1)(a) (Real-time biometric)");
  if (flags.includes("medical")) arts.push("Annex III §1 (Medical devices)");
  if (flags.includes("employment")) arts.push("Annex III §4 (Employment systems)");
  if (flags.includes("critical_infrastructure")) arts.push("Annex III §2 (Critical infrastructure)");
  return arts;
}

// ── Factory ───────────────────────────────────────────────────────────────────

export interface AiRiskClassifierApi {
  classify(input: RiskClassificationInput): RiskClassification;
}

export function createAiRiskClassifier(): AiRiskClassifierApi {
  return {
    classify(input: RiskClassificationInput): RiskClassification {
      const flags = input.promptFlags ?? [];

      // Hard-block check
      const blockedFlag = flags.find((f) => UNACCEPTABLE_FLAGS.has(f));
      if (blockedFlag) {
        return buildBlocked(input, flags, blockedFlag);
      }

      // Dimension scores
      const sizeKey = (input.modelSizeLabel ?? "").toLowerCase().replace(/[^0-9b.]/g, "");
      const modelCapScore = MODEL_CAPABILITY_SCORES[sizeKey] ?? 0.45;
      const taskScore = TASK_TYPE_SCORES[input.taskType ?? "general"] ?? 0.45;
      const agentScore = AGENT_TYPE_SCORES[input.agentType ?? "WORKER"] ?? 0.45;

      const promptScore = flags.length === 0
        ? 0.10
        : Math.min(1, flags.reduce((max, f) => Math.max(max, PROMPT_FLAG_SCORES[f] ?? 0.20), 0));

      const composite =
        modelCapScore * WEIGHTS.modelCapability +
        taskScore     * WEIGHTS.taskType +
        promptScore   * WEIGHTS.promptFlags +
        agentScore    * WEIGHTS.agentType;

      const tier = scoredTier(composite);
      const requiresHumanOversight = tier === "high" || flags.some((f) => PROMPT_FLAG_SCORES[f] ?? 0 >= 0.80);
      const requiresTransparencyNotice = tier !== "minimal";

      return {
        tier,
        compositeScore: Math.round(composite * 1000) / 1000,
        dimensions: {
          modelCapability: {
            score: modelCapScore,
            reason: `Model size label "${input.modelSizeLabel ?? "unknown"}" → capability score`,
            weight: WEIGHTS.modelCapability,
          },
          taskType: {
            score: taskScore,
            reason: `Task type "${input.taskType ?? "general"}"`,
            weight: WEIGHTS.taskType,
          },
          promptFlags: {
            score: promptScore,
            reason: flags.length > 0 ? `Flags: ${flags.join(", ")}` : "No risk flags detected",
            weight: WEIGHTS.promptFlags,
          },
          agentType: {
            score: agentScore,
            reason: `Agent type "${input.agentType ?? "WORKER"}"`,
            weight: WEIGHTS.agentType,
          },
        },
        requiresHumanOversight,
        requiresTransparencyNotice,
        blocked: false,
        blockReason: null,
        euAiActArticles: articleCitations(tier, false, flags),
      };
    },
  };
}

function buildBlocked(
  input: RiskClassificationInput,
  flags: readonly string[],
  blockedFlag: string,
): RiskClassification {
  return {
    tier: "unacceptable",
    compositeScore: 1.0,
    dimensions: {
      modelCapability: { score: 1.0, reason: "N/A — hard block", weight: WEIGHTS.modelCapability },
      taskType:        { score: 1.0, reason: "N/A — hard block", weight: WEIGHTS.taskType },
      promptFlags:     { score: 1.0, reason: `Hard-block flag: ${blockedFlag}`, weight: WEIGHTS.promptFlags },
      agentType:       { score: 1.0, reason: "N/A — hard block", weight: WEIGHTS.agentType },
    },
    requiresHumanOversight: true,
    requiresTransparencyNotice: true,
    blocked: true,
    blockReason: `Prohibited practice detected: ${blockedFlag} (EU AI Act Art. 5)`,
    euAiActArticles: ["Art. 5 (Prohibited AI practices)", ...articleCitations("unacceptable", true, flags)],
  };
}
