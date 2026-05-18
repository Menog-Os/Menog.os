import { describe, expect, it } from "vitest";
import { createEventBus } from "@menog-os/event-bus";
import { AuditLogError, createAuditLog, createLocalStore } from "../index.ts";
import type { AgentRecord } from "@menog-os/agent-kernel";

function makeBus() {
  return createEventBus();
}

const BASE_SNAPSHOT: AgentRecord = {
  id: "agt-001",
  name: "test",
  type: "WORKER",
  state: "REGISTERED",
  capabilities: [],
  version: "1.0.0",
  entrypoint: "agents/test/index.js",
  createdAt: Date.now(),
  lastActiveAt: null,
  errorReason: null,
  schemaVersion: 1,
};

describe("local-store", () => {
  describe("LocalStoreApi", () => {
    it("boots and reports schema version 1", async () => {
      const store = createLocalStore({ bus: makeBus() });
      await store.boot();
      expect(await store.getSchemaVersion()).toBe(1);
    });

    it("persists agent snapshot and retrieves it", async () => {
      const store = createLocalStore({ bus: makeBus() });
      await store.boot();
      await store.persistAgentSnapshot(BASE_SNAPSHOT);
      const retrieved = await store.getLatestAgentSnapshot("agt-001");
      expect(retrieved?.name).toBe("test");
    });

    it("returns null for unknown agent snapshot", async () => {
      const store = createLocalStore({ bus: makeBus() });
      await store.boot();
      const result = await store.getLatestAgentSnapshot("unknown");
      expect(result).toBeNull();
    });

    it("getAllLatestSnapshots returns all persisted agents", async () => {
      const store = createLocalStore({ bus: makeBus() });
      await store.boot();
      await store.persistAgentSnapshot(BASE_SNAPSHOT);
      await store.persistAgentSnapshot({ ...BASE_SNAPSHOT, id: "agt-002", name: "second" });
      const all = await store.getAllLatestSnapshots();
      expect(all).toHaveLength(2);
    });
  });

  describe("AuditLogApi", () => {
    it("appends a record and returns a frozen AuditRecord", async () => {
      const bus = makeBus();
      const store = createLocalStore({ bus });
      const audit = createAuditLog({ store, bus, secret: "test-secret" });
      await audit.boot();

      const record = await audit.append({
        actor: "runtime",
        action: "runtime.lifecycle.ready",
        resource: "*",
        decision: "INFO",
        reason: "booted",
      });

      expect(record.actor).toBe("runtime");
      expect(record.decision).toBe("INFO");
      expect(record.payloadHash).toBeTruthy();
      expect(record.previousHash).toBeTruthy();
      expect(Object.isFrozen(record)).toBe(true);
    });

    it("chains previousHash correctly", async () => {
      const bus = makeBus();
      const store = createLocalStore({ bus });
      const audit = createAuditLog({ store, bus, secret: "test-secret" });
      await audit.boot();

      const r1 = await audit.append({
        actor: "runtime",
        action: "runtime.lifecycle.booting",
        resource: "*",
        decision: "INFO",
        reason: "booting",
      });
      const r2 = await audit.append({
        actor: "runtime",
        action: "runtime.lifecycle.ready",
        resource: "*",
        decision: "INFO",
        reason: "ready",
      });

      expect(r2.previousHash).not.toBe(r1.previousHash);
    });

    it("verifyChain() returns valid on an intact chain", async () => {
      const bus = makeBus();
      const store = createLocalStore({ bus });
      const audit = createAuditLog({ store, bus, secret: "test-secret" });
      await audit.boot();

      await audit.append({ actor: "a", action: "x", resource: "*", decision: "INFO", reason: "r" });
      await audit.append({ actor: "b", action: "y", resource: "*", decision: "INFO", reason: "r" });

      const result = await audit.verifyChain();
      expect(result.valid).toBe(true);
    });

    it("verifyChain() returns valid on empty log", async () => {
      const bus = makeBus();
      const store = createLocalStore({ bus });
      const audit = createAuditLog({ store, bus, secret: "test-secret" });
      await audit.boot();
      expect((await audit.verifyChain()).valid).toBe(true);
    });

    it("append() throws LOG_NOT_RUNNING before boot", async () => {
      const bus = makeBus();
      const store = createLocalStore({ bus });
      const audit = createAuditLog({ store, bus, secret: "test-secret" });
      await expect(
        audit.append({ actor: "a", action: "x", resource: "*", decision: "INFO", reason: "r" }),
      ).rejects.toThrow(AuditLogError);
    });

    it("query() filters by actor", async () => {
      const bus = makeBus();
      const store = createLocalStore({ bus });
      const audit = createAuditLog({ store, bus, secret: "test-secret" });
      await audit.boot();

      await audit.append({ actor: "runtime", action: "a", resource: "*", decision: "INFO", reason: "r" });
      await audit.append({ actor: "agt-001", action: "b", resource: "*", decision: "ALLOW", reason: "r" });

      const result = await audit.query({ actor: "runtime" });
      expect(result.records).toHaveLength(1);
      expect(result.records[0]?.actor).toBe("runtime");
    });
  });
});
