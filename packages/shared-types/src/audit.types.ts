/**
 * Decision classification stored in an audit record.
 * Extends PolicyVerdict with INFO for non-policy lifecycle events.
 */
export type AuditDecision = "ALLOW" | "DENY" | "REQUIRE_USER_APPROVAL" | "INFO";

/**
 * A single append-only audit record persisted by audit-log.
 * Records are immutable after write — no update or delete API exists.
 *
 * The HMAC-SHA256 chain links each record to its predecessor so tampering
 * is detectable via auditLog.verifyChain().
 */
export interface AuditRecord {
  readonly id: string; // uuid v4
  readonly timestamp: number; // Unix ms
  readonly actor: string; // AgentId or "runtime"
  readonly action: string; // event topic e.g. "agent.lifecycle.started"
  readonly resource: string; // URI, path glob, or "*"
  readonly decision: AuditDecision;
  readonly reason: string;
  readonly correlationId: string | null;
  readonly payloadHash: string; // SHA-256 hex of canonical(sourcePayload) — raw payload NOT stored
  readonly previousHash: string; // HMAC-SHA256 chain link (genesis hash for record[0])
  readonly schemaVersion: number; // 1 for Phase 1
}
