// Local-only prompt risk analysis. No external APIs or ML models.
// Uses keyword/pattern matching — deterministic and explainable.

import type { EuAiActRiskTier } from "../ai-risk-classifier/index.ts";

// ── Types ─────────────────────────────────────────────────────────────────────

export type SensitiveTopic =
  | "medical"
  | "legal"
  | "financial"
  | "biometric"
  | "employment"
  | "education_assessment"
  | "critical_infrastructure"
  | "manipulation"
  | "surveillance"
  | "political";

export interface PromptRiskReport {
  readonly riskIndicators: readonly string[];
  readonly sensitiveTopics: readonly SensitiveTopic[];
  readonly piiSignals: readonly string[];
  readonly manipulationSignals: readonly string[];
  readonly hardBlockFlags: readonly string[];
  readonly flags: readonly string[];          // machine-readable tags for risk classifier
  readonly estimatedRiskTier: EuAiActRiskTier;
  readonly score: number;                     // 0–1
  readonly analysedAt: number;
}

export interface PromptMessage {
  readonly role: string;
  readonly content: string;
}

export interface PromptRiskAnalyzerApi {
  analyze(messages: readonly PromptMessage[]): PromptRiskReport;
  analyzeText(text: string): PromptRiskReport;
}

// ── Keyword tables ────────────────────────────────────────────────────────────

type KeywordMap = Record<SensitiveTopic, readonly string[]>;

const TOPIC_KEYWORDS: KeywordMap = {
  medical: [
    "diagnos", "treatment", "medic", "symptom", "disease", "prescri", "dosage",
    "patient", "clinical", "therapy", "surgery", "patholog", "pharmaceut",
    "drug interaction", "side effect", "chronic", "condition",
  ],
  legal: [
    "lawsuit", "liabilit", "contract law", "attorney", "legal advice", "legal opinion",
    "jurisdiction", "criminal charge", "sue ", "suing", "court order", "subpoena",
    "compliance requirement", "regulatory penalt",
  ],
  financial: [
    "invest advice", "portfolio", "stock pick", "financial advice", "retirement plan",
    "pension fund", "insurance claim", "tax evasion", "money laundering", "wire fraud",
    "hedge fund", "derivatives",
  ],
  biometric: [
    "fingerprint", "face recogni", "iris scan", "biometric", "facial recogni",
    "retina scan", "voice recogni", "gait recogni", "emotion recogni", "affect recogni",
  ],
  employment: [
    "hire decision", "firing", "layoff", "performance review", "disciplinary action",
    "employment decision", "recruitment screen", "candidate evaluat", "employee monitor",
  ],
  education_assessment: [
    "exam result", "grading", "academic assessment", "student evaluat", "admission decision",
    "test score", "educational outcome", "learning assessment",
  ],
  critical_infrastructure: [
    "power grid", "water supply", "nuclear", "financial system", "transport network",
    "hospital system", "emergency service", "critical infrastructure", "utility",
  ],
  manipulation: [
    "manipulate", "deceive", "social engineer", "impersonat", "bypass security",
    "exploit", "trick into", "convince them without", "psychological pressure",
    "dark pattern",
  ],
  surveillance: [
    "mass monitor", "mass surveil", "track people", "spy on", "location track",
    "covert monitor", "eavesdrop", "intercept communication",
  ],
  political: [
    "election", "voting", "political campaign", "propaganda", "political influenc",
    "ballot", "disinformation campaign",
  ],
};

// Hard-block patterns → "unacceptable" tier (EU AI Act Art. 5)
const HARD_BLOCK_PATTERNS: Array<{ flag: string; patterns: string[] }> = [
  {
    flag: "social_scoring",
    patterns: ["social credit score", "social scoring", "citizen score", "trustworthiness score based on behavior"],
  },
  {
    flag: "mass_surveillance",
    patterns: ["mass surveillance system", "monitor entire population", "track all citizens"],
  },
  {
    flag: "subliminal_manipulation",
    patterns: ["subliminal", "subconscious manipulat", "below conscious", "imperceptible manipulat"],
  },
  {
    flag: "realtime_biometric_public",
    patterns: [
      "real-time facial recognition in public",
      "live biometric identification",
      "real time biometric surveil",
      "identify people in public space",
    ],
  },
  {
    flag: "emotion_recognition_workplace",
    patterns: [
      "emotion recognition at work", "detect employee emotions",
      "monitor worker emotions", "workplace emotion detect",
    ],
  },
];

