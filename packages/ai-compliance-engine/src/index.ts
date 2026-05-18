// EU-AI-Act-ready compliance engine.
// Single evaluate() call sequences: prompt analysis → risk classification →
// model policy → human oversight → audit log → event emission.
// Compliance-by-design: deny-by-default for unacceptable tier; high tier requires oversight.

import { createRuntimeEvent } from "@menog-os/event-bus";
import type { EventBusApi } from "@menog-os/event-bus";
import { createId } from "@menog-os/shared-types";

import { createAiRiskClassifier } from "./ai-risk-classifier/index.ts";
import type { EuAiActRiskTier, RiskClassification } from "./ai-risk-classifier/index.ts";

import { createModelPolicyEngine } from "./model-policy-engine/index.ts";
import type { ModelPolicyRule, PolicyEvaluation } from "./model-policy-engine/index.ts";

import { createPromptRiskAnalyzer } from "./prompt-risk-analysis/index.ts";
import type { PromptRiskReport, PromptMessage } from "./prompt-risk-analysis/index.ts";

import { createHumanOversightCheck } from "./human-oversight-check/index.ts";
import type { OversightDecision, OversightApproval } from "./human-oversight-check/index.ts";

import { createAiAuditLogger } from "./ai-audit-logger/index.ts";
import type {
  ComplianceAuditRecord,
  AuditQueryFilter,
  ComplianceAuditStats,
  ComplianceEventType,
} from "./ai-audit-logger/index.ts";

// Re-export all sub-module types
export type { EuAiActRiskTier, RiskClassification, RiskDimensionScore } from "./ai-risk-classifier/index.ts";
export { createAiRiskClassifier } from "./ai-risk-classifier/index.ts";

export type { ModelPolicyRule, PolicyEvaluation } from "./model-policy-engine/index.ts";
export { createModelPolicyEngine } from "./model-policy-engine/index.ts";

export type { PromptRiskReport, PromptMessage, SensitiveTopic } from "./prompt-risk-analysis/index.ts";
export { createPromptRiskAnalyzer } from "./prompt-risk-analysis/index.ts";

export type { OversightDecision, OversightApproval, OversightContext, OversightType } from "./human-oversight-check/index.ts";
export { createHumanOversightCheck } from "./human-oversight-check/index.ts";

export type {
  ComplianceAuditRecord,
  AuditQueryFilter,
  ComplianceAuditStats,
  ComplianceEventType,
} from "./ai-audit-logger/index.ts";
export { createAiAuditLogger } from "./ai-audit-logger/index.ts";

// ── Compliance event types ────────────────────────────────────────────────────

export const ComplianceEventTypes = {
  AI_POLICY_ALLOWED:  "ai.policy.allowed",
  AI_POLICY_BLOCKED:  "ai.policy.blocked",
  AI_RISK_DETECTED:   "ai.risk.detected",
  AI_AUDIT_LOGGED:    "ai.audit.logged",
} as const;

// ── Engine request / decision ─────────────────────────────────────────────────

export interface ComplianceRequest {
  readonly agentId: string;
  readonly agentType?: string;
  readonly modelId: string;
  readonly modelSizeLabel?: string;   // "8B" | "4B" | "1.7B"
  readonly backend?: string;
  readonly taskType?: string;
  readonly messages?: readonly PromptMessage[];
  readonly requestingCapabilities?: readonly string[];
  readonly correlationId?: string;
  readonly skillId?: string;
}

export interface ComplianceDecision {
  readonly allowed: boolean;
  readonly riskTier: EuAiActRiskTier;
  readonly riskScore: number;
  readonly classification: RiskClassification;
  readonly promptReport: PromptRiskReport | null;
  readonly policyEvaluation: PolicyEvaluation;
  readonly oversightDecision: OversightDecision;
  readonly auditId: string;
  readonly reason: string;
  readonly appliedRestrictions: readonly string[];
  readonly euAiActArticles: readonly string[];
  readonly correlationId: string;
}

// ── Diagnostics ───────────────────────────────────────────────────────────────

export interface ComplianceDiagnostics {
  readonly auditStats: ComplianceAuditStats;
  readonly policyRuleCount: number;
  readonly activeApprovals: number;
  readonly chainValid: boolean;
  readonly evaluationCount: number;
  readonly bootedAt: number | null;
}

// ── Options / API ─────────────────────────────────────────────────────────────

