import { describe, expect, it } from "vitest";
import { createEventBus } from "@menog-os/event-bus";
import type { RuntimeEvent } from "@menog-os/event-bus";
import { createLocalStore } from "@menog-os/local-store";
import { PolicyEngineError, createPolicyEngine } from "../index.ts";
import type { Policy } from "../index.ts";

function makeBus() {
  return createEventBus();
}

const BASE_REQUEST = {
  agentId: "agt-001",
  action: "read",
  capability: "fs.read",
  resource: "/workspace/test.txt",
  context: { runtimeState: "RUNNING", timestamp: Date.now() },
} as const;

const BASE_POLICY: Policy = {
  id: "pol-001",
  agentId: "agt-001",
  allowedCapabilities: ["fs.read"],
  deniedCapabilities: [],
  requireApprovalCapabilities: [],
};

async function captureEvents(
  bus: ReturnType<typeof makeBus>,
  typePrefix: string,
  action: () => void,
): Promise<RuntimeEvent[]> {
  const captured: RuntimeEvent[] = [];
  const unsub = bus.subscribe(typePrefix, (e) => { captured.push(e); });
  action();
  await new Promise((r) => setTimeout(r, 10));
  unsub();
  return captured;
}

// ── Lifecycle ─────────────────────────────────────────────────────────────────

