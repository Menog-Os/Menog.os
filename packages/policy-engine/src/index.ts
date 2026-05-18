// NO AGENT ACTION WITHOUT POLICY.
// Every capability request must match an explicit policy entry — deny is the default.

import { createRuntimeEvent } from "@menog-os/event-bus";
import type { RuntimeEvent, EventBusApi } from "@menog-os/event-bus";

export type PolicyVerdict = "ALLOW" | "DENY" | "REQUIRE_USER_APPROVAL";
export type RiskLevelName = "NONE" | "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";

// ── Policy model ──────────────────────────────────────────────────────────────

export interface Policy {
  readonly id: string;
  readonly agentId: string;
  readonly allowedCapabilities: readonly string[];
  readonly deniedCapabilities: readonly string[];
  readonly requireApprovalCapabilities: readonly string[];
}

// ── Request / decision types ──────────────────────────────────────────────────

export interface RuntimeContext {
  runtimeState?: string;
  agentState?: string;
  timestamp?: number;
  [key: string]: unknown;
}

export interface EvaluationRequest {
  agentId: string;
  action: string;
  capability: string;
  resource: string;
  context?: RuntimeContext;
  correlationId?: string;
}

export interface PolicyDecision {
  readonly id: string;
  readonly verdict: PolicyVerdict;
  readonly policyId: string | null;
  readonly ruleId: string | null;
  readonly reason: string;
  readonly timestamp: number;
  readonly evaluatedCapability: string;
  readonly evaluatedResource: string;
  readonly agentId: string;
  readonly riskLevel: RiskLevelName;
}

// ── Errors ────────────────────────────────────────────────────────────────────

export class PolicyEngineError extends Error {
  readonly code: PolicyEngineErrorCode;

  constructor(code: PolicyEngineErrorCode, message: string) {
    super(message);
    this.name = "PolicyEngineError";
    this.code = code;
  }
}

export const PolicyEngineErrorCode = {
  INVALID_REQUEST: "INVALID_REQUEST",
  POLICY_LOAD_FAILED: "POLICY_LOAD_FAILED",
  ENGINE_NOT_RUNNING: "ENGINE_NOT_RUNNING",
} as const;

export type PolicyEngineErrorCode = (typeof PolicyEngineErrorCode)[keyof typeof PolicyEngineErrorCode];

// ── Legacy rule model (used by file-based policy loading) ─────────────────────

export interface PolicyRule {
  readonly id: string;
  readonly policyId: string;
  readonly agentId: string | null;
  readonly agentType: string | null;
  readonly action: string;
  readonly capability: string;
  readonly resource: string;
  readonly verdict: PolicyVerdict;
  readonly riskLevel: RiskLevelName;
  readonly description?: string;
}

// ── Minimal persistence interface (satisfied by LocalStoreApi) ────────────────

export interface PolicyDecisionStore {
  persistEvent(event: RuntimeEvent): Promise<void>;
}

// ── Options / API ─────────────────────────────────────────────────────────────

export interface PolicyEngineOptions {
  bus: EventBusApi;
  store?: PolicyDecisionStore;
}

