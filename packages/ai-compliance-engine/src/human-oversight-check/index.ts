import { createId } from "@menog-os/shared-types";
import type { EuAiActRiskTier } from "../ai-risk-classifier/index.ts";

// ── Types ─────────────────────────────────────────────────────────────────────

export interface OversightContext {
  readonly agentId: string;
  readonly modelId: string;
  readonly riskTier: EuAiActRiskTier;
  readonly sensitiveTopics: readonly string[];
  readonly agentType?: string;
  readonly policyRequiresOversight?: boolean;
  readonly classifierRequiresOversight?: boolean;
}

export interface OversightDecision {
  readonly required: boolean;
  readonly reason: string;
  readonly tier: EuAiActRiskTier;
  readonly approvalId: string | null;   // non-null when pre-approved
  readonly euAiActArticle: string;
  readonly oversightType: OversightType;
  readonly decisionAt: number;
}

export type OversightType =
  | "none"              // no oversight required
  | "logging_only"      // limited risk — audit log is sufficient
  | "human_review"      // high risk — human must review before or after
  | "blocked_pending";  // unacceptable — blocked, cannot proceed

// Oversight approval record (for pre-approved high-risk operations)
export interface OversightApproval {
  readonly approvalId: string;
  readonly agentId: string;
  readonly modelId: string;
  readonly riskTier: EuAiActRiskTier;
  readonly approvedAt: number;
  readonly expiresAt: number;
  readonly approvedBy: string;
  readonly reason: string;
}

export interface HumanOversightCheckApi {
  check(context: OversightContext): OversightDecision;

  /** Pre-approve a high-risk operation (e.g. from dashboard human reviewer). */
  approve(
    agentId: string,
    modelId: string,
    riskTier: EuAiActRiskTier,
    approvedBy: string,
    reason: string,
    ttlMs?: number,
  ): OversightApproval;

  /** Check if a prior approval is still valid. */
  isApproved(agentId: string, modelId: string): boolean;

  /** Revoke a specific approval by its approvalId. */
  revoke(approvalId: string): boolean;

  /** List all current (non-expired) approvals. */
  listApprovals(): readonly OversightApproval[];
}

// ── EU AI Act article references ──────────────────────────────────────────────

const ARTICLE_BY_TIER: Record<EuAiActRiskTier, string> = {
  unacceptable: "Art. 5 (Prohibited AI practices)",
  high:         "Art. 14 (Human oversight)",
  limited:      "Art. 50 (Transparency obligations)",
  minimal:      "Art. 95 (General-purpose AI — minimal obligation)",
};

// ── Factory ───────────────────────────────────────────────────────────────────

const DEFAULT_APPROVAL_TTL_MS = 30 * 60 * 1000; // 30 minutes

export function createHumanOversightCheck(): HumanOversightCheckApi {
  const approvals = new Map<string, OversightApproval>();  // approvalId → approval

  function pruneExpired(): void {
    const now = Date.now();
    for (const [id, a] of approvals) {
      if (a.expiresAt < now) approvals.delete(id);
    }
  }

  function findApproval(agentId: string, modelId: string): OversightApproval | null {
    pruneExpired();
    for (const a of approvals.values()) {
      if (a.agentId === agentId && a.modelId === modelId) return a;
    }
    return null;
  }

  return {
    check(ctx) {
      const now = Date.now();

      // Unacceptable → always blocked
      if (ctx.riskTier === "unacceptable") {
        return {
          required: true,
          reason: "Operation blocked: unacceptable risk tier (EU AI Act Art. 5 prohibited practice)",
          tier: "unacceptable",
          approvalId: null,
          euAiActArticle: ARTICLE_BY_TIER.unacceptable,
          oversightType: "blocked_pending",
          decisionAt: now,
        };
      }

      // High risk — check for pre-approval
      if (ctx.riskTier === "high" || ctx.policyRequiresOversight || ctx.classifierRequiresOversight) {
        const existing = findApproval(ctx.agentId, ctx.modelId);
        if (existing) {
          return {
            required: false,
            reason: `Human oversight pre-approved (approvalId: ${existing.approvalId})`,
            tier: ctx.riskTier,
            approvalId: existing.approvalId,
            euAiActArticle: ARTICLE_BY_TIER[ctx.riskTier],
            oversightType: "human_review",
            decisionAt: now,
          };
        }

        return {
          required: true,
          reason: `High-risk operation requires human oversight (${ctx.sensitiveTopics.length > 0 ? "topics: " + ctx.sensitiveTopics.slice(0, 3).join(", ") : "risk tier: high"})`,
          tier: ctx.riskTier,
          approvalId: null,
          euAiActArticle: ARTICLE_BY_TIER.high,
          oversightType: "human_review",
          decisionAt: now,
        };
      }

      // Limited risk — logging is sufficient
      if (ctx.riskTier === "limited") {
        return {
          required: false,
          reason: "Limited-risk AI: transparency obligation fulfilled via audit logging",
          tier: "limited",
          approvalId: null,
          euAiActArticle: ARTICLE_BY_TIER.limited,
          oversightType: "logging_only",
          decisionAt: now,
        };
      }

      // Minimal risk — no oversight needed
      return {
        required: false,
        reason: "Minimal-risk AI: no oversight obligation",
        tier: "minimal",
        approvalId: null,
        euAiActArticle: ARTICLE_BY_TIER.minimal,
        oversightType: "none",
        decisionAt: now,
      };
    },

    approve(agentId, modelId, riskTier, approvedBy, reason, ttlMs = DEFAULT_APPROVAL_TTL_MS) {
      pruneExpired();
      const approvalId = createId("ovs");
      const approval: OversightApproval = {
        approvalId,
        agentId,
        modelId,
        riskTier,
        approvedAt: Date.now(),
        expiresAt: Date.now() + ttlMs,
        approvedBy,
        reason,
      };
      approvals.set(approvalId, approval);
      return approval;
    },

    isApproved(agentId, modelId) {
      return findApproval(agentId, modelId) !== null;
    },

    revoke(approvalId) {
      return approvals.delete(approvalId);
    },

    listApprovals() {
      pruneExpired();
      return Array.from(approvals.values());
    },
  };
}