describe("policy-engine", () => {
  describe("lifecycle", () => {
    it("evaluate() throws ENGINE_NOT_RUNNING before boot", () => {
      const engine = createPolicyEngine({ bus: makeBus() });
      expect(() => engine.evaluate(BASE_REQUEST)).toThrow(PolicyEngineError);
    });

    it("boots successfully with no policy dir", async () => {
      const engine = createPolicyEngine({ bus: makeBus() });
      await engine.boot();
      expect(engine.getRuleCount()).toBe(0);
    });
  });

  // ── Default deny ────────────────────────────────────────────────────────────

  describe("default deny", () => {
    it("returns DENY with no rules or policies loaded", async () => {
      const engine = createPolicyEngine({ bus: makeBus() });
      await engine.boot();
      const decision = engine.evaluate(BASE_REQUEST);
      expect(decision.verdict).toBe("DENY");
      expect(decision.policyId).toBeNull();
      expect(decision.riskLevel).toBe("HIGH");
      expect(decision.reason).toMatch(/no matching policy rule/);
    });

    it("DENY is always a frozen object", async () => {
      const engine = createPolicyEngine({ bus: makeBus() });
      await engine.boot();
      const decision = engine.evaluate(BASE_REQUEST);
      expect(Object.isFrozen(decision)).toBe(true);
    });

    it("DENY emits policy.decision.denied event", async () => {
      const bus = makeBus();
      const engine = createPolicyEngine({ bus });
      await engine.boot();
      const events = await captureEvents(bus, "policy.decision", () => {
        engine.evaluate(BASE_REQUEST);
      });
      expect(events.some((e) => e.type === "policy.decision.denied")).toBe(true);
    });
  });

  // ── Invalid request ─────────────────────────────────────────────────────────

  describe("invalid request", () => {
    it("throws INVALID_REQUEST when agentId is missing", async () => {
      const engine = createPolicyEngine({ bus: makeBus() });
      await engine.boot();
      expect(() =>
        engine.evaluate({ ...BASE_REQUEST, agentId: "" }),
      ).toThrow(PolicyEngineError);
    });

    it("throws INVALID_REQUEST when capability is missing", async () => {
      const engine = createPolicyEngine({ bus: makeBus() });
      await engine.boot();
      expect(() =>
        engine.evaluate({ ...BASE_REQUEST, capability: "" }),
      ).toThrow(PolicyEngineError);
    });
  });

  // ── Decision metadata ───────────────────────────────────────────────────────

  describe("decision metadata", () => {
    it("decision includes all required fields", async () => {
      const engine = createPolicyEngine({ bus: makeBus() });
      await engine.boot();
      const decision = engine.evaluate(BASE_REQUEST);
      expect(decision).toMatchObject({
        verdict: expect.any(String),
        policyId: null,
        ruleId: null,
        reason: expect.any(String),
        timestamp: expect.any(Number),
        evaluatedCapability: "fs.read",
        evaluatedResource: "/workspace/test.txt",
        agentId: "agt-001",
        riskLevel: expect.any(String),
      });
      expect(decision.id).toBeTruthy();
    });
  });

  // ── Policy management ───────────────────────────────────────────────────────

  describe("policy management", () => {
    it("addPolicy stores a policy retrievable by getPolicy", async () => {
      const engine = createPolicyEngine({ bus: makeBus() });
      await engine.boot();
      engine.addPolicy(BASE_POLICY);
      const stored = engine.getPolicy("agt-001");
      expect(stored).not.toBeNull();
      expect(stored?.id).toBe("pol-001");
    });

    it("getPolicy returns null for an agent with no policy", async () => {
      const engine = createPolicyEngine({ bus: makeBus() });
      await engine.boot();
      expect(engine.getPolicy("unknown")).toBeNull();
    });

    it("removePolicy removes the policy and reverts to DENY", async () => {
      const engine = createPolicyEngine({ bus: makeBus() });
      await engine.boot();
      engine.addPolicy(BASE_POLICY);
      engine.removePolicy("agt-001");
      expect(engine.getPolicy("agt-001")).toBeNull();
      expect(engine.evaluate(BASE_REQUEST).verdict).toBe("DENY");
    });

    it("addPolicy replaces an existing policy for the same agentId", async () => {
      const engine = createPolicyEngine({ bus: makeBus() });
      await engine.boot();
      engine.addPolicy(BASE_POLICY);
      engine.addPolicy({ ...BASE_POLICY, id: "pol-002", allowedCapabilities: [] });
      expect(engine.getPolicy("agt-001")?.id).toBe("pol-002");
    });
  });

  // ── Capability evaluation ───────────────────────────────────────────────────

  describe("capability evaluation", () => {
    it("allows an explicitly allowed capability", async () => {
      const engine = createPolicyEngine({ bus: makeBus() });
      await engine.boot();
      engine.addPolicy(BASE_POLICY);  // allowedCapabilities: ["fs.read"]
      const decision = engine.evaluate(BASE_REQUEST);
      expect(decision.verdict).toBe("ALLOW");
      expect(decision.policyId).toBe("pol-001");
      expect(decision.riskLevel).toBe("LOW");
    });

    it("denies an explicitly denied capability", async () => {
      const engine = createPolicyEngine({ bus: makeBus() });
      await engine.boot();
      engine.addPolicy({
        ...BASE_POLICY,
        allowedCapabilities: [],
        deniedCapabilities: ["fs.read"],
      });
      const decision = engine.evaluate(BASE_REQUEST);
      expect(decision.verdict).toBe("DENY");
      expect(decision.policyId).toBe("pol-001");
      expect(decision.riskLevel).toBe("HIGH");
    });

    it("returns REQUIRE_USER_APPROVAL for an approval-required capability", async () => {
      const engine = createPolicyEngine({ bus: makeBus() });
      await engine.boot();
      engine.addPolicy({
        ...BASE_POLICY,
        allowedCapabilities: [],
        requireApprovalCapabilities: ["fs.read"],
      });
      const decision = engine.evaluate(BASE_REQUEST);
      expect(decision.verdict).toBe("REQUIRE_USER_APPROVAL");
      expect(decision.riskLevel).toBe("MEDIUM");
    });

    it("denies a capability not listed in any policy list", async () => {
      const engine = createPolicyEngine({ bus: makeBus() });
      await engine.boot();
      engine.addPolicy({
        ...BASE_POLICY,
        allowedCapabilities: ["net.fetch"],  // fs.read is absent
        deniedCapabilities: [],
        requireApprovalCapabilities: [],
      });
      const decision = engine.evaluate(BASE_REQUEST);  // requests fs.read
      expect(decision.verdict).toBe("DENY");
    });

    it("denied takes precedence over allowed when both list the same capability", async () => {
      const engine = createPolicyEngine({ bus: makeBus() });
      await engine.boot();
      engine.addPolicy({
        ...BASE_POLICY,
        allowedCapabilities: ["fs.read"],
        deniedCapabilities: ["fs.read"],
      });
      // denied is checked first
      expect(engine.evaluate(BASE_REQUEST).verdict).toBe("DENY");
    });

    it("ALLOW decision emits policy.decision.allowed event", async () => {
      const bus = makeBus();
      const engine = createPolicyEngine({ bus });
      await engine.boot();
      engine.addPolicy(BASE_POLICY);
      const events = await captureEvents(bus, "policy.decision", () => {
        engine.evaluate(BASE_REQUEST);
      });
      expect(events.some((e) => e.type === "policy.decision.allowed")).toBe(true);
    });

    it("REQUIRE_USER_APPROVAL emits policy.decision.approval_required event", async () => {
      const bus = makeBus();
      const engine = createPolicyEngine({ bus });
      await engine.boot();
      engine.addPolicy({
        ...BASE_POLICY,
        allowedCapabilities: [],
        requireApprovalCapabilities: ["fs.read"],
      });
      const events = await captureEvents(bus, "policy.decision", () => {
        engine.evaluate(BASE_REQUEST);
      });
      expect(events.some((e) => e.type === "policy.decision.approval_required")).toBe(true);
    });
  });

  // ── Persistence ─────────────────────────────────────────────────────────────

  describe("persistence", () => {
    it("persists decision to LocalStore when store is provided", async () => {
      const bus = makeBus();
      const store = createLocalStore({ bus });
      await store.boot();
      const engine = createPolicyEngine({ bus, store });
      await engine.boot();
      engine.addPolicy(BASE_POLICY);

      engine.evaluate(BASE_REQUEST);

      await new Promise((r) => setTimeout(r, 10));

      const result = await store.query<RuntimeEvent>("runtime_events", {});
      expect(result.records.some((e) => e.type === "policy.decision.persisted")).toBe(true);
    });

    it("does not throw when no store is provided", async () => {
      const engine = createPolicyEngine({ bus: makeBus() });
      await engine.boot();
      engine.addPolicy(BASE_POLICY);
      expect(() => engine.evaluate(BASE_REQUEST)).not.toThrow();
    });

    it("persisted event carries the decision payload", async () => {
      const bus = makeBus();
      const store = createLocalStore({ bus });
      await store.boot();
      const engine = createPolicyEngine({ bus, store });
      await engine.boot();
      engine.addPolicy(BASE_POLICY);

      const decision = engine.evaluate(BASE_REQUEST);
      await new Promise((r) => setTimeout(r, 10));

      const result = await store.query<RuntimeEvent>("runtime_events", {});
      const persisted = result.records.find((e) => e.type === "policy.decision.persisted");
      expect((persisted?.payload as typeof decision)?.verdict).toBe("ALLOW");
    });
  });
});