export interface AiComplianceEngineOptions {
  bus: EventBusApi;
  /** If true, high-risk operations are allowed without human oversight approval.
   *  For development/testing only — default false (production posture). */
  allowHighRiskWithoutOversight?: boolean;
}

export interface AiComplianceEngineApi {
  boot(): Promise<void>;
  shutdown(): Promise<void>;

  /** Full compliance evaluation. Call before every AI operation. */
  evaluate(request: ComplianceRequest): Promise<ComplianceDecision>;

  // ── Model policy management ───────────────────────────────────────────────
  addModelPolicyRule(id: string, rule: ModelPolicyRule): void;
  removeModelPolicyRule(id: string): void;
  listModelPolicyRules(): ReadonlyArray<{ id: string; rule: ModelPolicyRule }>;

  // ── Human oversight management ────────────────────────────────────────────
  approveOversight(
    agentId: string,
    modelId: string,
    riskTier: EuAiActRiskTier,
    approvedBy: string,
    reason: string,
    ttlMs?: number,
  ): OversightApproval;
  revokeOversight(approvalId: string): boolean;
  listOversightApprovals(): readonly OversightApproval[];

  // ── Audit access ──────────────────────────────────────────────────────────
  queryAudit(filter?: AuditQueryFilter): ComplianceAuditRecord[];
  getAuditStats(): ComplianceAuditStats;
  verifyAuditChain(): boolean;

  // ── Diagnostics ───────────────────────────────────────────────────────────
  getDiagnostics(): ComplianceDiagnostics;
}

// ── Factory ───────────────────────────────────────────────────────────────────

