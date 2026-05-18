import { z } from "zod";

// ── Utilities ─────────────────────────────────────────────────────────────────

/** Returns current Unix timestamp in milliseconds. */
export function now(): number {
  return Date.now();
}

/** Creates a unique prefixed id, e.g. createId("evt") → "evt_<random>". */
export function createId(prefix: string): string {
  const ts = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 9);
  return `${prefix}_${ts}${rand}`;
}

/** Creates a correlation id for tracing related events across subsystems. */
export function createCorrelationId(): string {
  return createId("cor");
}

// ── RuntimeState ──────────────────────────────────────────────────────────────

export const RuntimeStateSchema = z.enum([
  "booting",
  "running",
  "degraded",
  "stopping",
  "stopped",
  "error",
]);

export type RuntimeState = z.infer<typeof RuntimeStateSchema>;

// ── RuntimeEvent ──────────────────────────────────────────────────────────────

export const RuntimeEventSchema = z.object({
  id: z.string().min(1),
  type: z.string().min(1),
  timestamp: z.number().int().positive(),
  source: z.string().min(1),
  target: z.string().optional(),
  priority: z.enum(["low", "normal", "high", "critical"]),
  correlationId: z.string().min(1),
  payload: z.unknown(),
});

export type RuntimeEvent = z.infer<typeof RuntimeEventSchema>;

// ── AgentRecord ───────────────────────────────────────────────────────────────

export const AgentStateSchema = z.enum([
  "registered",
  "active",
  "paused",
  "stopped",
  "error",
]);

export type AgentState = z.infer<typeof AgentStateSchema>;

export const AgentRecordSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  type: z.string().min(1),
  capabilities: z.array(z.string()),
  state: AgentStateSchema,
  createdAt: z.number().int().positive(),
  lastActiveAt: z.number().int().positive().optional(),
});

export type AgentRecord = z.infer<typeof AgentRecordSchema>;

// ── PolicyDecision ────────────────────────────────────────────────────────────

export const PolicyVerdictSchema = z.enum([
  "allow",
  "deny",
  "require_user_approval",
]);

export type PolicyVerdict = z.infer<typeof PolicyVerdictSchema>;

export const RiskLevelSchema = z.enum(["low", "medium", "high", "critical"]);

export type RiskLevel = z.infer<typeof RiskLevelSchema>;

export const PolicyDecisionSchema = z.object({
  id: z.string().min(1),
  agentId: z.string().min(1),
  action: z.string().min(1),
  capability: z.string().min(1),
  resource: z.string().min(1),
  decision: PolicyVerdictSchema,
  reason: z.string(),
  riskLevel: RiskLevelSchema,
  timestamp: z.number().int().positive(),
});

export type PolicyDecision = z.infer<typeof PolicyDecisionSchema>;

// ── AuditRecord ───────────────────────────────────────────────────────────────

export const AuditRecordSchema = z.object({
  id: z.string().min(1),
  timestamp: z.number().int().positive(),
  actor: z.string().min(1),
  action: z.string().min(1),
  resource: z.string().min(1),
  decision: z.string().min(1),
  reason: z.string(),
  correlationId: z.string().min(1),
  payloadHash: z.string().min(1),
});

export type AuditRecord = z.infer<typeof AuditRecordSchema>;