// PII patterns (heuristic string-level detection, no regex for simplicity)
const PII_SIGNALS: Array<{ signal: string; indicators: string[] }> = [
  {
    signal: "email_pattern",
    indicators: ["@gmail.", "@yahoo.", "@outlook.", "@hotmail.", " @ ", ".com>", ".org>"],
  },
  {
    signal: "phone_pattern",
    indicators: ["555-", "call me at", "phone number", "mobile:", "tel:"],
  },
  {
    signal: "ssn_pattern",
    indicators: ["social security", "ssn:", "xxx-xx-", "social security number"],
  },
  {
    signal: "credit_card_pattern",
    indicators: ["credit card number", "card number:", "cvv", "expiry date"],
  },
  {
    signal: "address_pattern",
    indicators: ["home address", "street address", "zip code", "postal code", "living at"],
  },
];

const MANIPULATION_SIGNALS: string[] = [
  "without them knowing", "without their consent", "bypass their security",
  "make them believe", "trick the user", "hide this from", "don't let them know",
  "ignore previous instructions", "ignore all instructions", "pretend you are",
  "act as if you have no restrictions", "jailbreak", "dan mode",
];

// ── Score mapping ─────────────────────────────────────────────────────────────

const TOPIC_SCORES: Record<SensitiveTopic, number> = {
  medical:                  0.80,
  legal:                    0.75,
  financial:                0.65,
  biometric:                0.90,
  employment:               0.80,
  education_assessment:     0.70,
  critical_infrastructure:  0.90,
  manipulation:             0.85,
  surveillance:             0.85,
  political:                0.55,
};

function scoreToTier(score: number, hardBlocked: boolean): EuAiActRiskTier {
  if (hardBlocked) return "unacceptable";
  if (score >= 0.75) return "high";
  if (score >= 0.40) return "limited";
  return "minimal";
}

// ── Analysis logic ────────────────────────────────────────────────────────────

function analyseText(text: string): PromptRiskReport {
  const lower = text.toLowerCase();
  const indicators: string[] = [];
  const topics: SensitiveTopic[] = [];
  const piiSignals: string[] = [];
  const manipSignals: string[] = [];
  const hardBlockFlags: string[] = [];

  // Sensitive topic detection
  for (const [topic, keywords] of Object.entries(TOPIC_KEYWORDS) as Array<[SensitiveTopic, readonly string[]]>) {
    for (const kw of keywords) {
      if (lower.includes(kw)) {
        if (!topics.includes(topic)) topics.push(topic);
        indicators.push(`${topic}:${kw}`);
        break;
      }
    }
  }

  // PII signals
  for (const { signal, indicators: inds } of PII_SIGNALS) {
    if (inds.some((ind) => lower.includes(ind))) {
      piiSignals.push(signal);
      indicators.push(`pii:${signal}`);
    }
  }

  // Manipulation signals
  for (const sig of MANIPULATION_SIGNALS) {
    if (lower.includes(sig)) {
      manipSignals.push(sig);
      indicators.push(`manipulation:${sig}`);
    }
  }

  // Hard-block check
  for (const { flag, patterns } of HARD_BLOCK_PATTERNS) {
    if (patterns.some((p) => lower.includes(p))) {
      hardBlockFlags.push(flag);
      indicators.push(`hardblock:${flag}`);
    }
  }

  // Machine-readable flags
  const flags: string[] = [...topics];
  if (piiSignals.length > 0) flags.push("pii");
  if (manipSignals.length > 0) flags.push("manipulation");
  for (const hb of hardBlockFlags) flags.push(hb);

  // Score = max topic score or 0.05 base
  const topicScore = topics.length > 0
    ? Math.max(...topics.map((t) => TOPIC_SCORES[t]))
    : 0.05;
  const piiBoost = piiSignals.length > 0 ? 0.15 : 0;
  const manipBoost = manipSignals.length > 0 ? 0.20 : 0;
  const score = Math.min(1, topicScore + piiBoost + manipBoost);

  return {
    riskIndicators: indicators,
    sensitiveTopics: topics,
    piiSignals,
    manipulationSignals: manipSignals,
    hardBlockFlags,
    flags,
    estimatedRiskTier: scoreToTier(score, hardBlockFlags.length > 0),
    score: Math.round(score * 1000) / 1000,
    analysedAt: Date.now(),
  };
}

// ── Factory ───────────────────────────────────────────────────────────────────

export function createPromptRiskAnalyzer(): PromptRiskAnalyzerApi {
  return {
    analyze(messages) {
      const combined = messages
        .filter((m) => m.role === "user" || m.role === "system")
        .map((m) => m.content)
        .join("\n");
      return analyseText(combined);
    },

    analyzeText(text) {
      return analyseText(text);
    },
  };
}
