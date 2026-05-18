import { describe, expect, it } from "vitest";
import {
  AgentRecordSchema,
  AuditRecordSchema,
  PolicyDecisionSchema,
  RuntimeEventSchema,
  RuntimeStateSchema,
  createCorrelationId,
  createId,
  now,
} from "../index.ts";

// ── Utilities ─────────────────────────────────────────────────────────────────

describe("now()", () => {
  it("returns a positive integer", () => {
    expect(now()).toBeGreaterThan(0);
    expect(Number.isInteger(now())).toBe(true);
  });

  it("is monotonically non-decreasing across successive calls", () => {
    const a = now();
    const b = now();
    expect(b).toBeGreaterThanOrEqual(a);
  });
});

describe("createId()", () => {
  it("includes the given prefix", () => {
    expect(createId("evt")).toMatch(/^evt_/);
    expect(createId("agt")).toMatch(/^agt_/);
  });

  it("produces unique ids across 1000 calls", () => {
    const ids = new Set(Array.from({ length: 1000 }, () => createId("x")));
    expect(ids.size).toBe(1000);
  });

  it("id is a non-empty string", () => {
    expect(typeof createId("foo")).toBe("string");
    expect(createId("foo").length).toBeGreaterThan(4);
  });
});

describe("createCorrelationId()", () => {
  it("starts with cor_", () => {
    expect(createCorrelationId()).toMatch(/^cor_/);
  });

  it("produces unique ids", () => {
    const ids = new Set(Array.from({ length: 500 }, () => createCorrelationId()));
    expect(ids.size).toBe(500);
  });
});

// ── RuntimeStateSchema ────────────────────────────────────────────────────────

describe("RuntimeStateSchema", () => {
  const valid: string[] = ["booting", "running", "degraded", "stopping", "stopped", "error"];

  it.each(valid)("accepts '%s'", (state) => {
    expect(RuntimeStateSchema.safeParse(state).success).toBe(true);
  });

  it("rejects unknown values", () => {
    expect(RuntimeStateSchema.safeParse("RUNNING").success).toBe(false);
    expect(RuntimeStateSchema.safeParse("idle").success).toBe(false);
    expect(RuntimeStateSchema.safeParse("").success).toBe(false);
    expect(RuntimeStateSchema.safeParse(null).success).toBe(false);
  });
});

// ── RuntimeEventSchema ────────────────────────────────────────────────────────

const VALID_EVENT = {
  id: "evt_abc123",
  type: "agent.started",
  timestamp: Date.now(),
  source: "runtime-core",
  priority: "normal" as const,
  correlationId: "cor_xyz",
  payload: { foo: "bar" },
};

describe("RuntimeEventSchema", () => {
  it("accepts a valid event", () => {
    expect(RuntimeEventSchema.safeParse(VALID_EVENT).success).toBe(true);
  });

  it("accepts optional target field", () => {
    const withTarget = { ...VALID_EVENT, target: "agent-kernel" };
    expect(RuntimeEventSchema.safeParse(withTarget).success).toBe(true);
  });

  it("accepts all priority values", () => {
    for (const priority of ["low", "normal", "high", "critical"] as const) {
      expect(RuntimeEventSchema.safeParse({ ...VALID_EVENT, priority }).success).toBe(true);
    }
  });

  it("accepts null payload", () => {
    expect(RuntimeEventSchema.safeParse({ ...VALID_EVENT, payload: null }).success).toBe(true);
  });

  it("rejects missing id", () => {
    const { id: _, ...rest } = VALID_EVENT;
    expect(RuntimeEventSchema.safeParse(rest).success).toBe(false);
  });

  it("rejects empty id", () => {
    expect(RuntimeEventSchema.safeParse({ ...VALID_EVENT, id: "" }).success).toBe(false);
  });

  it("rejects invalid priority", () => {
    expect(RuntimeEventSchema.safeParse({ ...VALID_EVENT, priority: "urgent" }).success).toBe(false);
  });

  it("rejects non-positive timestamp", () => {
    expect(RuntimeEventSchema.safeParse({ ...VALID_EVENT, timestamp: 0 }).success).toBe(false);
    expect(RuntimeEventSchema.safeParse({ ...VALID_EVENT, timestamp: -1 }).success).toBe(false);
  });

  it("rejects missing correlationId", () => {
    const { correlationId: _, ...rest } = VALID_EVENT;
    expect(RuntimeEventSchema.safeParse(rest).success).toBe(false);
  });
});

// ── AgentRecordSchema ─────────────────────────────────────────────────────────

const VALID_AGENT: object = {
  id: "agt_001",
  name: "test-agent",
  type: "worker",
  capabilities: ["fs.read", "net.fetch"],
  state: "registered",
  createdAt: Date.now(),
};