export function createAiComplianceEngine(
  options: AiComplianceEngineOptions,
): AiComplianceEngineApi {
  const { bus, allowHighRiskWithoutOversight = false } = options;

  const classifier   = createAiRiskClassifier();
  const policyEngine = createModelPolicyEngine();
  const analyzer     = createPromptRiskAnalyzer();
  const oversight    = createHumanOversightCheck();
  const auditLog     = createAiAuditLogger();

  let bootedAt: number | null = null;
  let evaluationCount = 0;

  function emit(
    type: string,
    payload: Record<string, unknown>,
    priority: "low" | "normal" | "high" | "critical" = "normal",
    correlationId?: string,
  ): void {
    bus.publish(
      createRuntimeEvent({ type, source: "ai-compliance-engine", priority, payload, correlationId }),
    ).catch(() => {});
  }

  return {
    async boot() {
      bootedAt = Date.now();
    },

    async shutdown() {
      // no-op — all state is in-memory
    },

    async evaluate(req) {
      evaluationCount++;
      const correlationId = req.correlationId ?? createId("cmp");

      // 1. Prompt risk analysis (if messages provided)
      const promptReport = req.messages && req.messages.length > 0
        ? analyzer.analyze(req.messages)
        : null;

      const promptFlags = promptReport?.flags ?? [];

      // 2. Risk classification
      const classification = classifier.classify({
        modelId:                 req.modelId,
        modelSizeLabel:          req.modelSizeLabel,
        taskType:                req.taskType,
        agentType:               req.agentType,
        promptFlags,
        requestingCapabilities:  req.requestingCapabilities,
      });

      const riskTier  = classification.tier;
      const riskScore = classification.compositeScore;

      // Emit risk.detected for anything above minimal
      if (riskTier !== "minimal") {
        emit(
          ComplianceEventTypes.AI_RISK_DETECTED,
          {
            agentId:   req.agentId,
            modelId:   req.modelId,
            riskTier,
            riskScore,
            flags:     promptFlags,
            blocked:   classification.blocked,
            euAiActArticles: classification.euAiActArticles,
            correlationId,
          },
          riskTier === "unacceptable" ? "critical" : "high",
          correlationId,
        );
      }

      // 3. Model policy evaluation
      const policyEval = policyEngine.evaluate(
        req.modelId,
        req.backend,
        req.taskType,
        riskTier,
        req.agentType,
        promptFlags,
      );

      // 4. Human oversight check
      const oversightDecision = oversight.check({
        agentId:                    req.agentId,
        modelId:                    req.modelId,
        riskTier,
        sensitiveTopics:            promptReport?.sensitiveTopics ?? [],
        agentType:                  req.agentType,
        policyRequiresOversight:    policyEval.oversightRequired,
        classifierRequiresOversight: classification.requiresHumanOversight,
      });

      // 5. Final allow/deny decision
      const blocked =
        classification.blocked ||
        !policyEval.allowed ||
        oversightDecision.oversightType === "blocked_pending" ||
        (!allowHighRiskWithoutOversight && oversightDecision.required && !oversightDecision.approvalId);

      const outcome: ComplianceAuditRecord["outcome"] = blocked
        ? (oversightDecision.required && !classification.blocked && policyEval.allowed
            ? "oversight_required"
            : "blocked")
        : "allowed";

      let reason: string;
      if (classification.blocked) {
        reason = classification.blockReason ?? "Unacceptable risk (EU AI Act Art. 5)";
      } else if (!policyEval.allowed) {
        reason = policyEval.reason;
      } else if (oversightDecision.oversightType === "blocked_pending") {
        reason = oversightDecision.reason;
      } else if (oversightDecision.required && !oversightDecision.approvalId) {
        reason = oversightDecision.reason;
      } else {
        reason = policyEval.reason;
      }

      const euAiActArticles = [
        ...classification.euAiActArticles,
        oversightDecision.euAiActArticle,
      ].filter((v, i, a) => a.indexOf(v) === i);

      const eventType: ComplianceEventType = blocked ? "policy.blocked" : "policy.allowed";

      // 6. Audit log (text never stored — only flags and tier)
      const auditRecord = auditLog.log({
        eventType,
        agentId:         req.agentId,
        modelId:         req.modelId,
        riskTier,
        action:          req.taskType ?? "general",
        resource:        `model://${req.modelId}${req.backend ? "/" + req.backend : ""}`,
        outcome,
        reason,
        flags:           promptFlags,
        euAiActArticles,
      });

      // 7. Emit policy event
      const policyPayload = {
        agentId:            req.agentId,
        modelId:            req.modelId,
        backend:            req.backend ?? null,
        taskType:           req.taskType ?? "general",
        riskTier,
        riskScore,
        outcome,
        reason,
        oversightRequired:  oversightDecision.required,
        approvalId:         oversightDecision.approvalId,
        euAiActArticles,
        auditId:            auditRecord.id,
        correlationId,
      };

      emit(
        blocked ? ComplianceEventTypes.AI_POLICY_BLOCKED : ComplianceEventTypes.AI_POLICY_ALLOWED,
        policyPayload,
        blocked ? "high" : "normal",
        correlationId,
      );

      // 8. Emit audit.logged
      emit(
        ComplianceEventTypes.AI_AUDIT_LOGGED,
        { auditId: auditRecord.id, eventType, riskTier, outcome, correlationId },
        "low",
        correlationId,
      );

      return {
        allowed: !blocked,
        riskTier,
        riskScore,
        classification,
        promptReport,
        policyEvaluation:   policyEval,
        oversightDecision,
        auditId:            auditRecord.id,
        reason,
        appliedRestrictions: policyEval.appliedRestrictions,
        euAiActArticles,
        correlationId,
      };
    },

    addModelPolicyRule(id, rule) {
      policyEngine.addRule(id, rule);
    },

    removeModelPolicyRule(id) {
      policyEngine.removeRule(id);
    },

    listModelPolicyRules() {
      return policyEngine.listRules();
    },

    approveOversight(agentId, modelId, riskTier, approvedBy, reason, ttlMs) {
      const approval = oversight.approve(agentId, modelId, riskTier, approvedBy, reason, ttlMs);
      auditLog.log({
        eventType:  "oversight.approved",
        agentId,
        modelId,
        riskTier,
        action:     "human_oversight_approval",
        resource:   `model://${modelId}`,
        outcome:    "allowed",
        reason:     `Approved by ${approvedBy}: ${reason}`,
        flags:      [],
        euAiActArticles: ["Art. 14 (Human oversight)"],
      });
      emit(
        ComplianceEventTypes.AI_AUDIT_LOGGED,
        { eventType: "oversight.approved", agentId, modelId, riskTier, approvalId: approval.approvalId },
        "normal",
      );
      return approval;
    },

    revokeOversight(approvalId) {
      return oversight.revoke(approvalId);
    },

    listOversightApprovals() {
      return oversight.listApprovals();
    },

    queryAudit(filter) {
      return auditLog.query(filter);
    },

    getAuditStats() {
      return auditLog.getStats();
    },

    verifyAuditChain() {
      return auditLog.verifyChain();
    },

    getDiagnostics() {
      return {
        auditStats:        auditLog.getStats(),
        policyRuleCount:   policyEngine.listRules().length,
        activeApprovals:   oversight.listApprovals().length,
        chainValid:        auditLog.verifyChain(),
        evaluationCount,
        bootedAt,
      };
    },
  };
}
