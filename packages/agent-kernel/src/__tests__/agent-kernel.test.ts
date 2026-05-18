import { describe, expect, it, vi } from "vitest";
import { createEventBus } from "@menog-os/event-bus";
import type { RuntimeEvent } from "@menog-os/event-bus";
import { AgentRegistryError, createAgentRegistry } from "../index.ts";
import type { AgentInput, AgentManifest, AgentKernelAuditLog } from "../index.ts";

function makeBus() {
  return createEventBus();
}

const BASE_MANIFEST: AgentManifest = {
  id: "agt-001",
  name: "Test Agent",
  type: "WORKER",
  capabilities: ["fs.read"],
  version: "1.0.0",
  entrypoint: "agent.ts",
  schemaVersion: 1,
};

const BASE_INPUT: AgentInput = {
  id: "agt-001",
  name: "Test Agent",
  type: "WORKER",
  capabilities: ["fs.read"],
  version: "1.0.0",
  entrypoint: "agent.ts",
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

// ── Phase 1.5-compat synchronous API ─────────────────────────────────────────

describe("agent-kernel", () => {
  describe("lifecycle", () => {
    it("register() throws REGISTRY_NOT_RUNNING before boot", () => {
      const registry = createAgentRegistry({ bus: makeBus() });
      expect(() => registry.register(BASE_MANIFEST)).toThrow(AgentRegistryError);
    });

    it("boots and shuts down successfully", async () => {
      const registry = createAgentRegistry({ bus: makeBus() });
      await registry.boot();
      await registry.shutdown();
    });

    it("register() throws REGISTRY_NOT_RUNNING after shutdown", async () => {
      const registry = createAgentRegistry({ bus: makeBus() });
      await registry.boot();
      await registry.shutdown();
      expect(() => registry.register(BASE_MANIFEST)).toThrow(AgentRegistryError);
    });
  });

  describe("register", () => {
    it("returns a frozen record with REGISTERED state", async () => {
      const registry = createAgentRegistry({ bus: makeBus() });
      await registry.boot();
      const record = registry.register(BASE_MANIFEST);
      expect(record.state).toBe("REGISTERED");
      expect(record.id).toBe("agt-001");
      expect(record.name).toBe("Test Agent");
      expect(record.type).toBe("WORKER");
      expect(record.lastActiveAt).toBeNull();
      expect(record.errorReason).toBeNull();
      expect(Object.isFrozen(record)).toBe(true);
    });

    it("throws DUPLICATE_ID when registering the same id twice", async () => {
      const registry = createAgentRegistry({ bus: makeBus() });
      await registry.boot();
      registry.register(BASE_MANIFEST);
      expect(() => registry.register(BASE_MANIFEST)).toThrow(AgentRegistryError);
    });

    it("emits agent.registry.registered event", async () => {
      const bus = makeBus();
      const registry = createAgentRegistry({ bus });
      await registry.boot();
      const events = await captureEvents(bus, "agent.registry", () => {
        registry.register(BASE_MANIFEST);
      });
      expect(events).toHaveLength(1);
      expect((events[0]?.payload as { agentId: string }).agentId).toBe("agt-001");
    });

    it("throws REGISTRY_FULL when maxAgents is reached", async () => {
      const registry = createAgentRegistry({ bus: makeBus(), maxAgents: 1 });
      await registry.boot();
      registry.register(BASE_MANIFEST);
      expect(() =>
        registry.register({ ...BASE_MANIFEST, id: "agt-002" }),
      ).toThrow(AgentRegistryError);
    });
  });

  describe("state transitions", () => {
    async function makeRegistry() {
      const bus = makeBus();
      const registry = createAgentRegistry({ bus });
      await registry.boot();
      registry.register(BASE_MANIFEST);
      return { registry, bus };
    }

    it("activate() transitions REGISTERED → ACTIVE", async () => {
      const { registry } = await makeRegistry();
      const record = registry.activate("agt-001");
      expect(record.state).toBe("ACTIVE");
      expect(record.lastActiveAt).not.toBeNull();
    });

    it("pause() transitions ACTIVE → PAUSED", async () => {
      const { registry } = await makeRegistry();
      registry.activate("agt-001");
      const record = registry.pause("agt-001");
      expect(record.state).toBe("PAUSED");
    });

    it("resume() transitions PAUSED → ACTIVE", async () => {
      const { registry } = await makeRegistry();
      registry.activate("agt-001");
      registry.pause("agt-001");
      const record = registry.resume("agt-001");
      expect(record.state).toBe("ACTIVE");
    });

    it("stop() transitions ACTIVE → STOPPED", async () => {
      const { registry } = await makeRegistry();
      registry.activate("agt-001");
      const record = registry.stop("agt-001");
      expect(record.state).toBe("STOPPED");
    });

    it("error() transitions ACTIVE → ERROR with reason", async () => {
      const { registry } = await makeRegistry();
      registry.activate("agt-001");
      const record = registry.error("agt-001", "out of memory");
      expect(record.state).toBe("ERROR");
      expect(record.errorReason).toBe("out of memory");
    });

    it("throws INVALID_TRANSITION for STOPPED → ACTIVE", async () => {
      const { registry } = await makeRegistry();
      registry.activate("agt-001");
      registry.stop("agt-001");
      expect(() => registry.activate("agt-001")).toThrow(AgentRegistryError);
    });

    it("throws INVALID_TRANSITION for ERROR → ACTIVE", async () => {
      const { registry } = await makeRegistry();
      registry.activate("agt-001");
      registry.error("agt-001", "crash");
      expect(() => registry.activate("agt-001")).toThrow(AgentRegistryError);
    });

    it("emits agent.lifecycle.started on activate", async () => {
      const { registry, bus } = await makeRegistry();
      const events = await captureEvents(bus, "agent.lifecycle", () => {
        registry.activate("agt-001");
      });
      expect(events.some((e) => e.type === "agent.lifecycle.started")).toBe(true);
    });

    it("emits agent.lifecycle.suspended on pause", async () => {
      const { registry, bus } = await makeRegistry();
      registry.activate("agt-001");
      const events = await captureEvents(bus, "agent.lifecycle", () => {
        registry.pause("agt-001");
      });
      expect(events.some((e) => e.type === "agent.lifecycle.suspended")).toBe(true);
    });

    it("emits agent.lifecycle.terminated on stop", async () => {
      const { registry, bus } = await makeRegistry();
      registry.activate("agt-001");
      const events = await captureEvents(bus, "agent.lifecycle", () => {
        registry.stop("agt-001");
      });
      expect(events.some((e) => e.type === "agent.lifecycle.terminated")).toBe(true);
    });

    it("emits agent.lifecycle.crashed on error", async () => {
      const { registry, bus } = await makeRegistry();
      registry.activate("agt-001");
      const events = await captureEvents(bus, "agent.lifecycle", () => {
        registry.error("agt-001", "boom");
      });
      expect(events.some((e) => e.type === "agent.lifecycle.crashed")).toBe(true);
    });
  });

  describe("getById", () => {
    it("returns null for unknown id", async () => {
      const registry = createAgentRegistry({ bus: makeBus() });
      await registry.boot();
      expect(registry.getById("unknown")).toBeNull();
    });

    it("returns record after registration", async () => {
      const registry = createAgentRegistry({ bus: makeBus() });
      await registry.boot();
      registry.register(BASE_MANIFEST);
      expect(registry.getById("agt-001")).not.toBeNull();
    });
  });

  describe("list", () => {
    it("returns all agents with no filter", async () => {
      const registry = createAgentRegistry({ bus: makeBus() });
      await registry.boot();
      registry.register(BASE_MANIFEST);
      registry.register({ ...BASE_MANIFEST, id: "agt-002", name: "Agent 2" });
      expect(registry.list()).toHaveLength(2);
    });

    it("filters by state", async () => {
      const registry = createAgentRegistry({ bus: makeBus() });
      await registry.boot();
      registry.register(BASE_MANIFEST);
      registry.register({ ...BASE_MANIFEST, id: "agt-002", name: "Agent 2" });
      registry.activate("agt-001");
      const active = registry.list({ state: "ACTIVE" });
      expect(active).toHaveLength(1);
      expect(active[0]?.id).toBe("agt-001");
    });

    it("filters by type", async () => {
      const registry = createAgentRegistry({ bus: makeBus() });
      await registry.boot();
      registry.register(BASE_MANIFEST);
      registry.register({ ...BASE_MANIFEST, id: "agt-002", name: "Agent 2", type: "ORCHESTRATOR" });
      const workers = registry.list({ type: "WORKER" });
      expect(workers).toHaveLength(1);
    });
  });

  describe("getStats", () => {
    it("returns correct counts after transitions", async () => {
      const registry = createAgentRegistry({ bus: makeBus() });
      await registry.boot();
      registry.register(BASE_MANIFEST);
      registry.register({ ...BASE_MANIFEST, id: "agt-002", name: "Agent 2" });
      registry.activate("agt-001");

      const stats = registry.getStats();
      expect(stats.total).toBe(2);
      expect(stats.byState.REGISTERED).toBe(1);
      expect(stats.byState.ACTIVE).toBe(1);
    });

    it("total equals sum of all state counts", async () => {
      const registry = createAgentRegistry({ bus: makeBus() });
      await registry.boot();
      registry.register(BASE_MANIFEST);
      registry.activate("agt-001");
      registry.stop("agt-001");

      const stats = registry.getStats();
      const sum = Object.values(stats.byState).reduce((a, b) => a + b, 0);
      expect(sum).toBe(stats.total);
    });
  });

  // ── Phase 1.6 async API ───────────────────────────────────────────────────────

  describe("registerAgent", () => {
    it("registers an agent and returns a frozen REGISTERED record", async () => {
      const registry = createAgentRegistry({ bus: makeBus() });
      await registry.boot();
      const record = await registry.registerAgent(BASE_INPUT);
      expect(record.state).toBe("REGISTERED");
      expect(record.id).toBe("agt-001");
      expect(record.schemaVersion).toBe(1);
      expect(Object.isFrozen(record)).toBe(true);
    });

    it("rejects duplicate agent ids", async () => {
      const registry = createAgentRegistry({ bus: makeBus() });
      await registry.boot();
      await registry.registerAgent(BASE_INPUT);
      await expect(registry.registerAgent(BASE_INPUT)).rejects.toThrow(AgentRegistryError);
    });

    it("rejects input with missing id", async () => {
      const registry = createAgentRegistry({ bus: makeBus() });
      await registry.boot();
      await expect(
        registry.registerAgent({ ...BASE_INPUT, id: "" }),
      ).rejects.toThrow(AgentRegistryError);
    });

    it("rejects input with missing name", async () => {
      const registry = createAgentRegistry({ bus: makeBus() });
      await registry.boot();
      await expect(
        registry.registerAgent({ ...BASE_INPUT, name: "" }),
      ).rejects.toThrow(AgentRegistryError);
    });

    it("emits agent.registry.registered event", async () => {
      const bus = makeBus();
      const registry = createAgentRegistry({ bus });
      await registry.boot();
      const captured: RuntimeEvent[] = [];
      const unsub = bus.subscribe("agent.registry", (e) => { captured.push(e); });
      await registry.registerAgent(BASE_INPUT);
      await new Promise((r) => setTimeout(r, 10));
      unsub();
      expect(captured.some((e) => e.type === "agent.registry.registered")).toBe(true);
    });
  });

  describe("getAgent / listAgents", () => {
    it("getAgent returns undefined for unknown id", async () => {
      const registry = createAgentRegistry({ bus: makeBus() });
      await registry.boot();
      expect(registry.getAgent("unknown")).toBeUndefined();
    });

    it("getAgent returns the record after registration", async () => {
      const registry = createAgentRegistry({ bus: makeBus() });
      await registry.boot();
      await registry.registerAgent(BASE_INPUT);
      expect(registry.getAgent("agt-001")).toBeDefined();
    });

    it("listAgents returns all registered agents", async () => {
      const registry = createAgentRegistry({ bus: makeBus() });
      await registry.boot();
      await registry.registerAgent(BASE_INPUT);
      await registry.registerAgent({ ...BASE_INPUT, id: "agt-002", name: "Agent 2" });
      expect(registry.listAgents()).toHaveLength(2);
    });
  });

  describe("setAgentState", () => {
    it("transitions to ACTIVE", async () => {
      const registry = createAgentRegistry({ bus: makeBus() });
      await registry.boot();
      await registry.registerAgent(BASE_INPUT);
      const record = await registry.setAgentState("agt-001", "ACTIVE");
      expect(record.state).toBe("ACTIVE");
    });

    it("transitions ACTIVE → PAUSED", async () => {
      const registry = createAgentRegistry({ bus: makeBus() });
      await registry.boot();
      await registry.registerAgent(BASE_INPUT);
      await registry.setAgentState("agt-001", "ACTIVE");
      const record = await registry.setAgentState("agt-001", "PAUSED");
      expect(record.state).toBe("PAUSED");
    });

    it("transitions to ERROR with reason", async () => {
      const registry = createAgentRegistry({ bus: makeBus() });
      await registry.boot();
      await registry.registerAgent(BASE_INPUT);
      await registry.setAgentState("agt-001", "ACTIVE");
      const record = await registry.setAgentState("agt-001", "ERROR", "oom");
      expect(record.state).toBe("ERROR");
      expect(record.errorReason).toBe("oom");
    });

    it("emits agent.lifecycle event on state change", async () => {
      const bus = makeBus();
      const registry = createAgentRegistry({ bus });
      await registry.boot();
      await registry.registerAgent(BASE_INPUT);
      const events = await captureEvents(bus, "agent.lifecycle", () => {
        void registry.setAgentState("agt-001", "ACTIVE");
      });
      expect(events.some((e) => e.type === "agent.lifecycle.started")).toBe(true);
    });

    it("throws on invalid transition", async () => {
      const registry = createAgentRegistry({ bus: makeBus() });
      await registry.boot();
      await registry.registerAgent(BASE_INPUT);
      await registry.setAgentState("agt-001", "ACTIVE");
      await registry.setAgentState("agt-001", "STOPPED");
      await expect(
        registry.setAgentState("agt-001", "ACTIVE"),
      ).rejects.toThrow(AgentRegistryError);
    });
  });

  describe("hasCapability", () => {
    it("returns true when agent has the capability", async () => {
      const registry = createAgentRegistry({ bus: makeBus() });
      await registry.boot();
      await registry.registerAgent(BASE_INPUT);  // capabilities: ["fs.read"]
      expect(registry.hasCapability("agt-001", "fs.read")).toBe(true);
    });

    it("returns false when agent lacks the capability", async () => {
      const registry = createAgentRegistry({ bus: makeBus() });
      await registry.boot();
      await registry.registerAgent(BASE_INPUT);
      expect(registry.hasCapability("agt-001", "net.fetch")).toBe(false);
    });

    it("returns false for unknown agent", async () => {
      const registry = createAgentRegistry({ bus: makeBus() });
      await registry.boot();
      expect(registry.hasCapability("unknown", "fs.read")).toBe(false);
    });
  });

  describe("removeAgent", () => {
    it("removes a registered agent", async () => {
      const registry = createAgentRegistry({ bus: makeBus() });
      await registry.boot();
      await registry.registerAgent(BASE_INPUT);
      await registry.removeAgent("agt-001");
      expect(registry.getAgent("agt-001")).toBeUndefined();
    });

    it("throws AGENT_NOT_FOUND when removing unknown agent", async () => {
      const registry = createAgentRegistry({ bus: makeBus() });
      await registry.boot();
      await expect(registry.removeAgent("unknown")).rejects.toThrow(AgentRegistryError);
    });

    it("emits agent.lifecycle.removed event", async () => {
      const bus = makeBus();
      const registry = createAgentRegistry({ bus });
      await registry.boot();
      await registry.registerAgent(BASE_INPUT);
      const captured: RuntimeEvent[] = [];
      const unsub = bus.subscribe("agent.lifecycle", (e) => { captured.push(e); });
      await registry.removeAgent("agt-001");
      await new Promise((r) => setTimeout(r, 10));
      unsub();
      expect(captured.some((e) => e.type === "agent.lifecycle.removed")).toBe(true);
    });

    it("decrements the state count", async () => {
      const registry = createAgentRegistry({ bus: makeBus() });
      await registry.boot();
      await registry.registerAgent(BASE_INPUT);
      await registry.removeAgent("agt-001");
      expect(registry.getStats().total).toBe(0);
      expect(registry.getStats().byState.REGISTERED).toBe(0);
    });
  });

  describe("audit log integration", () => {
    it("calls auditLog.append on registerAgent", async () => {
      const appendMock = vi.fn().mockResolvedValue(undefined);
      const auditLog: AgentKernelAuditLog = { append: appendMock };
      const registry = createAgentRegistry({ bus: makeBus(), auditLog });
      await registry.boot();
      await registry.registerAgent(BASE_INPUT);
      await new Promise((r) => setTimeout(r, 10));
      expect(appendMock).toHaveBeenCalledWith(
        expect.objectContaining({ action: "agent.registered", resource: "agt-001" }),
      );
    });

    it("calls auditLog.append on setAgentState", async () => {
      const appendMock = vi.fn().mockResolvedValue(undefined);
      const auditLog: AgentKernelAuditLog = { append: appendMock };
      const registry = createAgentRegistry({ bus: makeBus(), auditLog });
      await registry.boot();
      await registry.registerAgent(BASE_INPUT);
      appendMock.mockClear();
      await registry.setAgentState("agt-001", "ACTIVE");
      await new Promise((r) => setTimeout(r, 10));
      expect(appendMock).toHaveBeenCalledWith(
        expect.objectContaining({ action: "agent.lifecycle.active", resource: "agt-001" }),
      );
    });

    it("calls auditLog.append on removeAgent", async () => {
      const appendMock = vi.fn().mockResolvedValue(undefined);
      const auditLog: AgentKernelAuditLog = { append: appendMock };
      const registry = createAgentRegistry({ bus: makeBus(), auditLog });
      await registry.boot();
      await registry.registerAgent(BASE_INPUT);
      appendMock.mockClear();
      await registry.removeAgent("agt-001");
      await new Promise((r) => setTimeout(r, 10));
      expect(appendMock).toHaveBeenCalledWith(
        expect.objectContaining({ action: "agent.removed", resource: "agt-001" }),
      );
    });
  });
});