describe("AgentRecordSchema", () => {
  it("accepts a valid agent record", () => {
    expect(AgentRecordSchema.safeParse(VALID_AGENT).success).toBe(true);
  });

  it("accepts optional lastActiveAt", () => {
    const withActive = { ...VALID_AGENT, lastActiveAt: Date.now() };
    expect(AgentRecordSchema.safeParse(withActive).success).toBe(true);
  });

  it("accepts all agent states", () => {
    for (const state of ["registered", "active", "paused", "stopped", "error"] as const) {
      expect(AgentRecordSchema.safeParse({ ...VALID_AGENT, state }).success).toBe(true);
    }
  });

  it("accepts empty capabilities array", () => {
    expect(AgentRecordSchema.safeParse({ ...VALID_AGENT, capabilities: [] }).success).toBe(true);
  });

  it("rejects invalid state", () => {
    expect(AgentRecordSchema.safeParse({ ...VALID_AGENT, state: "ACTIVE" }).success).toBe(false);
    expect(AgentRecordSchema.safeParse({ ...VALID_AGENT, state: "idle" }).success).toBe(false);
  });

  it("rejects missing name", () => {
    const { name: _, ...rest } = VALID_AGENT as Record<string, unknown>;
    expect(AgentRecordSchema.safeParse(rest).success).toBe(false);
  });

  it("rejects non-array capabilities", () => {
    expect(AgentRecordSchema.safeParse({ ...VALID_AGENT, capabilities: "fs.read" }).success).toBe(false);
  });

  it("rejects non-positive createdAt", () => {
    expect(AgentRecordSchema.safeParse({ ...VALID_AGENT, createdAt: 0 }).success).toBe(false);
  });
});

// ── PolicyDecisionSchema ──────────────────────────────────────────────────────

const VALID_DECISION: object = {
  id: "dec_001",
  agentId: "agt_001",
  action: "read",
  capability: "fs.read",
  resource: "/workspace/file.txt",
  decision: "allow",
  reason: "matched rule allow-workspace-reads",
  riskLevel: "low",
  timestamp: Date.now(),
};

describe("PolicyDecisionSchema", () => {
  it("accepts a valid decision", () => {
    expect(PolicyDecisionSchema.safeParse(VALID_DECISION).success).toBe(true);
  });

  it("accepts all verdict values", () => {
    for (const decision of ["allow", "deny", "require_user_approval"] as const) {
      expect(PolicyDecisionSchema.safeParse({ ...VALID_DECISION, decision }).success).toBe(true);
    }
  });

  it("accepts all risk levels", () => {
    for (const riskLevel of ["low", "medium", "high", "critical"] as const) {
      expect(PolicyDecisionSchema.safeParse({ ...VALID_DECISION, riskLevel }).success).toBe(true);
    }
  });

  it("accepts empty reason string", () => {
    expect(PolicyDecisionSchema.safeParse({ ...VALID_DECISION, reason: "" }).success).toBe(true);
  });

  it("rejects invalid decision", () => {
    expect(PolicyDecisionSchema.safeParse({ ...VALID_DECISION, decision: "ALLOW" }).success).toBe(false);
    expect(PolicyDecisionSchema.safeParse({ ...VALID_DECISION, decision: "maybe" }).success).toBe(false);
  });

  it("rejects invalid riskLevel", () => {
    expect(PolicyDecisionSchema.safeParse({ ...VALID_DECISION, riskLevel: "none" }).success).toBe(false);
    expect(PolicyDecisionSchema.safeParse({ ...VALID_DECISION, riskLevel: "HIGH" }).success).toBe(false);
  });

  it("rejects missing required fields", () => {
    const { capability: _, ...rest } = VALID_DECISION as Record<string, unknown>;
    expect(PolicyDecisionSchema.safeParse(rest).success).toBe(false);
  });

  it("rejects non-positive timestamp", () => {
    expect(PolicyDecisionSchema.safeParse({ ...VALID_DECISION, timestamp: -100 }).success).toBe(false);
  });
});

// ── AuditRecordSchema ─────────────────────────────────────────────────────────

const VALID_AUDIT: object = {
  id: "aud_001",
  timestamp: Date.now(),
  actor: "runtime-core",
  action: "agent.register",
  resource: "agt_001",
  decision: "allow",
  reason: "registration accepted",
  correlationId: "cor_xyz",
  payloadHash: "sha256:abc123def456",
};

describe("AuditRecordSchema", () => {
  it("accepts a valid audit record", () => {
    expect(AuditRecordSchema.safeParse(VALID_AUDIT).success).toBe(true);
  });

  it("accepts any non-empty decision string", () => {
    expect(AuditRecordSchema.safeParse({ ...VALID_AUDIT, decision: "info" }).success).toBe(true);
    expect(AuditRecordSchema.safeParse({ ...VALID_AUDIT, decision: "DENY" }).success).toBe(true);
  });

  it("accepts empty reason", () => {
    expect(AuditRecordSchema.safeParse({ ...VALID_AUDIT, reason: "" }).success).toBe(true);
  });

  it("rejects empty decision", () => {
    expect(AuditRecordSchema.safeParse({ ...VALID_AUDIT, decision: "" }).success).toBe(false);
  });

  it("rejects empty actor", () => {
    expect(AuditRecordSchema.safeParse({ ...VALID_AUDIT, actor: "" }).success).toBe(false);
  });

  it("rejects missing payloadHash", () => {
    const { payloadHash: _, ...rest } = VALID_AUDIT as Record<string, unknown>;
    expect(AuditRecordSchema.safeParse(rest).success).toBe(false);
  });

  it("rejects non-positive timestamp", () => {
    expect(AuditRecordSchema.safeParse({ ...VALID_AUDIT, timestamp: 0 }).success).toBe(false);
  });

  it("rejects missing correlationId", () => {
    const { correlationId: _, ...rest } = VALID_AUDIT as Record<string, unknown>;
    expect(AuditRecordSchema.safeParse(rest).success).toBe(false);
  });
});
