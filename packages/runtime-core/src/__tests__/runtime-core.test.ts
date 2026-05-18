import { describe, expect, it, vi } from "vitest";
import { createEventBus } from "@menog-os/event-bus";
import type { RuntimeEvent } from "@menog-os/event-bus";
import { createAgentRegistry } from "@menog-os/agent-kernel";
import { createPolicyEngine } from "@menog-os/policy-engine";
import { createLocalStore, createAuditLog } from "@menog-os/local-store";
import { RuntimeError, createRuntime, createMenogOSRuntime } from "../index.ts";
import type { LocalStoreApi } from "@menog-os/local-store";

// ── Shared helpers ────────────────────────────────────────────────────────────

function makeStack() {
  const bus = createEventBus();
  const registry = createAgentRegistry({ bus });
  const policyEngine = createPolicyEngine({ bus });
  const store = createLocalStore({ bus });
  const auditLog = createAuditLog({ store, bus, secret: "test-secret" });
  return { bus, registry, policyEngine, store, auditLog };
}

function makeOSStack() {
  const eventBus = createEventBus();
  const agentRegistry = createAgentRegistry({ bus: eventBus });
  const policyEngine = createPolicyEngine({ bus: eventBus });
  const localStore = createLocalStore({ bus: eventBus });
  return { eventBus, agentRegistry, policyEngine, localStore };
}

// ── Phase 1.5-compat createRuntime tests ─────────────────────────────────────