export interface PolicyEngineApi {
  readonly name: "policy-engine";
  readonly critical: true;
  boot(policyDir?: string): Promise<void>;
  shutdown(): Promise<void>;
  evaluate(request: EvaluationRequest): PolicyDecision;
  addPolicy(policy: Policy): void;
  removePolicy(agentId: string): void;
  getPolicy(agentId: string): Policy | null;
  getRuleCount(): number;
  getPolicyIds(): readonly string[];
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function newDecisionId(): string {
  return `dec-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function globMatches(pattern: string, value: string): boolean {
  if (pattern === "**") return true;
  if (pattern === value) return true;
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*/g, ".*")
    .replace(/\*/g, "[^/]*");
  return new RegExp(`^${escaped}$`).test(value);
}

// ── Factory ───────────────────────────────────────────────────────────────────

export function createPolicyEngine(options: PolicyEngineOptions): PolicyEngineApi {
  const { bus, store } = options;
  let running = false;

  // Policy-based store: one policy per agentId
  const policies = new Map<string, Policy>();

  // Legacy rule-based store: loaded from policy files
  const rules: PolicyRule[] = [];

  function emitDecision(decision: PolicyDecision, correlationId?: string): void {
    if (!running) return;
    const type =
      decision.verdict === "ALLOW"
        ? "policy.decision.allowed"
        : decision.verdict === "DENY"
          ? "policy.decision.denied"
          : "policy.decision.approval_required";

    bus.publish(createRuntimeEvent({
      type,
      source: "policy-engine",
      priority: decision.verdict === "ALLOW" ? "normal" : "high",
      correlationId,
      payload: {
        decisionId: decision.id,
        verdict: decision.verdict,
        agentId: decision.agentId,
        capability: decision.evaluatedCapability,
        resource: decision.evaluatedResource,
        policyId: decision.policyId,
        ruleId: decision.ruleId,
        reason: decision.reason,
        riskLevel: decision.riskLevel,
      },
    })).catch(() => {});
  }

  function persistDecision(decision: PolicyDecision, correlationId?: string): void {
    if (!store || !running) return;
    store.persistEvent(createRuntimeEvent({
      type: "policy.decision.persisted",
      source: "policy-engine",
      correlationId,
      payload: decision,
    })).catch(() => {});
  }

  function evaluateAgainstPolicy(
    policy: Policy,
    capability: string,
  ): { verdict: PolicyVerdict; reason: string; riskLevel: RiskLevelName } {
    if (policy.deniedCapabilities.includes(capability)) {
      return {
        verdict: "DENY",
        reason: `capability ${capability} is explicitly denied`,
        riskLevel: "HIGH",
      };
    }
    if (policy.requireApprovalCapabilities.includes(capability)) {
      return {
        verdict: "REQUIRE_USER_APPROVAL",
        reason: `capability ${capability} requires user approval`,
        riskLevel: "MEDIUM",
      };
    }
    if (policy.allowedCapabilities.includes(capability)) {
      return {
        verdict: "ALLOW",
        reason: `capability ${capability} is explicitly allowed`,
        riskLevel: "LOW",
      };
    }
    return {
      verdict: "DENY",
      reason: `capability ${capability} is not listed in agent policy`,
      riskLevel: "HIGH",
    };
  }

  return {
    name: "policy-engine",
    critical: true,

    async boot(_policyDir?: string) {
      running = true;
    },

    async shutdown() {
      running = false;
    },

    addPolicy(policy: Policy): void {
      policies.set(policy.agentId, policy);
    },

    removePolicy(agentId: string): void {
      policies.delete(agentId);
    },

    getPolicy(agentId: string): Policy | null {
      return policies.get(agentId) ?? null;
    },

    evaluate(request: EvaluationRequest): PolicyDecision {
      if (!running) {
        throw new PolicyEngineError("ENGINE_NOT_RUNNING", "Policy engine is not running");
      }
      if (!request.agentId || !request.capability) {
        throw new PolicyEngineError(
          "INVALID_REQUEST",
          "agentId and capability are required",
        );
      }

      let verdict: PolicyVerdict;
      let policyId: string | null = null;
      let ruleId: string | null = null;
      let reason: string;
      let riskLevel: RiskLevelName;

      const policy = policies.get(request.agentId);

      if (policy) {
        // Policy-based evaluation (primary path)
        policyId = policy.id;
        const result = evaluateAgainstPolicy(policy, request.capability);
        verdict = result.verdict;
        reason = result.reason;
        riskLevel = result.riskLevel;
      } else {
        // Legacy rule-based evaluation (fallback)
        const matched = rules.find((rule) => {
          const agentMatch = rule.agentId === null || rule.agentId === request.agentId;
          const agentTypeMatch = rule.agentType === null || rule.agentType === request.context?.agentState;
          const actionMatch = rule.action === "*" || rule.action === request.action;
          const capMatch = rule.capability === "*" || rule.capability === request.capability;
          const resourceMatch = globMatches(rule.resource, request.resource);
          return agentMatch && agentTypeMatch && actionMatch && capMatch && resourceMatch;
        });

        if (matched) {
          verdict = matched.verdict;
          policyId = matched.policyId;
          ruleId = matched.id;
          reason = matched.description ?? `matched rule ${matched.id}`;
          riskLevel = matched.riskLevel;
        } else {
          verdict = "DENY";
          reason = "no matching policy rule";
          riskLevel = "HIGH";
        }
      }

      const decision: PolicyDecision = Object.freeze({
        id: newDecisionId(),
        verdict,
        policyId,
        ruleId,
        reason,
        timestamp: Date.now(),
        evaluatedCapability: request.capability,
        evaluatedResource: request.resource,
        agentId: request.agentId,
        riskLevel,
      });

      emitDecision(decision, request.correlationId);
      persistDecision(decision, request.correlationId);
      return decision;
    },

    getRuleCount(): number {
      return rules.length;
    },

    getPolicyIds(): readonly string[] {
      const policyIds = [...policies.values()].map((p) => p.id);
      const ruleIds = [...new Set(rules.map((r) => r.policyId))];
      return [...new Set([...policyIds, ...ruleIds])];
    },
  };
}
