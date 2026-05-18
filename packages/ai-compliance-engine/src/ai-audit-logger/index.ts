// Hash-chained compliance audit trail.
// Mirrors the local-store AuditLog pattern: each record seals the previous hash.
// Privacy: prompt text is NEVER stored — only flags and tier classifications.

import { createId } from "@menog-os/shared-types";
import type { EuAiActRiskTier } from "../ai-risk-classifier/index.ts";

// ── Types ─────────────────────────────────────────────────────────────────────

export type ComplianceEventType =
  | "policy.allowed"
  | "policy.blocked"
  | "risk.detected"
  | "oversight.required"
  | "oversight.approved"
  | "oversight.revoked"
  | "audit.logged";

export interface ComplianceAuditRecord {
  readonly id: string;
  readonly timestamp: number;
  readonly eventType: ComplianceEventType;
  readonly agentId: string;
  readonly modelId: string | null;
  readonly riskTier: EuAiActRiskTier;
  readonly action: string;
  readonly resource: string;
  readonly outcome: "allowed" | "blocked" | "oversight_required";
  readonly reason: string;
  readonly flags: readonly string[];
  readonly euAiActArticles: readonly string[];
  readonly payloadHash: string;
  readonly previousHash: string;
}

export interface AuditQueryFilter {
  readonly eventType?: ComplianceEventType;
  readonly agentId?: string;
  readonly riskTier?: EuAiActRiskTier;
  readonly outcome?: ComplianceAuditRecord["outcome"];
  readonly since?: number;
  readonly limit?: number;
}

export interface ComplianceAuditStats {
  readonly totalRecords: number;
  readonly allowedCount: number;
  readonly blockedCount: number;
  readonly oversightRequiredCount: number;
  readonly byRiskTier: Record<EuAiActRiskTier, number>;
  readonly byEventType: Partial<Record<ComplianceEventType, number>>;
  readonly blockRate: number;
}

export interface AiAuditLoggerApi {
  log(input: {
    eventType: ComplianceEventType;
    agentId: string;
    modelId?: string;
    riskTier: EuAiActRiskTier;
    action: string;
    resource: string;
    outcome: ComplianceAuditRecord["outcome"];
    reason: string;
    flags?: string[];
    euAiActArticles?: string[];
  }): ComplianceAuditRecord;

  query(filter?: AuditQueryFilter): ComplianceAuditRecord[];
  getStats(): ComplianceAuditStats;
  verifyChain(): boolean;
  getLastHash(): string;
}

// ── djb2 hash (consistent with existing codebase pattern) ────────────────────

function djb2(input: string): string {
  let h = 5381;
  for (let i = 0; i < input.length; i++) {
    h = ((h << 5) + h + input.charCodeAt(i)) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

function buildPayloadHash(record: Omit<ComplianceAuditRecord, "payloadHash" | "previousHash">): string {
  const canonical = JSON.stringify({
    id: record.id,
    timestamp: record.timestamp,
    eventType: record.eventType,
    agentId: record.agentId,
    modelId: record.modelId,
    riskTier: record.riskTier,
    action: record.action,
    resource: record.resource,
    outcome: record.outcome,
    flags: record.flags,
  });
  return djb2(canonical);
}

// ── Factory ───────────────────────────────────────────────────────────────────

const INITIAL_HASH = "00000000";

export function createAiAuditLogger(): AiAuditLoggerApi {
  const records: ComplianceAuditRecord[] = [];
  let lastHash = INITIAL_HASH;

  return {
    log(input) {
      const id = createId("cal");
      const timestamp = Date.now();

      const partial = {
        id,
        timestamp,
        eventType: input.eventType,
        agentId: input.agentId,
        modelId: input.modelId ?? null,
        riskTier: input.riskTier,
        action: input.action,
        resource: input.resource,
        outcome: input.outcome,
        reason: input.reason,
        flags: input.flags ?? [],
        euAiActArticles: input.euAiActArticles ?? [],
      };

      const payloadHash = buildPayloadHash(partial);

      const record: ComplianceAuditRecord = {
        ...partial,
        payloadHash,
        previousHash: lastHash,
      };

      lastHash = djb2(payloadHash + lastHash);
      records.push(record);
      return record;
    },

    query(filter = {}) {
      let results = records.slice();

      if (filter.eventType !== undefined) {
        results = results.filter((r) => r.eventType === filter.eventType);
      }
      if (filter.agentId !== undefined) {
        results = results.filter((r) => r.agentId === filter.agentId);
      }
      if (filter.riskTier !== undefined) {
        results = results.filter((r) => r.riskTier === filter.riskTier);
      }
      if (filter.outcome !== undefined) {
        results = results.filter((r) => r.outcome === filter.outcome);
      }
      if (filter.since !== undefined) {
        results = results.filter((r) => r.timestamp >= filter.since!);
      }

      // Newest first
      results.sort((a, b) => b.timestamp - a.timestamp);

      if (filter.limit !== undefined) {
        results = results.slice(0, filter.limit);
      }

      return results;
    },

    getStats() {
      const byTier: Record<EuAiActRiskTier, number> = {
        unacceptable: 0, high: 0, limited: 0, minimal: 0,
      };
      const byType: Partial<Record<ComplianceEventType, number>> = {};
      let allowed = 0;
      let blocked = 0;
      let oversight = 0;

      for (const r of records) {
        byTier[r.riskTier]++;
        byType[r.eventType] = (byType[r.eventType] ?? 0) + 1;
        if (r.outcome === "allowed") allowed++;
        else if (r.outcome === "blocked") blocked++;
        else oversight++;
      }

      const total = records.length;
      return {
        totalRecords: total,
        allowedCount: allowed,
        blockedCount: blocked,
        oversightRequiredCount: oversight,
        byRiskTier: byTier,
        byEventType: byType,
        blockRate: total > 0 ? blocked / total : 0,
      };
    },

    verifyChain() {
      let prevHash = INITIAL_HASH;
      for (const r of records) {
        if (r.previousHash !== prevHash) return false;
        const expected = djb2(r.payloadHash + prevHash);
        prevHash = expected;
      }
      return true;
    },

    getLastHash() {
      return lastHash;
    },
  };
}