describe("runtime-core", () => {
  describe("lifecycle", () => {
    it("starts in stopped state", () => {
      const stack = makeStack();
      const runtime = createRuntime(stack);
      expect(runtime.getStatus().state).toBe("stopped");
    });

    it("transitions to running after boot", async () => {
      const stack = makeStack();
      const runtime = createRuntime(stack);
      await runtime.boot();
      expect(runtime.getStatus().state).toBe("running");
    });

    it("throws ALREADY_RUNNING when booted twice", async () => {
      const stack = makeStack();
      const runtime = createRuntime(stack);
      await runtime.boot();
      await expect(runtime.boot()).rejects.toThrow(RuntimeError);
    });

    it("transitions to stopped after shutdown", async () => {
      const stack = makeStack();
      const runtime = createRuntime(stack);
      await runtime.boot();
      await runtime.shutdown();
      expect(runtime.getStatus().state).toBe("stopped");
    });

    it("shutdown is idempotent when already stopped", async () => {
      const stack = makeStack();
      const runtime = createRuntime(stack);
      await expect(runtime.shutdown()).resolves.not.toThrow();
    });

    it("emits runtime.lifecycle.state_changed event after boot", async () => {
      const stack = makeStack();
      const runtime = createRuntime(stack);
      const received: string[] = [];
      stack.bus.subscribe("runtime.lifecycle", (e) => {
        received.push(e.type);
      });
      await runtime.boot();
      await new Promise((r) => setTimeout(r, 10));
      expect(received.length).toBeGreaterThanOrEqual(1);
      expect(received[0]).toBe("runtime.lifecycle.state_changed");
    });
  });

  describe("getStatus", () => {
    it("includes all required fields", async () => {
      const stack = makeStack();
      const runtime = createRuntime(stack);
      await runtime.boot();
      const status = runtime.getStatus();
      expect(status.state).toBe("running");
      expect(typeof status.version).toBe("string");
      expect(typeof status.startedAt).toBe("number");
      expect(typeof status.uptimeMs).toBe("number");
      expect(Array.isArray(status.subsystems)).toBe(true);
    });

    it("startedAt is null when stopped", () => {
      const stack = makeStack();
      const runtime = createRuntime(stack);
      expect(runtime.getStatus().startedAt).toBeNull();
    });

    it("uptimeMs is null when stopped", () => {
      const stack = makeStack();
      const runtime = createRuntime(stack);
      expect(runtime.getStatus().uptimeMs).toBeNull();
    });

    it("startedAt is a number when running", async () => {
      const stack = makeStack();
      const runtime = createRuntime(stack);
      await runtime.boot();
      expect(typeof runtime.getStatus().startedAt).toBe("number");
    });

    it("subsystems are healthy after successful boot", async () => {
      const stack = makeStack();
      const runtime = createRuntime(stack);
      await runtime.boot();
      const { subsystems } = runtime.getStatus();
      expect(subsystems.length).toBeGreaterThan(0);
      for (const sub of subsystems) {
        expect(sub.status).toBe("HEALTHY");
      }
    });

    it("startedAt is null again after shutdown", async () => {
      const stack = makeStack();
      const runtime = createRuntime(stack);
      await runtime.boot();
      await runtime.shutdown();
      expect(runtime.getStatus().startedAt).toBeNull();
    });
  });

  // ── Phase 1.7 MenogOSRuntime tests ─────────────────────────────────────────

  describe("MenogOSRuntime — lifecycle", () => {
    it("starts in stopped state", () => {
      const stack = makeOSStack();
      const runtime = createMenogOSRuntime(stack);
      expect(runtime.getState()).toBe("stopped");
    });

    it("transitions to running after boot", async () => {
      const stack = makeOSStack();
      const runtime = createMenogOSRuntime(stack);
      await runtime.boot();
      expect(runtime.getState()).toBe("running");
    });

    it("throws ALREADY_RUNNING when booted twice", async () => {
      const stack = makeOSStack();
      const runtime = createMenogOSRuntime(stack);
      await runtime.boot();
      await expect(runtime.boot()).rejects.toThrow(RuntimeError);
    });

    it("transitions to stopped after shutdown", async () => {
      const stack = makeOSStack();
      const runtime = createMenogOSRuntime(stack);
      await runtime.boot();
      await runtime.shutdown();
      expect(runtime.getState()).toBe("stopped");
    });

    it("shutdown is idempotent when already stopped", async () => {
      const stack = makeOSStack();
      const runtime = createMenogOSRuntime(stack);
      await expect(runtime.shutdown()).resolves.not.toThrow();
    });

    it("goes to error state when a subsystem fails to boot", async () => {
      const { eventBus, agentRegistry, policyEngine } = makeOSStack();
      const failingStore: LocalStoreApi = {
        ...createLocalStore({ bus: eventBus }),
        boot: async () => { throw new Error("disk unavailable"); },
      };
      const runtime = createMenogOSRuntime({
        eventBus,
        localStore: failingStore,
        policyEngine,
        agentRegistry,
      });
      await expect(runtime.boot()).rejects.toThrow(RuntimeError);
      expect(runtime.getState()).toBe("error");
    });
  });

  describe("MenogOSRuntime — lifecycle events", () => {
    it("emits runtime.lifecycle.boot and runtime.lifecycle.ready on boot", async () => {
      const stack = makeOSStack();
      const runtime = createMenogOSRuntime(stack);
      const received: string[] = [];
      stack.eventBus.subscribe("runtime.lifecycle", (e) => { received.push(e.type); });
      await runtime.boot();
      await new Promise((r) => setTimeout(r, 10));
      expect(received).toContain("runtime.lifecycle.boot");
      expect(received).toContain("runtime.lifecycle.ready");
    });

    it("emits runtime.lifecycle.stopping on shutdown", async () => {
      const stack = makeOSStack();
      const runtime = createMenogOSRuntime(stack);
      await runtime.boot();
      const received: string[] = [];
      stack.eventBus.subscribe("runtime.lifecycle", (e) => { received.push(e.type); });
      await runtime.shutdown();
      await new Promise((r) => setTimeout(r, 10));
      expect(received).toContain("runtime.lifecycle.stopping");
    });

    it("emits state_changed events throughout the boot sequence", async () => {
      const stack = makeOSStack();
      const runtime = createMenogOSRuntime(stack);
      const stateChanges: string[] = [];
      stack.eventBus.subscribe("runtime.lifecycle.state_changed", (e) => {
        stateChanges.push((e.payload as { state: string }).state);
      });
      await runtime.boot();
      await new Promise((r) => setTimeout(r, 10));
      expect(stateChanges).toContain("booting");
      expect(stateChanges).toContain("running");
    });
  });

  describe("MenogOSRuntime — getStatus", () => {
    it("includes state, version, startedAt, uptimeMs", async () => {
      const stack = makeOSStack();
      const runtime = createMenogOSRuntime(stack);
      await runtime.boot();
      const status = runtime.getStatus();
      expect(status.state).toBe("running");
      expect(typeof status.version).toBe("string");
      expect(typeof status.startedAt).toBe("number");
      expect(typeof status.uptimeMs).toBe("number");
    });

    it("includes agentCount reflecting registered agents", async () => {
      const stack = makeOSStack();
      const runtime = createMenogOSRuntime(stack);
      await runtime.boot();
      expect(runtime.getStatus().agentCount).toBe(0);
      await runtime.registerAgent({
        id: "agt-001",
        name: "Worker",
        type: "WORKER",
        capabilities: ["fs.read"],
        version: "1.0.0",
        entrypoint: "agent.ts",
      });
      expect(runtime.getStatus().agentCount).toBe(1);
    });

    it("includes eventCount from bus buffer", async () => {
      const stack = makeOSStack();
      const runtime = createMenogOSRuntime(stack);
      await runtime.boot();
      await new Promise((r) => setTimeout(r, 10));
      // boot emits several events
      expect(runtime.getStatus().eventCount).toBeGreaterThan(0);
    });

    it("subsystems are healthy after successful boot", async () => {
      const stack = makeOSStack();
      const runtime = createMenogOSRuntime(stack);
      await runtime.boot();
      for (const sub of runtime.getStatus().subsystems) {
        expect(sub.status).toBe("HEALTHY");
      }
    });

    it("startedAt is null when stopped, number when running", async () => {
      const stack = makeOSStack();
      const runtime = createMenogOSRuntime(stack);
      expect(runtime.getStatus().startedAt).toBeNull();
      await runtime.boot();
      expect(typeof runtime.getStatus().startedAt).toBe("number");
      await runtime.shutdown();
      expect(runtime.getStatus().startedAt).toBeNull();
    });
  });

  describe("MenogOSRuntime — getHealth", () => {
    it("returns STOPPED before boot", () => {
      const stack = makeOSStack();
      const runtime = createMenogOSRuntime(stack);
      expect(runtime.getHealth().overall).toBe("STOPPED");
    });

    it("returns HEALTHY after successful boot", async () => {
      const stack = makeOSStack();
      const runtime = createMenogOSRuntime(stack);
      await runtime.boot();
      expect(runtime.getHealth().overall).toBe("HEALTHY");
    });

    it("returns FAILED after a boot failure", async () => {
      const { eventBus, agentRegistry, policyEngine } = makeOSStack();
      const failingStore: LocalStoreApi = {
        ...createLocalStore({ bus: eventBus }),
        boot: async () => { throw new Error("disk unavailable"); },
      };
      const runtime = createMenogOSRuntime({
        eventBus,
        localStore: failingStore,
        policyEngine,
        agentRegistry,
      });
      await runtime.boot().catch(() => {});
      expect(runtime.getHealth().overall).toBe("FAILED");
    });

    it("health subsystems array has an entry per managed subsystem", async () => {
      const stack = makeOSStack();
      const runtime = createMenogOSRuntime(stack);
      await runtime.boot();
      // localStore, policyEngine, agentRegistry
      expect(runtime.getHealth().subsystems.length).toBe(3);
    });
  });

  describe("MenogOSRuntime — registerAgent", () => {
    it("delegates to agentRegistry and returns a record", async () => {
      const stack = makeOSStack();
      const runtime = createMenogOSRuntime(stack);
      await runtime.boot();
      const record = await runtime.registerAgent({
        id: "agt-001",
        name: "Worker",
        type: "WORKER",
        capabilities: ["fs.read"],
        version: "1.0.0",
        entrypoint: "agent.ts",
      });
      expect(record.id).toBe("agt-001");
      expect(record.state).toBe("REGISTERED");
    });

    it("throws NOT_RUNNING when runtime is not booted", async () => {
      const stack = makeOSStack();
      const runtime = createMenogOSRuntime(stack);
      await expect(
        runtime.registerAgent({
          id: "agt-001",
          name: "Worker",
          type: "WORKER",
          capabilities: [],
          version: "1.0.0",
          entrypoint: "agent.ts",
        }),
      ).rejects.toThrow(RuntimeError);
    });
  });

  describe("MenogOSRuntime — evaluatePolicy", () => {
    it("delegates to policyEngine and returns a decision", async () => {
      const stack = makeOSStack();
      const runtime = createMenogOSRuntime(stack);
      await runtime.boot();
      const decision = runtime.evaluatePolicy({
        agentId: "agt-001",
        action: "read",
        capability: "fs.read",
        resource: "/workspace/file.txt",
      });
      // No policy loaded → DENY by default
      expect(decision.verdict).toBe("DENY");
    });

    it("throws NOT_RUNNING when runtime is not booted", () => {
      const stack = makeOSStack();
      const runtime = createMenogOSRuntime(stack);
      expect(() =>
        runtime.evaluatePolicy({
          agentId: "agt-001",
          action: "read",
          capability: "fs.read",
          resource: "/file.txt",
        }),
      ).toThrow(RuntimeError);
    });
  });
});
