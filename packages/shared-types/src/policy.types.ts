import type { AgentId, PolicyId } from "./ids.types.ts";

/** Outcome of a policy evaluation. */
export type PolicyVerdict = "ALLOW" | "DENY" | "REQUIRE_USER_APPROVAL";

/** Semantic risk classification of a capability or policy rule. */
export const RiskLevel = {
  NONE: 0,
  LOW: 1,
  MEDIUM: 2,
  HIGH: 3,
  CRITICAL: 4,
} as const;

export type RiskLevelValue = (typeof RiskLevel)[keyof typeof RiskLevel];
export type RiskLevelName = "NONE" | "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";

/**
 * Complete, self-describing result of one policy evaluation.
 * Always deeply frozen before being returned to callers.
 */
export interface PolicyDecision {
  readonly id: string; // uuid v4
  readonly verdict: PolicyVerdict;
  readonly policyId: PolicyId | null; // null = default DENY (no matching rule)
  readonly ruleId: string | null;
  readonly reason: string;
  readonly timestamp: number; // Unix ms, set by policy-engine
  readonly evaluatedCapability: string;
  readonly evaluatedResource: string;
  readonly agentId: AgentId;
  readonly riskLevel: RiskLevelName;
}

/** Input to policy-engine.evaluate(). */
export interface EvaluationRequest {
  readonly agentId: AgentId;
  readonly action: string; // e.g. "read", "write", "execute"
  readonly capability: string; // e.g. "fs.read"
  readonly resource: string; // path glob or URI
  readonly context: RuntimeContext;
  readonly correlationId?: string;
}

export interface RuntimeContext {
  readonly runtimeState: string; // RuntimeState — avoid circular dep
  readonly agentState?: string; // AgentLifecycleState
  readonly timestamp: number;
  readonly [key: string]: unknown;
}
